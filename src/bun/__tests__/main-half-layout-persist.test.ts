/**
 * The main-half baseline lives in the pane set's record, so it survives an app restart.
 *
 * Real coordinator records on disk and fake pane hosts; "a restart" is `_resetBackendForTests`,
 * which drops every in-process cache and leaves only the files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "../../shared/types";
import { sameSplitShape } from "../../shared/main-half-layout";
import { buildMainHalfTree } from "../../shared/split-tree-layouts";
import { getPaneRects } from "../../shared/split-tree";

vi.mock("../tmux", () => ({
	MAIN_HALF_LAYOUT_FORMAT: { formatString: "" },
	TMUX_MAIN_HALF_LAYOUT_OPTION: "@dev3_main_half_layout",
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
	tmux: {},
}));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

// All filesystem operations are real; isolation comes from NATIVE_MULTIPANE_DIR_ENV.
vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));

vi.mock("../native-terminal-registry/record", () => ({
	// The coordinator reads this constant to decide whether a host publishes a
	// capturable screen; a mock without it fails to link and reads as "pane gone".
	NATIVE_SESSION_CAPTURE_CAPABILITY: "semantic-snapshot-v1",
	NATIVE_SESSION_TEXT_CAPTURE_CAPABILITY: "plain-text-capture-v1",
	readRecord: vi.fn(() => null),
	readToken: vi.fn(() => null),
	// Neither a record nor a session directory: a pane that is genuinely gone, which
	// is what every case here means by "the host died".
	inspectRecordFile: vi.fn(() => ({ ok: false, problem: { kind: "absent" } })),
}));

vi.mock("../shell-init", async (importOriginal) => ({
	...(await importOriginal<typeof import("../shell-init")>()),
	dev3ShellPromptEnv: (root: string) => ({ ZDOTDIR: "/tmp/dev3-shell", ENV: "/tmp/dev3-shell/.shrc", DEV3_WORKTREE_ROOT: root }),
}));

vi.mock("../native-terminal-registry/registry", () => ({
	stop: vi.fn(async () => true),
	defaultDeps: {},
}));

vi.mock("../native-terminal-registry/shell-launch", () => ({
	defineShellLaunchSpec: vi.fn((s) => s),
	defaultNativeShellLaunchSpec: vi.fn((o: { cwd: string }) => ({
		executable: "/bin/bash",
		argv: [],
		cwd: o.cwd,
		env: {},
	})),
}));

// ── Build a real in-memory coordinator world ──────────────────────────────────
// We use a temporary dir so the coordinator can write real record files.
import { NATIVE_MULTIPANE_DIR_ENV } from "../native-terminal-multipane/paths";
import { defaultCoordinatorDeps } from "../native-terminal-multipane/coordinator";

let tmpRoot = "";

// Override the coordinator deps to use in-memory fake panes.
const startedPanes: Array<{ sessionId: string; opts: unknown }> = [];
const stoppedPanes: string[] = [];
const paneRecords = new Map<string, { record: unknown; token: string; alive: boolean }>();
/** One entry per ownership probe — a state read must sweep each pane once. */
const classifyCalls: string[] = [];

vi.mock("../task-terminal-backend", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../task-terminal-backend")>();
	const { NativeTerminalBackend } = await import("../terminal-backend/native-backend");
	return {
		...actual,
		nativeTaskSessionId: (taskId: string) => `dev3-task-${taskId}`,
		nativeTaskTerminalBackend: () =>
			new NativeTerminalBackend({
				deps: {
					...defaultCoordinatorDeps,
					startPane: async (sessionId, opts) => {
						const pid = 1000 + startedPanes.length;
						startedPanes.push({ sessionId, opts });
						const rec = {
							schemaVersion: 1 as const,
							sessionId,
							// What a real host writes here: its OWN internal pane label.
							paneId: `${sessionId}:0`,
							protocolVersion: 1 as const,
							hostArtifactVersion: "1",
							runtimeVersion: "test",
							platform: process.platform,
							host: { pid, executable: "bun", startSignature: `h-${pid}` },
							shell: {
								pid: pid + 1,
								command: ["/bin/bash"],
								startSignature: `s-${pid + 1}`,
							},
							endpoint: { transport: "ws" as const, address: "127.0.0.1", port: 40000 + pid },
							ownership: { evidenceKind: "posix-start-signature" as const },
							cols: (opts as { cols?: number }).cols ?? 80,
							rows: (opts as { rows?: number }).rows ?? 24,
							createdAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
						};
						paneRecords.set(sessionId, { record: rec, token: `tok-${sessionId}`, alive: true });
						return { status: "started" as const, record: rec };
					},
					stopPane: async (sessionId) => {
						stoppedPanes.push(sessionId);
						paneRecords.delete(sessionId);
						return true;
					},
					readPaneRecord: (sessionId) => {
						const e = paneRecords.get(sessionId);
						return (e?.alive ? e.record : null) as never;
					},
					readPaneToken: (sessionId) => {
						const e = paneRecords.get(sessionId);
						return e?.alive ? e.token : null;
					},
					classifyPane: async (record, token) => {
						classifyCalls.push(record.sessionId);
						const entry = [...paneRecords.values()].find((e) => e.token === token);
						return entry?.alive ? ("owned" as const) : ("dead" as const);
					},
					connectPane: async (_record) => ({
						role: () => "writer" as const,
						onOutput: () => () => undefined,
						onDisconnect: vi.fn(),
						whenDisconnected: () => Promise.resolve(),
						input: vi.fn(),
						resize: vi.fn(),
						capture: () => "",
						close: vi.fn(),
					}),
				},
			}),
		NativeTerminalBackend,
	};
});



