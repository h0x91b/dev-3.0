/**
 * native-task-panes lifecycle tests (seq 1311).
 *
 * Tests the single-backend ownership invariant and the four specific fixes:
 *  1. Single backend instance: all operations share one coordinator cache
 *  2. Split inherits task cwd/env; fails loudly without context
 *  3. stopNativeTaskPanes always verifies teardown (unconditional)
 *  4. nativeTaskPanesAlive is read-only (no side-effect registration)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Task } from "../../shared/types";
import { sameSplitShape } from "../../shared/main-half-layout";
import { buildMainHalfTree } from "../../shared/split-tree-layouts";
import { getPaneRects, setSplitRatio } from "../../shared/split-tree";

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
import { coordinatorRecordFile, NATIVE_MULTIPANE_DIR_ENV } from "../native-terminal-multipane/paths";
import { defaultCoordinatorDeps } from "../native-terminal-multipane/coordinator";

let tmpRoot = "";

// Override the coordinator deps to use in-memory fake panes.
const startedPanes: Array<{ sessionId: string; opts: unknown }> = [];
const stoppedPanes: string[] = [];
const paneRecords = new Map<string, { record: { cols: number; rows: number }; token: string; alive: boolean }>();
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
	startNativeTaskPanes,
	splitNativeTaskPane,
	closeNativeTaskPane,
	stopNativeTaskPanes,
	nativeTaskPanesAlive,
	nativeTaskPanesState,
	nativeTaskPaneWindow,
	setNativeMainHalf,
	setNativeTaskPaneLayout,
	focusNativeTaskPane,
	type NativeTaskPanesState,
} from "../native-task-panes";
import { readMainHalfWindow, reapplyMainHalfLayout, withMainHalfLayout } from "../main-half-layout";

import { spawn } from "../spawn";
import { lastTurn } from "../extra-agent-exit-state";

const TASK_ID = "abc-def-123";
const TASK = { id: TASK_ID, seq: 1, projectId: "p1", terminalBackend: "native" } as unknown as Task;
const SOCKET = "dev3";
const GRID = { cols: 80, rows: 24 };
const MAIN = "pane-1";
const LAUNCH = { executable: "/bin/zsh", argv: [] as string[] };

beforeEach(() => {
	tmpRoot = mkdtempSync(join(tmpdir(), "dev3-native-panes-test-"));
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

describe("single backend ownership", () => {
	it("start followed by split uses one coordinator — only one epoch appears in pane ids", async () => {
		const state = await startNativeTaskPanes({
			taskId: TASK_ID,
			cwd: "/work",
			env: { MY_VAR: "hello" },
			launch: LAUNCH,
			cols: 80,
			rows: 24,
		});
		expect(state.panes).toHaveLength(1);
		const firstPane = state.panes[0]!;

		// Split a second pane.
		const { paneId: secondPane } = await splitNativeTaskPane(TASK_ID, firstPane.paneId, "horizontal", {
			cwd: "/work",
			env: { MY_VAR: "hello" },
		});
		expect(secondPane).not.toBe(firstPane.paneId);

		// Both panes carry the same coordinator id prefix — one coordinator.
		const coordId = `dev3-task-${TASK_ID}`;
		for (const { sessionId } of startedPanes) {
			expect(sessionId.startsWith(`${coordId}-`)).toBe(true);
		}
		expect(startedPanes).toHaveLength(2);
		expect(spawn).not.toHaveBeenCalled(); // no tmux
	});
});

describe("split cwd/env inheritance (fix #2)", () => {
	it("split uses the caller-supplied task cwd and env, plus the dev3 prompt env the caller's values override", async () => {
		await startNativeTaskPanes({
			taskId: TASK_ID,
			cwd: "/task-work",
			env: { PATH: "/custom", MY_ENV: "value" },
			launch: LAUNCH,
			cols: 80,
			rows: 24,
		});

		await splitNativeTaskPane(TASK_ID, "pane-1", "horizontal", {
			cwd: "/task-work",
			env: { PATH: "/custom", MY_ENV: "value", ENV: "/mine/.shrc" },
		});

		// The second startPane call should have the task's cwd and env.
		const splitOpts = startedPanes[1]!.opts as { launch: { cwd: string; env: Record<string, string> } };
		expect(splitOpts.launch.cwd).toBe("/task-work");
		expect(splitOpts.launch.env).toMatchObject({
			PATH: "/custom",
			MY_ENV: "value",
			ZDOTDIR: "/tmp/dev3-shell",
			ENV: "/mine/.shrc",
			DEV3_WORKTREE_ROOT: "/task-work",
		});
	});

	it("a background split leaves the previous pane active in the state it returns", async () => {
		const started = await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		const first = started.panes[0]!.paneId;

		const { paneId, state } = await splitNativeTaskPane(TASK_ID, first, "horizontal", { cwd: "/work", env: {}, background: true });

		expect(state.panes.map((p) => p.paneId)).toContain(paneId);
		expect(state.activePaneId).toBe(first);
	});

	it("splits a pane set recovered by a fresh process — no in-process context needed", async () => {
		// Simulate app restart: first start in a different call to prime the record.
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: { E: "1" }, launch: LAUNCH, cols: 80, rows: 24 });
		_resetBackendForTests(); // simulate fresh process
		// Clear pane records so recover finds 0 live panes... actually we need the
		// coordinator record on disk + alive panes. paneRecords was reset with the
		// backend. Let's just test the failure path: recover with context, then split.
		// Re-prime panes in the new backend's world.
		startedPanes.length = 0;
		stoppedPanes.length = 0;
		paneRecords.clear();
		// startNativeTaskPanes in the new backend creates fresh panes.
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/new-work", env: { E: "2" }, launch: LAUNCH, cols: 80, rows: 24 });
		_resetBackendForTests(); // the split now happens in a process that never saw start
		const { state } = await splitNativeTaskPane(TASK_ID, "pane-1", "horizontal", {
			cwd: "/new-work",
			env: { E: "2" },
		});
		const splitOpts = startedPanes[1]!.opts as { launch: { cwd: string; env: Record<string, string> } };
		expect(splitOpts.launch.cwd).toBe("/new-work");
		expect(state.panes).toHaveLength(2);
	});
});

describe("stopNativeTaskPanes always verifies (fix #3)", () => {
	it("resolves when the pane set is confirmed gone, and for a task that never started", async () => {
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		await expect(stopNativeTaskPanes(TASK_ID)).resolves.toBeUndefined();
		// No cached coordinator: stop still runs the backend cleanup and resolves,
		// because describeSession returns null for a missing session.
		await expect(stopNativeTaskPanes("fresh-task-no-start")).resolves.toBeUndefined();
	});
});

const mainHalfOf = async (taskId: string) => (await nativeTaskPaneWindow(taskId))?.mainHalf;

describe("startNativeTaskPanes starts from a clean main-half slate", () => {
	it("drops the baseline a dead session left behind (a new epoch writes none)", async () => {
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		await setNativeMainHalf(TASK_ID, "manual");
		for (const entry of paneRecords.values()) entry.alive = false;
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		expect(await mainHalfOf(TASK_ID)).toBeUndefined();
	});
});

describe("stopNativeTaskPanes takes the main-half baseline with the record", () => {
	it("a later pane set starts from a clean slate", async () => {
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		await setNativeMainHalf(TASK_ID, "manual");
		await stopNativeTaskPanes(TASK_ID);
		expect(await nativeTaskPaneWindow(TASK_ID)).toBeNull();
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		expect(await mainHalfOf(TASK_ID)).toBeUndefined();
	});
});

describe("the main-half baseline rides through every record write", () => {
	async function twoPanes() {
		const state = await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		const first = state.panes[0]!.paneId;
		const { paneId } = await splitNativeTaskPane(TASK_ID, first, "horizontal", { cwd: "/work", env: {} });
		return { first, second: paneId };
	}

	it("a user split sets the manual marker in the split record", async () => {
		const { second } = await twoPanes();
		await splitNativeTaskPane(TASK_ID, second, "vertical", { cwd: "/work", env: {}, mainHalf: "manual" });
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
	});

	it("split, close, focus and a geometry publish without a baseline keep it; a reset leaves it until only main remains", async () => {
		const { first, second } = await twoPanes();
		await setNativeMainHalf(TASK_ID, "manual");

		const third = (await splitNativeTaskPane(TASK_ID, second, "vertical", { cwd: "/work", env: {} })).paneId;
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
		await focusNativeTaskPane(TASK_ID, first);
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
		const tree = (await nativeTaskPaneWindow(TASK_ID))!.tree;
		await setNativeTaskPaneLayout(TASK_ID, { ...tree, zoomedPaneId: first });
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
		await closeNativeTaskPane(TASK_ID, third);
		expect(await mainHalfOf(TASK_ID)).toBe("manual");

		await setNativeTaskPaneLayout(TASK_ID, (await nativeTaskPaneWindow(TASK_ID))!.tree, { mainHalf: { pending: true } });
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
		await setNativeMainHalf(TASK_ID, undefined);
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
		await closeNativeTaskPane(TASK_ID, second);
		await setNativeMainHalf(TASK_ID, undefined);
		expect(await mainHalfOf(TASK_ID)).toBeUndefined();
	});

	it("an applied baseline round-trips through the disk with its tree, grid and reported size", async () => {
		await twoPanes();
		const tree = (await nativeTaskPaneWindow(TASK_ID))!.tree;
		const baseline = { tree, grid: { cols: 120, rows: 40 }, reported: { cols: 60, rows: 40 } };
		await setNativeMainHalf(TASK_ID, baseline);
		expect(await mainHalfOf(TASK_ID)).toEqual(baseline);
	});

	it("a pane that died while the app was down is reconciled out and the baseline survives", async () => {
		const { first, second } = await twoPanes();
		await setNativeMainHalf(TASK_ID, { pending: true });
		_resetBackendForTests();
		for (const [sessionId, entry] of paneRecords) if (sessionId.endsWith(second)) entry.alive = false;
		const window = await nativeTaskPaneWindow(TASK_ID);
		expect(window!.tree.activePaneId).toBeTruthy();
		const state = await nativeTaskPanesState(TASK_ID);
		expect(state!.panes.map((pane) => pane.paneId)).toEqual([first]);
		expect(await mainHalfOf(TASK_ID)).toEqual({ pending: true });
	});

	it("setMainHalf on a torn-down pane set fails instead of writing a record", async () => {
		await expect(setNativeMainHalf(TASK_ID, "manual")).rejects.toThrow();
		expect(await nativeTaskPaneWindow(TASK_ID)).toBeNull();
	});
});

describe("nativeTaskPanesAlive is read-only (fix #4)", () => {
	it("is false for a session that never existed (registering nothing) and true for a live one", async () => {
		expect(await nativeTaskPanesAlive("never-started-task")).toBe(false);
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		expect(await nativeTaskPanesAlive(TASK_ID)).toBe(true);
	});
});

describe("a state read sweeps ownership once (seq 1388)", () => {
	async function growTo(count: number): Promise<NativeTaskPanesState> {
		let state = await startNativeTaskPanes({
			taskId: TASK_ID,
			cwd: "/work",
			env: {},
			launch: LAUNCH,
			cols: 80,
			rows: 24,
		});
		while (state.panes.length < count) {
			const last = state.panes[state.panes.length - 1]!;
			({ state } = await splitNativeTaskPane(TASK_ID, last.paneId, "horizontal", {
				cwd: "/work",
				env: {},
			}));
		}
		return state;
	}

	it("classifies each of six panes exactly once — recover plus listPanes did it twice", async () => {
		await growTo(6);

		classifyCalls.length = 0;
		const state = await nativeTaskPanesState(TASK_ID);

		expect(state!.panes).toHaveLength(6);
		expect(classifyCalls).toHaveLength(6);
		expect(new Set(classifyCalls).size).toBe(6);
		expect(state!.panes.every((pane) => pane.alive)).toBe(true);
	});

	it("still reconciles a pane whose host died out of the state and the layout", async () => {
		const before = await growTo(3);
		const doomed = before.panes[1]!;
		paneRecords.get(doomed.sessionId)!.alive = false;

		const after = await nativeTaskPanesState(TASK_ID);

		expect(after!.panes.map((pane) => pane.paneId)).not.toContain(doomed.paneId);
		expect(after!.panes).toHaveLength(2);
		expect(after!.layout).not.toContain(doomed.paneId);
	});
});

describe("closeNativeTaskPane teardown detection", () => {
	it("reports sessionTornDown when the last pane closes", async () => {
		const state = await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		const { sessionTornDown } = await closeNativeTaskPane(TASK_ID, state.panes[0]!.paneId);
		expect(sessionTornDown).toBe(true);
	});

	it("keeps the main-half baseline for any other close; the last close removes the record with it", async () => {
		const state = await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		const first = state.panes[0]!.paneId;
		const { paneId } = await splitNativeTaskPane(TASK_ID, first, "horizontal", { cwd: "/work", env: {} });
		await setNativeMainHalf(TASK_ID, "manual");
		await closeNativeTaskPane(TASK_ID, paneId);
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
		await closeNativeTaskPane(TASK_ID, first);
		expect(await nativeTaskPaneWindow(TASK_ID)).toBeNull();
	});

	it("drops `dev3 agent exit` state of the closed pane only; stopping the pane set drops the rest", async () => {
		const state = await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 80, rows: 24 });
		const { paneId } = await splitNativeTaskPane(TASK_ID, state.panes[0]!.paneId, "horizontal", { cwd: "/work", env: {} });
		const first = state.panes[0]!.paneId;
		lastTurn.set(`${TASK_ID}:${paneId}`, { event: "Stop", at: 1 });
		lastTurn.set(`${TASK_ID}:${first}`, { event: "Stop", at: 1 });
		await closeNativeTaskPane(TASK_ID, paneId);
		expect([...lastTurn.keys()]).toEqual([`${TASK_ID}:${first}`]);
		await stopNativeTaskPanes(TASK_ID);
		expect(lastTurn.size).toBe(0);
	});
});

const restart = _resetBackendForTests;
const start = () => startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: GRID.cols, rows: GRID.rows });

/** One pane-opening event, the way a caller runs it: split the main pane inside the layout queue. */
function openPane(): Promise<{ paneId: string }> {
	return withMainHalfLayout(TASK, SOCKET, () => splitNativeTaskPane(TASK_ID, MAIN, "horizontal", { cwd: "/work", env: {} }));
}

