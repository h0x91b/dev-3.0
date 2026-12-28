/**
 * Product-facing native multi-pane runtime for one task (seq 1311, PR1).
 *
 * ONE owner: a single module-level NativeTerminalBackend instance holds every
 * coordinator. All operations go through it — create, recover/describe, split,
 * focus, close, cleanup. No NativeMultipaneCoordinator is constructed here
 * directly; native-only details (pids, SplitTree, geometry publish) are exposed
 * via native-only methods on the concrete NativeTerminalBackend class.
 *
 * A split pane inherits its cwd and env from the CALLER, which resolves them from
 * the task itself (worktree path + task lifecycle env). This module keeps no
 * per-process memory of them: after an app restart the pane set is recovered from
 * disk, and anything remembered only in RAM would be gone exactly when the user
 * clicks Split.
 *
 * Never touches tmux. Never constructs a second backend or coordinator.
 */

import { createLogger } from "./logger";
import { forgetPaneExitState, forgetTaskExitState } from "./extra-agent-exit-state";
import type { NativeMainHalfBaseline } from "../shared/main-half-layout";
import type { SplitTree } from "../shared/split-tree";
import { serializeSplitTree } from "../shared/split-tree";
import { readJournalTail } from "./native-terminal-registry/journal-read";
import { readRecord } from "./native-terminal-registry/record";
import { stop as stopSession } from "./native-terminal-registry/registry";
import {
	NativeTerminalBackend,
	nativeTaskSessionId,
	nativeTaskTerminalBackend,
	type NativePaneObservation,
	type TerminalLaunchSpec,
	type TerminalPaneCapture,
} from "./task-terminal-backend";
import {
	defineShellLaunchSpec,
	defaultNativeShellLaunchSpec,
} from "./native-terminal-registry/shell-launch";
import type { SplitOrientation } from "../shared/split-tree";
import { dev3ShellPromptEnv } from "./shell-init";

const log = createLogger("native-task-panes");

// ── Types ─────────────────────────────────────────────────────────────────────

export interface NativeTaskPane {
	paneId: string;
	/** Registry session id backing this pane. */
	sessionId: string;
	hostPid: number;
	shellPid: number;
	cols: number;
	rows: number;
	alive: boolean;
}

export interface NativeTaskPanesState {
	taskId: string;
	panes: NativeTaskPane[];
	/** Serialized shared SplitTree (membership + geometry). */
	layout: string;
	activePaneId: string;
}

export interface StartNativeTaskPanesSpec {
	taskId: string;
	cwd: string;
	env: Record<string, string>;
	launch: TerminalLaunchSpec;
	cols: number;
	rows: number;
}

// ── Internal state ────────────────────────────────────────────────────────────

/**
 * ONE backend instance for the process lifetime. Holds all coordinator
 * instances; prevents double-ownership of on-disk coordinator records.
 */
let _backend: NativeTerminalBackend | null = null;

function getBackend(): NativeTerminalBackend {
	if (!_backend) _backend = nativeTaskTerminalBackend();
	return _backend;
}

