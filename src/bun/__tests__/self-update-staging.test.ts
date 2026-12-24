/**
 * The two things about staging and relaunching that only show up when a child
 * process is actually spawned: that two callers cannot race the same staging
 * paths, and that a views dir we guessed for ourselves does not travel to the
 * successor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UpdatePlan } from "../../shared/self-update";

vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));

const slowFileIo = vi.hoisted(() => ({ openGate: null as Promise<void> | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof FsPromises>();
	return {
		...actual,
		open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
			if (slowFileIo.openGate) await slowFileIo.openGate;
			return actual.open(...args);
		}),
	};
});

import { spawn } from "../spawn";
import {
	_resetStagingMemo,
	spawnDetached,
	stageUpdate,
	UPDATE_DOWNLOAD_IDLE_TIMEOUT_MS,
	VIEWS_DIR_AUTO_ENV,
} from "../self-update";
import { HTTP_REQUEST_LIMIT, HTTP_REQUEST_LIMIT_ENV } from "../../shared/http-request-limit";

const mockSpawn = vi.mocked(spawn);
const tempDirs: string[] = [];

/** A child that succeeds immediately, with the shape `runCapture` reads. */
function fakeChild(): unknown {
	return {
		pid: 4242,
		stdout: new Response("").body,
		stderr: new Response("").body,
		exited: Promise.resolve(0),
		unref: () => {},
	};
}

const BREW: UpdatePlan = { kind: "brew", version: "1.46.0", cask: false, command: ["brew", "upgrade", "dev3"] };

function commandsRun(): string[][] {
	return mockSpawn.mock.calls.map((call) => call[0] as string[]);
}

beforeEach(() => {
	vi.clearAllMocks();
	slowFileIo.openGate = null;
	_resetStagingMemo();
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	mockSpawn.mockImplementation(() => fakeChild() as any);
});

afterEach(() => {
	_resetStagingMemo();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete process.env[VIEWS_DIR_AUTO_ENV];
	delete process.env.DEV3_VIEWS_DIR;
});

describe("tarball staging", () => {
	it("times out a stalled body, removes the partial archive, and lets the next call retry", async () => {
		vi.useFakeTimers();
		const dir = mkdtempSync(join(tmpdir(), "dev3-self-update-stage-"));
		tempDirs.push(dir);
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
			},
		});
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(body, { headers: { "content-length": "6" } }))
			.mockResolvedValueOnce(new Response("", { status: 503 }));
		vi.stubGlobal("fetch", fetchMock);
		const plan: UpdatePlan = {
			kind: "tarball",
			version: "1.54.1+canary.deadbeef",
			url: "https://example.invalid/update.tar.gz",
		};

		const stalled = stageUpdate(plan, dir);
		await vi.waitFor(() => expect(existsSync(join(dir, ".dev3-staged.tar.gz.partial"))).toBe(true));
		await vi.advanceTimersByTimeAsync(UPDATE_DOWNLOAD_IDLE_TIMEOUT_MS + 1);
		const first = await stalled;
		const second = await stageUpdate(plan, dir);

		expect({
			first,
			partialExists: existsSync(join(dir, ".dev3-staged.tar.gz.partial")),
			second,
			fetchCalls: fetchMock.mock.calls.length,
		}).toEqual({
			first: { ok: false, error: expect.stringContaining("made no progress") },
			partialExists: false,
			second: { ok: false, error: expect.stringContaining("HTTP 503") },
			fetchCalls: 2,
		});
	});

	it("waits for local file creation instead of abandoning a late handle", async () => {
		vi.useFakeTimers();
		const dir = mkdtempSync(join(tmpdir(), "dev3-self-update-stage-"));
		tempDirs.push(dir);
		const openGate = Promise.withResolvers<void>();
		slowFileIo.openGate = openGate.promise;
		vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))));
		const plan: UpdatePlan = {
			kind: "tarball",
			version: "1.54.1+canary.deadbeef",
			url: "https://example.invalid/update.tar.gz",
		};

		const staging = stageUpdate(plan, dir);
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(UPDATE_DOWNLOAD_IDLE_TIMEOUT_MS + 1);
		openGate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		const result = await staging;
		expect(result).toEqual({
			ok: false,
			error: expect.stringContaining("has no `dev3` binary"),
		});
		expect(existsSync(join(dir, ".dev3-staged.tar.gz.partial"))).toBe(false);
	});
});

