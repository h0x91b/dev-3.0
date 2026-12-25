/**
 * Tests for fetchOrigin (dedup/cooldown logic) and saveDiffSnapshot
 * using mocked spawn() responses. No real git repos needed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { gzipSync } from "zlib";
import type { Project, Task } from "../../shared/types";

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: "/tmp/dev3-test",
}));

type SpawnResponse = {
	exitCode: number;
	stdout: string;
	stderr: string;
	hang?: boolean;
	holdStreamsOpen?: boolean;
	/** Stays running until the test calls the matching `gates` releaser. */
	gated?: boolean;
};

let spawnResponses: SpawnResponse[] = [];
let lastSpawnOptions: { env?: Record<string, string> } | undefined;
let spawnCommands: string[][] = [];
let killedProcesses = 0;
let gates: Array<() => void> = [];
let activeSpawns = 0;
let maxActiveSpawns = 0;

function queueResponse(exitCode: number, stdout: string, stderr = "") {
	spawnResponses.push({ exitCode, stdout, stderr });
}

let remoteUrl = "git@github.com:o/r.git";
let repoSshCommand = "";

/** The two reads behind the fetch ssh command; answered here so the queue holds fetches only. */
function sshEnvLookupResponse(cmd: string[]): SpawnResponse | null {
	const args = cmd.filter((arg) => arg !== "-c" && arg !== "core.quotepath=false");
	if (args[1] === "ls-remote" && args[2] === "--get-url") return { exitCode: 0, stdout: `${remoteUrl}\n`, stderr: "" };
	if (args[1] === "config" && args[3] === "core.sshCommand") {
		return repoSshCommand ? { exitCode: 0, stdout: `${repoSshCommand}\n`, stderr: "" } : { exitCode: 1, stdout: "", stderr: "" };
	}
	return null;
}

vi.mock("../spawn", () => ({
	spawn: (cmd: string[], opts?: { env?: Record<string, string> }) => {
		const lookup = sshEnvLookupResponse(cmd);
		if (!lookup) {
			lastSpawnOptions = opts;
			spawnCommands.push(cmd);
		}
		const response = lookup ?? spawnResponses.shift() ?? { exitCode: 1, stdout: "", stderr: "no response queued" };
		const encoder = new TextEncoder();
		let resolveExit!: (code: number) => void;
		const exited = response.hang
			? new Promise<number>((resolve) => {
				resolveExit = resolve;
			})
			: response.gated
				? new Promise<number>((resolve) => {
					gates.push(() => resolve(response.exitCode));
				})
				: Promise.resolve(response.exitCode);
		if (!lookup) {
			activeSpawns += 1;
			maxActiveSpawns = Math.max(maxActiveSpawns, activeSpawns);
			void exited.then(() => { activeSpawns -= 1; });
		}
		return {
			exited,
			kill: () => {
				killedProcesses += 1;
				resolveExit?.(143);
			},
			stdout: new ReadableStream({
				start(controller) {
					controller.enqueue(encoder.encode(response.stdout));
					if (!response.holdStreamsOpen) controller.close();
				},
			}),
			stderr: new ReadableStream({
				start(controller) {
					controller.enqueue(encoder.encode(response.stderr));
					if (!response.holdStreamsOpen) controller.close();
				},
			}),
		};
	},
}));

import { fetchCompareRef, fetchOrigin, fetchSshCommand, sshEndpointOf, _resetFetchState, saveDiffSnapshot, taskDir } from "../git";
import { listDiffSnapshots, readDiffSnapshot } from "../diff-snapshots";

beforeEach(() => {
	remoteUrl = "git@github.com:o/r.git";
	repoSshCommand = "";
	lastSpawnOptions = undefined;
	spawnResponses = [];
	spawnCommands = [];
	killedProcesses = 0;
	gates = [];
	activeSpawns = 0;
	maxActiveSpawns = 0;
	_resetFetchState();
});

// ─── fetchOrigin ─────────────────────────────────────────────────────────────