import {
	_resetBackendForTests,
	closeNativeTaskPane,
	nativeTaskPaneWindow,
	setNativeMainHalf,
	setNativeTaskPaneLayout,
	splitNativeTaskPane,
	startNativeTaskPanes,
} from "../native-task-panes";
import { coordinatorRecordFile } from "../native-terminal-multipane/paths";
import { markMainHalfManual, readMainHalfWindow, reapplyMainHalfLayout, withMainHalfLayout } from "../main-half-layout";

const TASK_ID = "persist-task-1";
const TASK = { id: TASK_ID, seq: 1, projectId: "p1", terminalBackend: "native" } as unknown as Task;
const SOCKET = "dev3";
const LAUNCH = { executable: "/bin/zsh", argv: [] as string[] };
const GRID = { cols: 80, rows: 24 };
const MAIN = "pane-1";

beforeEach(() => {
	tmpRoot = mkdtempSync(join(tmpdir(), "dev3-main-half-persist-"));
	process.env[NATIVE_MULTIPANE_DIR_ENV] = tmpRoot;
	startedPanes.length = 0;
	stoppedPanes.length = 0;
	classifyCalls.length = 0;
	paneRecords.clear();
	_resetBackendForTests();
});

afterEach(() => {
	delete process.env[NATIVE_MULTIPANE_DIR_ENV];
	rmSync(tmpRoot, { recursive: true, force: true });
});

const restart = () => _resetBackendForTests();
const start = () => startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: GRID.cols, rows: GRID.rows });

/** One pane-opening event, the way a caller runs it: split the main pane inside the layout queue. */
function openPane(): Promise<{ paneId: string }> {
	return withMainHalfLayout(TASK, SOCKET, async () => {
		const { paneId } = await splitNativeTaskPane(TASK_ID, MAIN, "horizontal", { cwd: "/work", env: {} });
		return { paneId };
	});
}

const closePaneEvent = (paneId: string) => reapplyMainHalfLayout(TASK, SOCKET, () => closeNativeTaskPane(TASK_ID, paneId));
const window = async () => (await nativeTaskPaneWindow(TASK_ID))!;
const mainHalf = async () => (await window()).mainHalf;
/** Whether the window is in the shape dev3 cuts for its panes right now. */
async function isCut(): Promise<boolean> {
	const { tree } = await window();
	const cut = buildMainHalfTree(tree, MAIN, GRID);
	return !!cut && sameSplitShape(cut, tree);
}
function dropMainHalfFromDisk(): void {
	const file = coordinatorRecordFile(`dev3-task-${TASK_ID}`);
	const { mainHalf: _gone, ...rest } = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify(rest));
}

/** Main plus extra panes, cut by dev3, then the app restarts. Returns the ids of the panes besides main. */
async function cutWindowThenRestart(others = 2): Promise<string[]> {
	await start();
	const opened: string[] = [];
	for (let i = 0; i < others; i++) opened.push((await openPane()).paneId);
	expect(await isCut()).toBe(true);
	restart();
	return opened;
}