describe("stageUpdate is serialised", () => {
	// `.dev3-staged{,.tar.gz}` are the SAME two paths for every plan, and the reuse
	// memo is only set after success — so the watch's pre-stage and a Restart press
	// both missed it and ran concurrently, one `rmSync` truncating the other's
	// extract. The only guard before the apply is "is there a `dev3` in there",
	// which a half-extracted tree passes.
	it("runs one stage for two concurrent callers on the same plan", async () => {
		const [a, b] = await Promise.all([stageUpdate(BREW), stageUpdate(BREW)]);

		expect(a.ok).toBe(true);
		expect(b.ok).toBe(true);
		expect(commandsRun().filter((cmd) => cmd[1] === "fetch")).toHaveLength(1);
	});

	it("still stages a DIFFERENT plan, once the paths are free again", async () => {
		const other: UpdatePlan = { kind: "brew", version: "1.47.0", cask: false, command: ["brew", "upgrade", "dev3"] };

		const [a, b] = await Promise.all([stageUpdate(BREW), stageUpdate(other)]);

		expect(a.ok).toBe(true);
		expect(b.ok).toBe(true);
		expect(commandsRun().filter((cmd) => cmd[1] === "fetch")).toHaveLength(2);
	});
});

describe("spawnDetached and the inherited views dir", () => {
	const logFile = join(tmpdir(), `dev3-self-update-test-${process.pid}.log`);

	function envOfLastSpawn(): Record<string, string | undefined> {
		const calls = mockSpawn.mock.calls;
		const opts = calls[calls.length - 1][1] as { env: Record<string, string | undefined> };
		return opts.env;
	}

	// headless-entry probes `dist/` and writes the answer into the environment; every
	// child inherits it twice over (`src/bun/spawn.ts` re-merges `process.env`). A brew
	// formula upgrade puts the new build in a NEW keg, so the successor would serve the
	// predecessor's bundle — and the same leak silently undoes `fallbackViews: null`.
	it("blanks a views dir we resolved ourselves", () => {
		process.env.DEV3_VIEWS_DIR = "/opt/homebrew/Cellar/dev3/1.45.2/share/dev-3.0/dist";
		process.env[VIEWS_DIR_AUTO_ENV] = "1";

		spawnDetached("/bin/true", ["remote", "start"], {}, logFile);

		expect(envOfLastSpawn().DEV3_VIEWS_DIR).toBe("");
		expect(envOfLastSpawn()[VIEWS_DIR_AUTO_ENV]).toBe("");
	});

	it("keeps a views dir the caller passed on purpose — that is the rollback path", () => {
		process.env.DEV3_VIEWS_DIR = "/new/keg/dist";
		process.env[VIEWS_DIR_AUTO_ENV] = "1";

		spawnDetached("/bin/true", ["remote", "start"], { DEV3_VIEWS_DIR: "/prev/dist" }, logFile);

		expect(envOfLastSpawn().DEV3_VIEWS_DIR).toBe("/prev/dist");
	});

	it("starts the new build with the raised HTTP request limit", () => {
		spawnDetached("/bin/true", ["remote", "start"], {}, logFile);

		expect(envOfLastSpawn()[HTTP_REQUEST_LIMIT_ENV]).toBe(String(HTTP_REQUEST_LIMIT));
	});

	it("leaves an operator's own views dir alone", () => {
		process.env.DEV3_VIEWS_DIR = "/home/me/checkout/dist";

		spawnDetached("/bin/true", ["remote", "start"], {}, logFile);

		expect(envOfLastSpawn().DEV3_VIEWS_DIR).toBe("/home/me/checkout/dist");
	});
});