describe("fetchOrigin", () => {
	it("returns true on success with a non-interactive env, false on failure", async () => {
		queueResponse(0, "");
		expect(await fetchOrigin("/repo", "a")).toBe(true);
		expect(lastSpawnOptions?.env).toMatchObject({
			GIT_TERMINAL_PROMPT: "0",
			GIT_SSH_COMMAND: expect.stringContaining("ssh -o BatchMode=yes -o ConnectTimeout=10"),
		});

		queueResponse(128, "", "fatal: no remote");
		expect(await fetchOrigin("/repo", "b")).toBe(false);
	});

	it("kills a fetch that exceeds its deadline and releases the project queue", async () => {
		spawnResponses.push({
			exitCode: 0,
			stdout: "",
			stderr: "",
			hang: true,
			holdStreamsOpen: true,
		});
		const startedAt = performance.now();

		const ok = await fetchOrigin("/repo", "main", 10);
		expect(performance.now() - startedAt).toBeLessThan(2_500);

		expect(ok).toBe(false);
		expect(killedProcesses).toBe(1);

		queueResponse(0, "");
		expect(await fetchOrigin("/repo", "develop", 10)).toBe(true);
		expect(spawnResponses).toHaveLength(0);
	});

	it("deduplicates concurrent fetches for one project (force included) but runs other projects too", async () => {
		queueResponse(0, ""); // /repo (shared by all four calls)
		queueResponse(0, ""); // /repo-b
		const results = await Promise.all([
			fetchOrigin("/repo"),
			fetchOrigin("/repo"),
			fetchOrigin("/repo"),
			fetchOrigin("/repo", undefined, undefined, { force: true }),
			fetchOrigin("/repo-b"),
		]);
		expect(results).toEqual([true, true, true, true, true]);
		expect(fetchArgs()).toHaveLength(2);
	});

	it("retries after the backoff window and doubles it on consecutive failures", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			queueResponse(128, "", "fatal: no remote");
			expect(await fetchOrigin("/repo")).toBe(false);

			// First failure backoff is 2 minutes — jump past it
			vi.setSystemTime(Date.now() + 3 * 60_000);
			queueResponse(128, "", "fatal: no remote");
			expect(await fetchOrigin("/repo")).toBe(false);

			// Second failure backoff is 4 minutes — 3 minutes later is still inside it
			vi.setSystemTime(Date.now() + 3 * 60_000);
			queueResponse(0, "");
			expect(await fetchOrigin("/repo")).toBe(false);
			expect(spawnResponses).toHaveLength(1);

			// Another 2 minutes (5 total) clears the 4-minute backoff
			vi.setSystemTime(Date.now() + 2 * 60_000);
			expect(await fetchOrigin("/repo")).toBe(true);
			expect(spawnResponses).toHaveLength(0);

			// The success cleared the backoff: past the success cooldown the next fetch runs at once.
			vi.setSystemTime(Date.now() + 10_000);
			queueResponse(0, "");
			expect(await fetchOrigin("/repo")).toBe(true);
			expect(spawnResponses).toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});
});

// ─── fetchCompareRef ─────────────────────────────────────────────────────────

/** Spawned fetches, minus the `-c core.quotepath=false` every git call carries. */
function fetchArgs(): string[][] {
	return spawnCommands
		.map((cmd) => cmd.filter((arg) => arg !== "-c" && arg !== "core.quotepath=false"))
		.filter((cmd) => cmd[1] === "fetch");
}