const closePaneEvent = (paneId: string) => reapplyMainHalfLayout(TASK, SOCKET, () => closeNativeTaskPane(TASK_ID, paneId));
const paneWindow = async () => (await nativeTaskPaneWindow(TASK_ID))!;
/** Whether the window is in the shape dev3 cuts for its panes right now. */
async function isCut(): Promise<boolean> {
	const { tree } = await paneWindow();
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

describe("automatic main-half layout ownership checks", () => {
	it.each(["horizontal", "vertical"] as const)("reuses the ownership check after a %s split", async (orientation) => {
		await start();
		await withMainHalfLayout(TASK, SOCKET, async () => {
			const result = await splitNativeTaskPane(TASK_ID, MAIN, orientation, { cwd: "/work", env: {} });
			classifyCalls.length = 0;
			return result;
		});
		expect(classifyCalls).toHaveLength(0);
		expect(await isCut()).toBe(true);
		expect(await mainHalfOf(TASK_ID)).toMatchObject({ grid: GRID });
	});

	it("reconciles once when reapplying a recovered window", async () => {
		await cutWindowThenRestart(2);
		classifyCalls.length = 0;
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(classifyCalls).toHaveLength(3);
		expect(new Set(classifyCalls).size).toBe(3);
	});
});

describe("the main-half baseline survives an app restart", () => {
	it("a window dev3 cut is cut again when a pane opens after the restart", async () => {
		await cutWindowThenRestart();
		await openPane();
		expect(await isCut()).toBe(true);
		expect(getPaneRects((await paneWindow()).tree).get(MAIN)).toMatchObject({ x: 0, width: 0.5, height: 1 });
		expect(await mainHalfOf(TASK_ID)).toMatchObject({ grid: GRID });
	});

	it.each(["cols", "rows"] as const)("keeps the previous grid when the main pane reports zero %s", async (axis) => {
		await cutWindowThenRestart();
		paneRecords.get(`dev3-task-${TASK_ID}-${MAIN}`)!.record[axis] = 0;
		await openPane();
		restart();
		expect(await mainHalfOf(TASK_ID)).toMatchObject({ grid: GRID, reported: null });
		expect((await readMainHalfWindow(TASK, SOCKET)).managed).toBe(true);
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
		const { tree } = await paneWindow();
		await setNativeTaskPaneLayout(TASK_ID, setSplitRatio(tree, tree.root.id, 0.7), { mainHalf: "manual" });
		expect(await isCut()).toBe(false);
		restart();
		await openPane();
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
		expect(await isCut()).toBe(false);
	});

	it("retries a pending cut after a too-small window grows across a restart", async () => {
		await startNativeTaskPanes({ taskId: TASK_ID, cwd: "/work", env: {}, launch: LAUNCH, cols: 1, rows: GRID.rows });
		await withMainHalfLayout(TASK, SOCKET, () => splitNativeTaskPane(TASK_ID, MAIN, "vertical", { cwd: "/work", env: {} }));
		expect(await mainHalfOf(TASK_ID)).toEqual({ pending: true, arrangement: "rows" });
		expect(await isCut()).toBe(false);
		restart();
		Object.assign(paneRecords.get(`dev3-task-${TASK_ID}-${MAIN}`)!.record, { cols: GRID.cols, rows: GRID.rows / 2 });
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(await isCut()).toBe(true);
		expect(await mainHalfOf(TASK_ID)).toMatchObject({ grid: GRID });
	});

	it("a pane that died while the app was down is reconciled out, the baseline survives and the window is cut again", async () => {
		const [, second] = await cutWindowThenRestart(3);
		for (const [sessionId, entry] of paneRecords) if (sessionId.endsWith(second)) entry.alive = false;
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect((await paneWindow()).panes.map((pane) => pane.paneId)).not.toContain(second);
		expect(await isCut()).toBe(true);
		expect(await mainHalfOf(TASK_ID)).toMatchObject({ grid: GRID });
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
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
	});

	it("a record rewritten by an older build without the field behaves the same", async () => {
		await cutWindowThenRestart();
		dropMainHalfFromDisk();
		await openPane();
		expect(await mainHalfOf(TASK_ID)).toBe("manual");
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
});

describe("a lone main pane", () => {
	it("drops a manual marker from the disk and keeps a pending or applied baseline", async () => {
		await start();
		await setNativeMainHalf(TASK_ID, "manual");
		restart();
		expect((await readMainHalfWindow(TASK, SOCKET)).managed).toBe(true);
		expect(await mainHalfOf(TASK_ID)).toBeUndefined();

		const pending = { pending: true as const, arrangement: "columns" as const };
		await setNativeMainHalf(TASK_ID, pending);
		restart();
		expect((await readMainHalfWindow(TASK, SOCKET)).managed).toBe(true);
		expect(await mainHalfOf(TASK_ID)).toEqual(pending);
		const { tree } = await paneWindow();
		const applied = { tree, grid: GRID, reported: { cols: 80, rows: 24 } };
		await setNativeMainHalf(TASK_ID, applied);
		restart();
		await readMainHalfWindow(TASK, SOCKET);
		expect(await mainHalfOf(TASK_ID)).toEqual(applied);
	});
});