describe("the main-half baseline survives an app restart", () => {
	it("a window dev3 cut is cut again when a pane opens after the restart", async () => {
		await cutWindowThenRestart();
		await openPane();
		expect(await isCut()).toBe(true);
		expect(getPaneRects((await window()).tree).get(MAIN)).toMatchObject({ x: 0, width: 0.5, height: 1 });
		expect(await mainHalf()).toMatchObject({ grid: GRID });
	});

	it("is cut again when a pane closes after the restart", async () => {
		const [, second] = await cutWindowThenRestart(2);
		await openPane();
		restart();
		await closePaneEvent(second);
		expect(await isCut()).toBe(true);
	});

	it("a window the user changed through dev3's controls stays theirs across the restart", async () => {
		await cutWindowThenRestart();
		await markMainHalfManual(TASK, SOCKET);
		restart();
		await openPane();
		expect(await mainHalf()).toBe("manual");
		expect(await isCut()).toBe(false);
	});

	it("a pane opened while zoomed is cut at the next event after the restart", async () => {
		await start();
		await openPane();
		await withMainHalfLayout(TASK, SOCKET, async () => {
			const { paneId } = await splitNativeTaskPane(TASK_ID, MAIN, "horizontal", { cwd: "/work", env: {} });
			await setNativeTaskPaneLayout(TASK_ID, { ...(await window()).tree, activePaneId: MAIN, zoomedPaneId: MAIN });
			return { paneId };
		});
		expect(await mainHalf()).toBe("pending");
		restart();
		await setNativeTaskPaneLayout(TASK_ID, { ...(await window()).tree, zoomedPaneId: null });
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(await isCut()).toBe(true);
		expect(await mainHalf()).toMatchObject({ tree: expect.anything() });
	});

	it("a pane that died while the app was down is reconciled out, the baseline survives and the window is cut again", async () => {
		const [, second] = await cutWindowThenRestart(3);
		for (const [sessionId, entry] of paneRecords) if (sessionId.endsWith(second)) entry.alive = false;
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect((await window()).panes.map((pane) => pane.paneId)).not.toContain(second);
		expect(await isCut()).toBe(true);
		expect(await mainHalf()).toMatchObject({ grid: GRID });
	});
});

describe("a record without a usable baseline", () => {
	it("a lone main with no baseline is managed", async () => {
		await start();
		expect((await readMainHalfWindow(TASK, SOCKET)).managed).toBe(true);
	});

	it("an old record with several panes counts as manual", async () => {
		await cutWindowThenRestart();
		dropMainHalfFromDisk();
		restart();
		expect((await readMainHalfWindow(TASK, SOCKET)).managed).toBe(false);
		expect(await mainHalf()).toBe("manual");
	});

	it("a record rewritten by an older build without the field behaves the same", async () => {
		await cutWindowThenRestart();
		dropMainHalfFromDisk();
		await openPane();
		expect(await mainHalf()).toBe("manual");
		expect(await isCut()).toBe(false);
	});

	it("a malformed baseline is read as none and the record stays readable", async () => {
		await cutWindowThenRestart();
		const file = coordinatorRecordFile(`dev3-task-${TASK_ID}`);
		for (const bad of [{ kind: "applied", layout: "nope", grid: GRID, reported: null }, { kind: "from-the-future" }, "manual"]) {
			writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), mainHalf: bad }));
			restart();
			expect((await readMainHalfWindow(TASK, SOCKET)).mainAlive).toBe(true);
			expect((await readMainHalfWindow(TASK, SOCKET)).managed).toBe(false);
		}
	});

	it("a new pane set starts with no baseline", async () => {
		await cutWindowThenRestart();
		for (const entry of paneRecords.values()) entry.alive = false;
		await start();
		expect(await mainHalf()).toBeUndefined();
	});
});

describe("a lone main pane", () => {
	it("drops a manual or pending marker from the disk and keeps an applied baseline", async () => {
		await start();
		for (const marker of ["manual", "pending"] as const) {
			await setNativeMainHalf(TASK_ID, marker);
			restart();
			expect((await readMainHalfWindow(TASK, SOCKET)).managed).toBe(true);
			expect(await mainHalf()).toBeUndefined();
		}
		const { tree } = await window();
		const applied = { tree, grid: GRID, reported: { cols: 80, rows: 24 } };
		await setNativeMainHalf(TASK_ID, applied);
		restart();
		await readMainHalfWindow(TASK, SOCKET);
		expect(await mainHalf()).toEqual(applied);
	});
});