/** @internal Exposed for tests only. Resets the singleton so tests get a fresh world. */
export function _resetBackendForTests(): void {
	_backend = null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function coordinatorId(taskId: string): string {
	return nativeTaskSessionId(taskId);
}

/**
 * The task's pane set from ONE ownership sweep. Recovery reconciles dead panes
 * exactly as before and hands back the snapshots it just proved, so the panes and
 * the layout come from the same instant instead of two consecutive `ps` passes.
 * `null` means no pane survived — the same verdict `describeSession` returns.
 */
async function buildState(taskId: string): Promise<NativeTaskPanesState | null> {
	return shapeState(taskId, await getBackend().readPaneSet(coordinatorId(taskId)));
}

/**
 * {@link buildState} that does not hide an undecidable read: `null` means recovery
 * ran and no pane survived, while a throw means the pane set could not be read.
 */
async function buildStateStrict(taskId: string): Promise<NativeTaskPanesState | null> {
	return shapeState(taskId, await getBackend().readPaneSetStrict(coordinatorId(taskId)));
}

/** Derived from the backend method so this module keeps its single import seam. */
type ReadPaneSet = Awaited<ReturnType<NativeTerminalBackend["readPaneSet"]>>;

function shapeState(taskId: string, paneSet: ReadPaneSet): NativeTaskPanesState | null {
	if (!paneSet) return null;
	return {
		taskId,
		panes: paneSet.panes.map((snap) => ({
			paneId: snap.paneId,
			sessionId: snap.sessionId,
			hostPid: snap.hostPid,
			shellPid: snap.shellPid,
			cols: snap.cols,
			rows: snap.rows,
			alive: snap.state !== "dead",
		})),
		layout: serializeSplitTree(paneSet.layout),
		activePaneId: paneSet.layout.activePaneId ?? "",
	};
}

/** {@link buildState} for the paths that just mutated the set, so it must exist. */
async function requireState(taskId: string, operation: string): Promise<NativeTaskPanesState> {
	const state = await buildState(taskId);
	if (!state) {
		throw new Error(`native pane set for task ${taskId.slice(0, 8)} vanished during ${operation}`);
	}
	return state;
}

/**
 * Tear down any legacy single-view native session that was created before the
 * multi-pane migration. The old single-view backend used the coordinator id
 * directly as a registry session id (no `-pane-N` suffix). If one is still
 * live it would keep an invisible shell alive forever, and the next
 * coordinator create would collide with it.
 */
async function sweepLegacySingleViewSession(taskId: string): Promise<void> {
	const legacyId = nativeTaskSessionId(taskId);
	const record = readRecord(legacyId);
	if (!record) return;
	// A pane session id from the multi-pane era would not match the bare
	// coordinator id — the legacy id has no "-pane-N" suffix. If we find one
	// that has the bare id, it is pre-migration.
	if (record.sessionId !== legacyId) return;
	log.warn("Sweeping legacy single-view native session before creating multi-pane coordinator", {
		taskId: taskId.slice(0, 8),
		legacySessionId: legacyId,
	});
	await stopSession(legacyId).catch((err) =>
		log.error("Failed to stop legacy single-view session", { legacyId, error: String(err) }),
	);
}

// ── Public API ────────────────────────────────────────────────────────────────

/** Create a new pane set for a task. Fails if one already exists. */
export async function startNativeTaskPanes(spec: StartNativeTaskPanesSpec): Promise<NativeTaskPanesState> {
	const { taskId, cwd, env, launch, cols, rows } = spec;
	const coordId = coordinatorId(taskId);
	const backend = getBackend();

	log.info("Starting native task panes", { taskId: taskId.slice(0, 8), coordId });
	// Sweep any orphaned pre-multipane session before creating the coordinator.
	await sweepLegacySingleViewSession(taskId);

	await backend.openSession({ id: coordId, cwd, env, launch, size: { cols, rows } });

	const state = await requireState(taskId, "start");
	log.info("Native task panes started", {
		taskId: taskId.slice(0, 8),
		paneCount: state.panes.length,
		firstPaneId: state.panes[0]?.paneId,
	});
	return state;
}

/**
 * Rediscover an existing pane set after an app restart. Never spawns.
 * Returns `null` when no coordinator record exists for this task.
 */
export async function recoverNativeTaskPanes(taskId: string): Promise<NativeTaskPanesState | null> {
	return buildState(taskId);
}

/** Current pane set state; returns `null` when no live coordinator exists. */
export async function nativeTaskPanesState(taskId: string): Promise<NativeTaskPanesState | null> {
	return buildState(taskId);
}

/**
 * OBSERVE one pane: evidence about it, with nothing started, stopped or reconciled.
 * Every other reader here recovers, which collapses absent, dead and unprovable into one
 * answer — a caller that must tell those apart uses this.
 */
export function inspectNativeTaskPane(taskId: string, paneId: string): Promise<NativePaneObservation> {
	return getBackend().inspectPane(coordinatorId(taskId), paneId);
}

/**
 * The layout half of the state only: the shared tree plus its active pane. Skips
 * the per-pane `ps` ownership sweep that {@link buildState} needs, which no pane
 * ACTION reads — every action decides from the tree. Recovery still runs, so dead
 * panes are reconciled exactly as before.
 */
export async function nativeTaskPaneLayout(taskId: string): Promise<SplitTree | null> {
	const backend = getBackend();
	const coordId = coordinatorId(taskId);
	const sessionState = await backend.describeSession(coordId);
	if (!sessionState) return null;
	return backend.paneLayout(coordId);
}

/** Recovers the pane set via readPaneSet and returns the tree, live pane snapshots and baseline together. */
export async function nativeTaskPaneWindow(taskId: string): Promise<{
	tree: SplitTree;
	panes: NonNullable<ReadPaneSet>["panes"];
	mainHalf?: NativeMainHalfBaseline;
} | null> {
	const set = await getBackend().readPaneSet(coordinatorId(taskId));
	return set ? { tree: set.layout, panes: set.panes, mainHalf: set.mainHalf } : null;
}

/** For automatic layout after the pane set has already been reconciled. */
export function storedNativeTaskPaneLayout(taskId: string): ReturnType<NativeTerminalBackend["storedPaneLayout"]> {
	return getBackend().storedPaneLayout(coordinatorId(taskId));
}

/** Writes only the main-half baseline in the pane set's record; `undefined` clears a marker only on a lone main pane. */
export function setNativeMainHalf(taskId: string, baseline: NativeMainHalfBaseline | undefined): Promise<void> {
	return getBackend().setPaneMainHalf(coordinatorId(taskId), baseline);
}

/**
 * Split an existing pane, spawning a new independent shell in the task's own
 * cwd and env — both required, so a split can never land in `/tmp` with an empty
 * environment.
 */
export async function splitNativeTaskPane(
	taskId: string,
	fromPaneId: string,
	orientation: SplitOrientation,
	spec: { cwd: string; env: Record<string, string>; launch?: TerminalLaunchSpec; cols?: number; rows?: number; outputLogPath?: string; background?: boolean; mainHalf?: "manual" },
): Promise<{ paneId: string; state: NativeTaskPanesState }> {
	const { cwd } = spec;
	const env = { ...dev3ShellPromptEnv(cwd), ...spec.env };

	// Derive geometry from the source pane's record; fall back to 80×24 and log.
	const backend = getBackend();
	const coordId = coordinatorId(taskId);
	let cols = spec?.cols;
	let rows = spec?.rows;
	if (!cols || !rows) {
		const snapshots = await backend.listPanes(coordId);
		const sourceSnap = snapshots?.find((s) => s.paneId === fromPaneId);
		if (sourceSnap) {
			cols ??= sourceSnap.cols;
			rows ??= sourceSnap.rows;
		} else {
			log.warn("splitNativeTaskPane: source pane record unreadable; using 80×24 fallback", {
				taskId: taskId.slice(0, 8),
				fromPaneId,
			});
			cols ??= 80;
			rows ??= 24;
		}
	}

	// Split through the contract; the default shell runs in the task's cwd/env.
	let viewSpec: { cwd: string; env: Record<string, string>; launch?: TerminalLaunchSpec; orientation: SplitOrientation; outputLogPath?: string; background?: boolean };
	if (spec?.launch) {
		viewSpec = { cwd, env, launch: spec.launch, orientation, outputLogPath: spec.outputLogPath, background: spec.background };
	} else {
		// Default shell: use the platform default in the task's cwd/env.
		const defaults = defaultNativeShellLaunchSpec({ platform: process.platform, cwd, env: process.env });
		const shellLaunch = defineShellLaunchSpec({ ...defaults, env });
		// Pass as TerminalLaunchSpec so the backend builds the right ShellLaunchSpec.
		viewSpec = {
			cwd,
			env,
			launch: { executable: shellLaunch.executable, argv: shellLaunch.argv },
			orientation,
			outputLogPath: spec.outputLogPath,
			background: spec.background,
		};
	}

	const second = await backend.splitView(coordId, fromPaneId, viewSpec, { mainHalf: spec.mainHalf });
	return { paneId: second.id, state: await requireState(taskId, "split") };
}

/** Close a single pane. Closing the last pane tears the pane set down. */
export async function closeNativeTaskPane(
	taskId: string,
	paneId: string,
): Promise<{ sessionTornDown: boolean; state: NativeTaskPanesState | null }> {
	const backend = getBackend();
	const coordId = coordinatorId(taskId);
	await backend.closeView(coordId, paneId);
	forgetPaneExitState(taskId, paneId);
	// A null state IS the teardown signal: no pane of the set survived the close.
	const state = await buildState(taskId);
	if (state) return { sessionTornDown: false, state };
	return { sessionTornDown: true, state: null };
}

/** Publish a geometry-only layout change (same pane set, new ratios/shape); `mainHalf` sets the baseline in the same write; `replaceManual` lets it replace a manual marker. */
export function publishNativeTaskPaneLayout(taskId: string, tree: SplitTree, options: { mainHalf?: NativeMainHalfBaseline; replaceManual?: boolean }): Promise<void> {
	return getBackend().publishPaneGeometry(coordinatorId(taskId), tree, options);
}

export async function setNativeTaskPaneLayout(taskId: string, tree: SplitTree, options: { mainHalf?: NativeMainHalfBaseline } = {}): Promise<NativeTaskPanesState> {
	await publishNativeTaskPaneLayout(taskId, tree, options);
	return requireState(taskId, "setLayout");
}

/** Set the shared active pane (shared focus, not client-local). */
export async function focusNativeTaskPane(taskId: string, paneId: string): Promise<NativeTaskPanesState> {
	const backend = getBackend();
	const coordId = coordinatorId(taskId);
	await backend.focusView(coordId, paneId);
	return requireState(taskId, "focus");
}

/** Type into one native pane, exactly as a viewer's keystrokes would. */
export async function writeNativeTaskPane(taskId: string, paneId: string, data: string): Promise<void> {
	await getBackend().writePane(coordinatorId(taskId), paneId, data);
}

/**
 * Tear down every pane in a task's pane set and VERIFY they are gone.
 * Always verifies — an unconfirmed teardown throws whether or not this process
 * had a cached coordinator. A still-present coordinator would make the next
 * startNativeTaskPanes fail with session-exists.
 */
/**
 * Read-only observation of one pane (`dev3 peek`), through the seam's purely
 * observational capture: a file read with no writer lease and nothing the pane's
 * agent cooperates with (decision 202). Every outcome is a result, so a caller
 * must handle a miss instead of reading text off it.
 */
export function captureNativeTaskPane(
	taskId: string,
	paneId: string,
	historyLines: number,
): Promise<TerminalPaneCapture> {
	return getBackend().captureView(coordinatorId(taskId), paneId, { historyLines });
}

const JOURNAL_HISTORY_LINES = 3000;
/** Ghostty counts its scrollback in bytes. */
const JOURNAL_SCROLLBACK_BYTES = 10_000_000;

/**
 * One pane's recent text, replayed from the bounded raw output its host journals. {@link captureNativeTaskPane} has
 * nothing to read: production hosts publish no screen (capture mode `none`).
 */
export async function nativeTaskPaneText(pane: Pick<NativeTaskPane, "sessionId" | "cols" | "rows">): Promise<string> {
	const { GhosttyLiveParser } = await import("./native-terminal-registry/ghostty-live");
	const parser = await GhosttyLiveParser.create({ cols: pane.cols, rows: pane.rows, scrollbackLimit: JOURNAL_SCROLLBACK_BYTES, embedded: true });
	try {
		for (const chunk of readJournalTail(pane.sessionId)) parser.ingest(chunk);
		const { history, viewport } = parser.project(JOURNAL_HISTORY_LINES);
		return [...history, ...viewport].join("\n");
	} finally {
		parser.dispose();
	}
}

/** The platform's plain shell, for a pane set that starts with one. */
export function nativeShellLaunch(cwd: string): TerminalLaunchSpec {
	const { executable, argv } = defaultNativeShellLaunchSpec({ platform: process.platform, cwd, env: process.env });
	return { executable, argv: [...argv] };
}

export async function stopNativeTaskPanes(taskId: string): Promise<void> {
	forgetTaskExitState(taskId);
	const backend = getBackend();
	const coordId = coordinatorId(taskId);
	await backend.cleanupSession(coordId, { ignoreMissing: true });
	const after = await backend.describeSession(coordId);
	if (after !== null) {
		throw new Error(
			`native pane set for task ${taskId.slice(0, 8)} is still present after teardown — some panes did not exit`,
		);
	}
	log.info("Native task panes stopped", { taskId: taskId.slice(0, 8) });
}

/**
 * The launch command behind every pane of a task, read from the per-pane
 * registry records.
 *
 * This is the native counterpart of tmux's `#{pane_start_command}` listing: it
 * lets a caller re-find a pane it started earlier — after an app restart, when
 * no in-memory ownership map survives — by matching the command it launched.
 * Panes whose record is unreadable are reported with an empty command rather
 * than dropped, so the caller still sees the pane exists.
 */
export interface NativeTaskPaneCommand {
	paneId: string;
	sessionId: string;
	command: string[];
	shellPid: number;
	alive: boolean;
}

/**
 * Same, from a state the caller already read. A pane action rebuilds the state once
 * and needs the labels off it; re-reading would double the ownership sweep.
 */
export function nativeTaskPaneCommandsOf(state: NativeTaskPanesState): NativeTaskPaneCommand[] {
	return state.panes.map((pane) => ({
		paneId: pane.paneId,
		sessionId: pane.sessionId,
		command: readRecord(pane.sessionId)?.shell.command ?? [],
		shellPid: pane.shellPid,
		alive: pane.alive,
	}));
}

export async function nativeTaskPaneCommands(taskId: string): Promise<NativeTaskPaneCommand[]> {
	const state = await nativeTaskPanesState(taskId);
	return state ? nativeTaskPaneCommandsOf(state) : [];
}

/**
 * What a caller learns when "I could not tell" must not be reported as "there is
 * nothing". Exactly two outcomes, both of which a caller has to handle: `absent`
 * means recovery ran and this task owns no pane set, `read` means every pane in the
 * set was identified. Anything else — an unreadable coordinator record, or a pane
 * whose own record is missing or corrupt — throws, so it cannot be ignored by
 * forgetting to check a field.
 */
export type NativeTaskPaneCommandsRead =
	| { kind: "absent" }
	| { kind: "read"; panes: NativeTaskPaneCommand[] };

/**
 * A pane in the set could not be identified, so no caller may claim it is not the
 * pane they are looking for. Distinct from the coordinator-level failure the strict
 * read propagates from recovery.
 */
export class NativePaneIdentityUnknownError extends Error {
	constructor(readonly taskId: string, readonly paneIds: string[]) {
		super(
			`the launch command of pane ${paneIds.join(", ")} cannot be read, `
			+ "so it cannot be told apart from the pane being replaced",
		);
		this.name = "NativePaneIdentityUnknownError";
	}
}

export async function nativeTaskPaneCommandsStrict(taskId: string): Promise<NativeTaskPaneCommandsRead> {
	const state = await buildStateStrict(taskId);
	if (!state) return { kind: "absent" };
	const panes = nativeTaskPaneCommandsOf(state);
	// Strict recovery already refuses an unreadable pane record, so reaching this
	// with an empty command means the record was lost between the two reads.
	const unknown = panes.filter((pane) => pane.command.length === 0).map((pane) => pane.paneId);
	if (unknown.length > 0) throw new NativePaneIdentityUnknownError(taskId, unknown);
	return { kind: "read", panes };
}

/** Ids of the tasks with a native pane set on disk. Reads files only — no recovery, no `ps`. */
export async function nativeTaskIdsOnDisk(): Promise<string[]> {
	const prefix = nativeTaskSessionId("");
	return (await getBackend().listCoordinatorIds())
		.filter((id) => id.startsWith(prefix))
		.map((id) => id.slice(prefix.length));
}

/** A task's pane records as written, with no ownership check. For pollers that cross-check `ps` themselves. */
export function nativeTaskPaneRecords(
	taskId: string,
): Promise<Array<{ paneId: string; hostPid: number; shellPid: number; command: string[] }>> {
	return getBackend().readPaneRecords(coordinatorId(taskId));
}

/**
 * True when the coordinator record exists and contains at least one owned pane.
 * Read-only: does NOT register or cache the recovered coordinator as a side effect.
 */
export async function nativeTaskPanesAlive(taskId: string): Promise<boolean> {
	// describeSession always calls recover() under the hood (decision 169),
	// which reconciles dead panes — a non-null result means ≥1 pane is alive.
	return (await getBackend().describeSession(coordinatorId(taskId))) !== null;
}