describe("fetch SSH connection reuse", () => {
	const socketOf = (cmd: string) => /ControlPath="([^"]+)"/.exec(cmd)?.[1];

	// Two ~/.ssh/config aliases resolving to one HostName share ssh's %C, and so one
	// master: every repo then authenticated as whichever GitHub account connected first.
	it("gives each ssh alias of one host its own socket, never ssh's %C", () => {
		const dir = "/home/u/.dev3.0/ssh-mux";
		const workCmd = fetchSshCommand("darwin", dir, sshEndpointOf("git@github.com-work:base44-dev/apper.git"));
		const personalCmd = fetchSshCommand("darwin", dir, sshEndpointOf("git@github.com-personal:h0x91b/dev-3.0.git"));
		expect(workCmd).not.toContain("%C");
		expect(socketOf(workCmd)).not.toBe(socketOf(personalCmd));
		const sameWorkRepo = fetchSshCommand("darwin", dir, sshEndpointOf("git@github.com-work:base44-dev/other.git"));
		expect(socketOf(sameWorkRepo)).toBe(socketOf(workCmd));
	});

	it("leaves a repo's own core.sshCommand in charge", async () => {
		repoSshCommand = "ssh -i ~/.ssh/work";
		queueResponse(0, "");
		await fetchOrigin("/repo", "main");
		expect(lastSpawnOptions?.env?.GIT_SSH_COMMAND).toBeUndefined();
		expect(lastSpawnOptions?.env?.GIT_TERMINAL_PROMPT).toBe("0");
	});
});

describe("fetchCompareRef", () => {
	it("fetches a fork-qualified base from the remote that owns it", async () => {
		queueResponse(0, "origin\narditti\n"); // git remote
		queueResponse(0, ""); // git fetch

		expect(await fetchCompareRef("/repo", "arditti/feat/file-path-open")).toBe(true);
		expect(fetchArgs()).toEqual([[
			"git", "fetch", "arditti",
			"+refs/heads/feat/file-path-open:refs/remotes/arditti/feat/file-path-open",
			"--quiet",
		]]);
	});
});

// ─── saveDiffSnapshot ────────────────────────────────────────────────────────

describe("saveDiffSnapshot", () => {
	let tmpDir: string;
	const project: Project = { id: "proj-1", name: "Test", path: "" } as Project;
	const task: Task = { id: "task-1000-0000-0000" } as Task;

	beforeEach(() => {
		tmpDir = mkdtempSync(join(tmpdir(), "dev3-snap-test-"));
		project.path = tmpDir;
		(task as { worktreePath: string }).worktreePath = tmpDir;
	});

	afterEach(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	it("saves a gzip-compressed .patch.gz file when there are changes", async () => {
		queueResponse(0, " 1 file changed, 1 insertion(+)"); // shortstat
		queueResponse(0, "diff --git a/feature.ts b/feature.ts\n+export const add = 1;\n");
		await saveDiffSnapshot(project, task, "origin/main");

		const diffsDir = join(taskDir(project, task), "diffs");
		expect(existsSync(diffsDir)).toBe(true);

		const files = listDiffSnapshots(diffsDir);
		expect(files).toHaveLength(1);

		expect(files[0]).toMatch(/\.patch\.gz$/);
		expect(readFileSync(join(diffsDir, files[0])).subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
		expect(readDiffSnapshot(join(diffsDir, files[0]))).toContain("feature.ts");
	});

	it("prunes plain and gzip snapshots together beyond MAX_DIFF_SNAPSHOTS, oldest first", async () => {
		const diffsDir = join(taskDir(project, task), "diffs");
		mkdirSync(diffsDir, { recursive: true });
		for (let i = 0; i < 30; i++) {
			writeFileSync(join(diffsDir, `2025-01-01T00-00-${String(i * 2).padStart(2, "0")}.patch`), `plain-${i}`);
			writeFileSync(join(diffsDir, `2025-01-01T00-01-${String(i * 2).padStart(2, "0")}.patch.gz`), gzipSync(`gz-${i}`));
		}

		queueResponse(0, " 1 file changed, 1 insertion(+)");
		queueResponse(0, "new diff content\n");
		await saveDiffSnapshot(project, task, "origin/main");

		const files = listDiffSnapshots(diffsDir);
		expect(files).toHaveLength(50);
		expect(files[0]).toBe("2025-01-01T00-00-22.patch");
		expect(files[files.length - 1]).toMatch(/\.patch\.gz$/);
		expect(readDiffSnapshot(join(diffsDir, files[files.length - 1]))).toBe("new diff content");
	});
});
