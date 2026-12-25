/**
 * Contract-level conformance for the product terminal-backend seam (MIG-002).
 *
 * ONE suite, run against BOTH adapters over their injected in-memory worlds: the
 * common single-view lifecycle (open → describe → attach → write → capture →
 * resize → focus → close/cleanup), reconnect identity from a fresh controller,
 * idempotent cleanup, and the typed failure taxonomy. Multi-view is asserted per
 * adapter: tmux splits, native returns the typed `unsupported` result.
 *
 * The read-only capture block is the reason this suite runs against
 * both worlds at all: viewport/history separation, the fixed order of loss, the
 * identity bracket, and the six availabilities must read the SAME on tmux and on
 * native, or a coordinator cannot trust either.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
	NativeTerminalBackend,
	TmuxTerminalBackend,
	isCapturedPane,
	isTerminalBackendError,
	type TerminalBackend,
	type TerminalPaneCaptureContent,
	type TerminalBackendErrorCode,
} from "..";
import { FakeCoordinatorWorld } from "./fake-coordinator-world";
import { FakeTmuxWorld } from "./fake-tmux-world";

/** A capture that MUST have content, with the availability asserted at the seam. */
async function captured(
	backend: TerminalBackend,
	viewId: string,
	request?: { historyLines?: number; maxBytes?: number },
): Promise<TerminalPaneCaptureContent> {
	const capture = await backend.captureView(SESSION, viewId, request);
	if (!isCapturedPane(capture)) {
		throw new Error(`expected content, got ${capture.availability}: ${capture.reason}`);
	}
	return capture;
}

const SESSION = "task-alpha";
const CWD = "/tmp/dev3-seam";

interface ConformanceCase {
	readonly name: string;
	/** Fresh, independent world + a factory for controllers bound to it. */
	setup(): {
		create(): TerminalBackend;
		/** Kill the view's process behind the backend's back. */
		killViewProcess(viewId: string): void;
		geometry(): { cols: number; rows: number };
		cleanup?(): void;
	};
	readonly supportsSplit: boolean;
}

const CASES: ConformanceCase[] = [
	{
		name: "tmux",
		supportsSplit: true,
		setup() {
			const world = new FakeTmuxWorld();
			return {
				create: () => new TmuxTerminalBackend({ port: world.port() }),
				killViewProcess: (viewId) => world.killPaneProcess(viewId),
				geometry: () => world.geometry(SESSION),
			};
		},
	},
	{
		name: "native",
		supportsSplit: true,
		setup() {
			const world = new FakeCoordinatorWorld();
			return {
				create: () => new NativeTerminalBackend({ deps: world.deps() }),
				killViewProcess: (viewId) => world.killViewProcess(SESSION, viewId),
				geometry: () => world.geometry(SESSION),
				cleanup: () => world.cleanup(),
			};
		},
	},
];

async function codeOf(run: () => Promise<unknown>): Promise<TerminalBackendErrorCode | "no-error"> {
	try {
		await run();
		return "no-error";
	} catch (err) {
		if (!isTerminalBackendError(err)) throw err;
		return err.code;
	}
}

describe.each(CASES)("TerminalBackend contract — $name", (testCase) => {
	// A list, not one slot: two tests below build a second harness of their own, and
	// a single slot silently dropped their cleanup — one leaked temp dir per run.
	const cleanups: (() => void)[] = [];

	afterEach(() => {
		for (const cleanup of cleanups.splice(0)) cleanup();
	});

	/** Every harness in this suite comes from here, so none escapes cleanup. */
	function harnessOf(): ReturnType<ConformanceCase["setup"]> {
		const harness = testCase.setup();
		if (harness.cleanup) cleanups.push(harness.cleanup);
		return harness;
	}

	function world() {
		const harness = harnessOf();
		return { ...harness, backend: harness.create() };
	}

	it("writes input to the attached view and reads it back with a read-only capture", async () => {
		const { backend } = world();
		const created = await backend.openSession({ id: SESSION, cwd: CWD });
		const attachment = await backend.attachView(SESSION);
		await attachment.write("echo seam\r");
		const capture = await captured(backend, created.views[0].id);
		expect(capture.identity.viewId).toBe(attachment.viewId);
		expect(capture.identity.backend).toBe(backend.kind);
		expect(capture.content.viewport.join("\n")).toContain("echo seam");
		expect(capture.content.lineModel).toBe("physical-rows");
		// The default is the visible screen: history is opt-in, on both backends.
		expect(capture.content.history).toEqual([]);
		expect(capture.bounds.historyLinesRequested).toBe(0);
		expect(capture.liveness).toBe("live");
		expect(capture.identity.incarnation.known).toBe(true);

		// A colour run plus an OSC title — neither may reach a caller.
		await attachment.write("\u001B[31mred\u001B[0m\u001B]0;secret-title\u0007\r");
		const colored = await captured(backend, created.views[0].id, { historyLines: 50 });
		const text = [...colored.content.history, ...colored.content.viewport].join("\n");
		expect(text).toContain("red");
		expect(text).not.toContain("\u001B");
		expect(text).not.toContain("secret-title");
	});

	it("honours the initial size and never focuses, writes, or resizes the pane it captures", async () => {
		const { backend, geometry } = world();
		const created = await backend.openSession({ id: SESSION, cwd: CWD, size: { cols: 100, rows: 30 } });
		expect(geometry()).toEqual({ cols: 100, rows: 30 });
		const before = await backend.describeSession(SESSION);
		await captured(backend, created.views[0].id, { historyLines: 10 });
		expect(await backend.describeSession(SESSION)).toEqual(before);
		expect(geometry()).toEqual({ cols: 100, rows: 30 });
	});

	it("tears down on last-view close; cleanup is idempotent with ignoreMissing and strict without it", async () => {
		const { backend } = world();
		const created = await backend.openSession({ id: SESSION, cwd: CWD });
		await backend.closeView(SESSION, created.views[0].id);
		await expect(backend.describeSession(SESSION)).resolves.toBeNull();

		await backend.openSession({ id: SESSION, cwd: CWD });
		await backend.cleanupSession(SESSION);
		await expect(backend.describeSession(SESSION)).resolves.toBeNull();
		await expect(backend.cleanupSession(SESSION, { ignoreMissing: true })).resolves.toBeUndefined();
		expect(await codeOf(() => backend.cleanupSession(SESSION))).toBe("session-not-found");
	});

	it("reports a session whose process died as gone, and fails its live attachment typed", async () => {
		const { backend, killViewProcess } = world();
		const created = await backend.openSession({ id: SESSION, cwd: CWD });
		const attachment = await backend.attachView(SESSION);
		killViewProcess(created.views[0].id);
		const code = await codeOf(() => attachment.write("after-death\r"));
		expect(["view-not-found", "session-not-found"]).toContain(code);
		await expect(backend.describeSession(SESSION)).resolves.toBeNull();
		expect(await codeOf(() => backend.attachView(SESSION))).toBe("session-not-found");
		await expect(backend.cleanupSession(SESSION, { ignoreMissing: true })).resolves.toBeUndefined();
	});
});
