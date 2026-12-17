/**
 * Backend-neutral splitting and ownership of extra task panes (seq 1376, 1394).
 *
 * Two layers live here. {@link splitTaskPane} is the primitive: one new pane in
 * the task's own terminal, on whichever backend that task runs. On top of it sits
 * the auxiliary-pane layer — a pane one ACTION owns while it runs, deduped by
 * purpose.
 *
 * An auxiliary pane is a visible pane in the task's own terminal that one action
 * owns while it runs: the dev-server output, a git operation, a column agent such
 * as the built-in AI Review. Before this module
 * every such pane was a raw `tmux split-window` against `dev3-task-<id>`, so on a
 * native task the split hit a session that does not exist — the git panes threw,
 * and the dev-server pane failed inside a best-effort catch, leaving the dev
 * script running invisibly. See the audit note on task 987a4829.
 *
 * OWNERSHIP IS DERIVED, NOT REMEMBERED. A pane is re-found by the command it was
 * launched with, exactly as the tmux code has always re-found its own panes with
 * `#{pane_start_command}`. Nothing is cached in RAM (which an app restart would
 * lose while the pane lives on) and nothing new is written under `~/.dev3.0/`.
 *
 * The caller supplies what each backend runs, because the two are not always the
 * same program: the tmux dev-server pane runs a re-attach loop into a nested
 * session, while the native pane runs the dev script itself. Everything around
 * that — placement, dedup, focus safety, labels — lives here.
 *
 * The native path NEVER calls tmux, and the tmux path is byte-identical to what
 * it did before.
 */

import type { Task } from "../shared/types";
import { taskSeqLabel } from "../shared/types";
import * as data from "./data";
import type { TaskPaneBackendKind } from "../shared/task-panes";
import type { SplitOrientation } from "../shared/split-tree";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import type { TerminalLaunchSpec } from "./task-terminal-backend";
import { tmux, taskSessionName, TmuxError, PANE_START_COMMAND_FORMAT, TMUX_WINDOW_NAME_OPTION, WINDOW_NAME_FORMAT, WINDOW_PANE_FORMAT } from "./tmux";
import { normalizeWindowName } from "../shared/window-name";
import {
	closeNativeTaskPane,
	nativeTaskPaneCommands,
	nativeTaskPaneCommandsStrict,
	nativeTaskPanesState,
	splitNativeTaskPane,
	type NativeTaskPaneCommand,
} from "./native-task-panes";
import { TASK_SEQ_ENV } from "./native-terminal-registry/process-naming";
import { dev3TaskTempPath } from "./temp-paths";
import { createLogger } from "./logger";
import { listNativeTaskAgents } from "./native-agent-attribution";
import { stopOpenCodeServer } from "./opencode-server";
import { appendTargetFor, mainWindowId, reapplyMainHalfLayout, withMainHalfLayout } from "./main-half-layout";

const log = createLogger("task-aux-panes");

/** Which action owns the pane. One live pane per purpose per task, at most. */
export type AuxPanePurpose = "devServer" | "gitOp" | "columnAgent" | "setupRerun" | "fileBrowser";

/** Where the new pane lands relative to the pane it splits off. */
export type AuxPanePlacement = "right" | "below";

export interface AuxPaneHandle {
	backend: TaskPaneBackendKind;
	paneId: string;
}

/** Whether the handle names one exact pane: an OpenCode V2 session is only ever bound to such a pane. */
export function hasStablePaneIdentity(handle: AuxPaneHandle): boolean {
	const paneId = handle.paneId.trim();
	return handle.backend === "tmux" ? /^%\d+$/.test(paneId) : paneId.length > 0;
}

/** What a new pane runs and where — shared by every way of opening one. */
export interface TaskPaneLaunch {
	task: Task;
	placement: AuxPanePlacement;
	/** tmux-only pane size (e.g. "50%"); the native SplitTree always splits evenly. */
	size: string;
	cwd: string;
	env?: Record<string, string>;
	socket: string;
	/** English pane title; tmux sets it on the pane, native derives it back from the command. */
	title?: string;
	/** What each backend runs. Often the same script, but not always. */
	tmuxCommand: string;
	nativeLaunch: TerminalLaunchSpec;
	/**
	 * Mirror the pane's output into this file as well. The native backend hands it
	 * to the session host; on tmux the caller sets up its own `pipe-pane`, because
	 * the dev server's tmux pane is not this pane but a nested session's.
	 */
	outputLogPath?: string;
}

export interface OpenAuxPaneSpec extends TaskPaneLaunch {
	purpose: AuxPanePurpose;
	/** One pane of a slotted purpose (a dev server's script base). */
	slot?: string;
	/** Native pane to split off. Defaults to the pane that currently has focus. */
	nativeAnchor?: string;
	/** Leave focus on the new pane (an interactive pane the user opened) on both backends. */
	focusNewPane?: boolean;
}

/**
 * A pane was asked for on a backend that cannot provide one right now. Callers
 * turn this into a disabled control with a reason — never into a silent no-op,
 * and never into a tmux fallback.
 */
export class AuxPaneUnavailableError extends Error {
	constructor(readonly reason: "terminal-not-running") {
		super("the task terminal is not running, so it has no pane to split");
		this.name = "AuxPaneUnavailableError";
	}
}

function backendOf(task: Task): TaskPaneBackendKind {
	return taskTerminalBackendIdentity(task);
}

interface AuxPanePurposeMeta {
	/**
	 * The temp-file suffix whose path identifies this purpose's pane in a launch
	 * command. Both backends launch a script under the task's temp prefix, so the
	 * prefix alone is a stable, per-task, per-purpose marker.
	 *
	 * It carries NO file extension on purpose: the dialect names the generated
	 * script `dev.sh` on POSIX and `dev.ps1` on Windows, so a marker ending in
	 * `.sh` matches nothing on Windows — the pane is invisible to every later
	 * lookup (is it running, replace it, stop it) even though it launched fine.
	 */
	scriptSuffix: string;
	/** English label shown for the pane in the pager and pane picker. */
	title: string;
	/**
	 * Whether this purpose owns one pane PER SLOT rather than one per task. A task
	 * runs one pane per declared dev server, so the dev-server marker has to end at
	 * a boundary: a plain `…-dev` prefix also matches `…-dev-api.sh`, which would
	 * make the default server's lookup find (and close) the API server's pane.
	 * Every generated script name carries an extension, so a trailing `.` is that
	 * boundary on both POSIX and Windows.
	 */
	slotted?: boolean;
	/**
	 * Whether replacing this purpose's pane must be PROVEN before a new one opens.
	 * A dev server or a git operation is idempotent enough that a stubborn old pane
	 * is cosmetic; two agents editing one worktree is not, so a column agent
	 * refuses to launch rather than risk a second one.
	 */
	provenReplace: boolean;
}

const AUX_PANE_PURPOSES: Record<AuxPanePurpose, AuxPanePurposeMeta> = {
	devServer: { scriptSuffix: "dev", title: "Dev Server", provenReplace: false, slotted: true },
	gitOp: { scriptSuffix: "git-", title: "Git", provenReplace: false },
	columnAgent: { scriptSuffix: "col-agent", title: "Column Agent", provenReplace: true },
	setupRerun: { scriptSuffix: "setup-rerun", title: "Setup", provenReplace: false },
	fileBrowser: { scriptSuffix: "yazi", title: "Files", provenReplace: false },
};

/**
 * The substring that identifies a purpose's pane in a launch command.
 *
 * For a slotted purpose, `slot` names ONE of its panes (a dev server's name);
 * omitting it matches every pane the purpose owns, which is what a teardown
 * wants. A slot IS the generated script's base name (`devServerScriptBase`), so
 * the marker and the launch command cannot drift apart.
 */
export function auxPaneMarker(taskId: string, purpose: AuxPanePurpose, slot?: string): string {
	const meta = AUX_PANE_PURPOSES[purpose];
	if (!meta.slotted) return dev3TaskTempPath(taskId, meta.scriptSuffix);
	return dev3TaskTempPath(taskId, slot ? `${slot}.` : meta.scriptSuffix);
}

/** The English label shown for an auxiliary pane in the pager and pane picker. */
export function auxPaneTitle(purpose: AuxPanePurpose): string {
	return AUX_PANE_PURPOSES[purpose].title;
}

/**
 * The purpose a native pane's launch command belongs to, or null for an ordinary
 * pane. Used to label native panes without storing anything.
 */
export function auxPurposeOfCommand(taskId: string, command: string[]): AuxPanePurpose | null {
	const joined = command.join(" ");
	const purposes = Object.keys(AUX_PANE_PURPOSES) as AuxPanePurpose[];
	return purposes.find((purpose) => joined.includes(auxPaneMarker(taskId, purpose))) ?? null;
}

/**
 * Both backends spell the split the same way: `horizontal` puts the new pane to
 * the right, `vertical` puts it below (tmux `-h`/`-v`, SplitTree orientation).
 */
function orientationFor(placement: AuxPanePlacement): SplitOrientation {
	return placement === "right" ? "horizontal" : "vertical";
}

// ── Finding an existing pane ──────────────────────────────────────────────────

/**
 * `strict` decides what a FAILED lookup means. Best-effort callers read a tmux
 * error as "no session, so no pane" — a task whose tmux session is gone genuinely
 * owns nothing. A caller that is about to open a replacement cannot afford that
 * reading: "I could not look" is not "there is nothing there", and treating it as
 * such is how a second review agent gets to run beside the first.
 */
async function findTmuxAuxPanes(
	task: Task,
	purpose: AuxPanePurpose,
	socket: string,
	strict = false,
	slot?: string,
): Promise<string[]> {
	const marker = auxPaneMarker(task.id, purpose, slot);
	try {
		const rows = await tmux.listPanes(PANE_START_COMMAND_FORMAT, { target: taskSessionName(task.id), socket });
		return rows.filter((row) => row.startCommand.includes(marker)).map((row) => row.paneId);
	} catch (err) {
		if (err instanceof TmuxError && !strict) return [];
		throw err;
	}
}

async function findNativeAuxPanes(
	task: Task,
	purpose: AuxPanePurpose,
	strict = false,
	slot?: string,
): Promise<{ paneId: string; shellPid: number; alive: boolean }[]> {
	const marker = auxPaneMarker(task.id, purpose, slot);
	const panes = strict
		? await readNativePanesStrictly(task)
		: await nativeTaskPaneCommands(task.id);
	return panes
		.filter((pane) => pane.command.join(" ").includes(marker))
		.map((pane) => ({ paneId: pane.paneId, shellPid: pane.shellPid, alive: pane.alive }));
}

/**
 * The pane list for a decision that must not guess. The tolerant path collapses
 * three outcomes into an empty list; here only one of them yields one — a pane set
 * that is genuinely absent. An unreadable set, or a pane whose own ownership cannot
 * be established, throws out of the strict read instead.
 */
async function readNativePanesStrictly(task: Task): Promise<NativeTaskPaneCommand[]> {
	const read = await nativeTaskPaneCommandsStrict(task.id);
	switch (read.kind) {
		case "absent":
			return [];
		case "read":
			return read.panes;
	}
}

/**
 * EVERY pane this purpose currently owns. Normally one, but a crash, a second app
 * instance, or a close that quietly failed can leave more, and a caller that only
 * looked at the first would keep replacing one of them forever.
 */
export async function findAuxPanes(
	task: Task,
	purpose: AuxPanePurpose,
	socket: string,
	/**
	 * `strict`: fail instead of reporting an empty list when the lookup itself
	 * cannot run. `slot`: one pane of a slotted purpose; omitted means all of them.
	 */
	options?: { strict?: boolean; slot?: string },
): Promise<AuxPaneHandle[]> {
	if (backendOf(task) === "native") {
		const found = await findNativeAuxPanes(task, purpose, options?.strict === true, options?.slot);
		return found.map(({ paneId }) => ({ backend: "native" as const, paneId }));
	}
	const paneIds = await findTmuxAuxPanes(task, purpose, socket, options?.strict === true, options?.slot);
	return paneIds.map((paneId) => ({ backend: "tmux" as const, paneId }));
}

/** The first pane this purpose owns, or null. */
export async function findAuxPane(task: Task, purpose: AuxPanePurpose, socket: string, slot?: string): Promise<AuxPaneHandle | null> {
	return (await findAuxPanes(task, purpose, socket, { slot }))[0] ?? null;
}

/**
 * True when the purpose owns a pane whose process is still running. A native
 * pane whose command exited lingers as a dead pane showing its last output —
 * visible, but not alive.
 */
export async function auxPaneAlive(task: Task, purpose: AuxPanePurpose, socket: string, slot?: string): Promise<boolean> {
	if (backendOf(task) === "native") {
		return (await findNativeAuxPanes(task, purpose, false, slot)).some((pane) => pane.alive);
	}
	return (await findTmuxAuxPanes(task, purpose, socket, false, slot)).length > 0;
}

/** The pid of the process running in the purpose's native pane, or null. */
export async function nativeAuxPaneShellPid(task: Task, purpose: AuxPanePurpose, slot?: string): Promise<number | null> {
	const found = await findNativeAuxPanes(task, purpose, false, slot);
	return found.find((pane) => pane.alive)?.shellPid ?? null;
}

// ── Opening and closing ───────────────────────────────────────────────────────

/**
 * Close every pane this purpose owns. Idempotent, and best-effort by design:
 * a pane that is already gone is the desired end state, not an error.
 */
export async function closeAuxPane(
	task: Task,
	purpose: AuxPanePurpose,
	socket: string,
	opId?: string,
	slot?: string,
): Promise<void> {
	const handles = await findAuxPanes(task, purpose, socket, { slot });
	if (handles.length === 0) {
		// A stop that owned nothing used to be completely silent, which left "there
		// was no pane" and "the close never ran" indistinguishable in the log (seq 1407).
		log.info("Closed auxiliary pane: nothing owned this purpose", {
			taskId: task.id.slice(0, 8),
			...(opId ? { opId } : {}),
			purpose,
		});
		return;
	}
	await reapplyMainHalfLayout(task, socket, async () => {
		for (const handle of handles) {
			if (handle.backend === "native") {
				await closeNativeTaskPane(task.id, handle.paneId).catch((err) =>
					log.warn("closeAuxPane: native pane close failed", { taskId: task.id.slice(0, 8), purpose, error: String(err) }),
				);
			} else {
				await tmux.killPane(handle.paneId, { socket, bestEffort: true });
			}
			log.info("Closed auxiliary pane", {
				taskId: task.id.slice(0, 8),
				...(opId ? { opId } : {}),
				purpose,
				backend: handle.backend,
				paneId: handle.paneId,
			});
		}
	});
}

/**
 * The pane set could not be read, so whether this purpose already owns a pane is
 * unknown. Refusing is the only safe answer: assuming "none" is what lets a second
 * agent run beside the first.
 */
export class AuxPaneUndecidableError extends Error {
	constructor(readonly purpose: AuxPanePurpose, cause: unknown) {
		super(
			`could not check whether this task already has a ${purpose} pane, so the launch was refused: ` +
				`${cause instanceof Error ? cause.message : String(cause)}`,
			{ cause },
		);
		this.name = "AuxPaneUndecidableError";
	}
}

/**
 * A purpose whose replacement must be proven could not clear the panes it already
 * owns, so opening another one would leave two of them running. The launch is
 * refused instead.
 */
export class AuxPaneReplaceError extends Error {
	constructor(readonly purpose: AuxPanePurpose, readonly remaining: string[], cause?: unknown) {
		super(
			`could not close the ${purpose} pane${remaining.length === 1 ? "" : "s"} a previous run left behind` +
				`${remaining.length ? ` (${remaining.join(", ")} still present)` : ""}` +
				`${cause ? `: ${cause instanceof Error ? cause.message : String(cause)}` : ""}`,
			// The wrapped failure stays reachable for a log or a bug report.
			cause === undefined ? undefined : { cause },
		);
		this.name = "AuxPaneReplaceError";
	}
}

/**
 * Close every pane the purpose owns and PROVE they are gone. Unlike
 * {@link closeAuxPane}, nothing here is best-effort — not the close, and not the
 * LOOKUP: only an observed empty list may let a replacement open, so a lookup
 * that could not run fails the launch instead of reading as "there was nothing".
 */
async function replaceAuxPanes(task: Task, purpose: AuxPanePurpose, socket: string, slot?: string): Promise<void> {
	const existing = await findOwnedPanesStrictly(task, purpose, socket, slot);
	for (const handle of existing) {
		try {
			await closeTaskPane(task, handle, socket);
		} catch (err) {
			throw new AuxPaneReplaceError(purpose, [handle.paneId], err);
		}
		log.info("Closed auxiliary pane", { taskId: task.id.slice(0, 8), purpose, backend: handle.backend, paneId: handle.paneId });
	}
	// Re-read rather than trusting the closes: the pane set is the authority, and
	// a pane that reappears (or was never listed) must still block the launch.
	const remaining = await findOwnedPanesStrictly(task, purpose, socket, slot);
	if (remaining.length > 0) {
		throw new AuxPaneReplaceError(purpose, remaining.map((handle) => handle.paneId));
	}
}

/** The purpose's panes, where a failed lookup is a failure and not an empty set. */
async function findOwnedPanesStrictly(
	task: Task,
	purpose: AuxPanePurpose,
	socket: string,
	slot?: string,
): Promise<AuxPaneHandle[]> {
	try {
		return await findAuxPanes(task, purpose, socket, { strict: true, slot });
	} catch (err) {
		throw new AuxPaneUndecidableError(purpose, err);
	}
}

/**
 * Open the purpose's pane, replacing any pane it already owns so a repeated
 * click can never stack a second one (this also sweeps a native pane left dead
 * by a previous run).
 *
 * The pane opens in the background on both backends — on native it is never
 * published as the active pane — so the agent does not lose input just because a
 * dev server started. `focusNewPane` focuses it instead, for an interactive pane
 * the user opened to type into.
 */
export async function openAuxPane(spec: OpenAuxPaneSpec): Promise<AuxPaneHandle> {
	const { task, purpose, socket, slot } = spec;
	if (AUX_PANE_PURPOSES[purpose].provenReplace) {
		await replaceAuxPanes(task, purpose, socket, slot);
	} else {
		await closeAuxPane(task, purpose, socket, undefined, slot);
	}
	const handle = await splitTaskPane({ ...spec, focus: spec.focusNewPane });
	log.info("Opened auxiliary pane", {
		taskId: task.id.slice(0, 8),
		purpose,
		backend: handle.backend,
		paneId: handle.paneId,
	});
	return handle;
}

// ── The backend-neutral primitive ─────────────────────────────────────────────

export interface SplitTaskPaneSpec extends TaskPaneLaunch {
	/** tmux split target — a session name or a pane id. Defaults to the task session. */
	tmuxTarget?: string;
	/** Native pane to split off. Defaults to the pane that currently has focus. */
	nativeAnchor?: string;
	/** tmux only: the new pane spans the full window height (placement "right") or width ("below"). */
	full?: boolean;
	/**
	 * Focus the new pane (an explicit user action). Default: the pane opens in the
	 * background and the active pane never changes, on both backends.
	 */
	focus?: boolean;
}

/**
 * Open ONE new pane in the task's terminal and, when it joins the main agent's window,
 * re-cut that window so the agent keeps its left half. A split that names no pane
 * lands last in the right half instead of beside whatever pane has focus.
 */
export async function splitTaskPane(spec: SplitTaskPaneSpec): Promise<AuxPaneHandle> {
	return withMainHalfLayout(spec.task, spec.socket, (window) => {
		const append = appendTargetFor(window);
		return splitTaskPaneRaw({
			...spec,
			tmuxTarget: spec.tmuxTarget ?? append,
			nativeAnchor: spec.nativeAnchor ?? append,
		});
	});
}

/**
 * Open ONE new pane in the task's terminal, on whichever backend that task runs,
 * without touching the layout around it. Its callers manage the layout themselves:
 * {@link splitTaskPane}, the extra agent split (`extra-agent-split.ts`) and the named window.
 *
 * The native path never calls tmux and never probes a tmux socket; the tmux path
 * is byte-identical to the raw `split-window` it replaces. A backend that has no
 * pane to split off throws {@link AuxPaneUnavailableError} — never a silent no-op
 * and never a tmux fallback.
 */
export async function splitTaskPaneRaw(spec: SplitTaskPaneSpec): Promise<AuxPaneHandle> {
	const { task, placement, size, cwd, socket, title } = spec;
	// Every extra pane gets the task number, so a native auxiliary host is as
	// readable in a process viewer as the agent's own (seq 1383). Set here rather
	// than at each call site: a future caller inherits it by construction.
	const env = { [TASK_SEQ_ENV]: taskSeqLabel(task), ...spec.env };

	if (backendOf(task) === "native") {
		const state = await nativeTaskPanesState(task.id);
		if (!state || state.panes.length === 0) throw new AuxPaneUnavailableError("terminal-not-running");
		const anchor = spec.nativeAnchor || state.activePaneId || state.panes[0].paneId;

		const { paneId } = await splitNativeTaskPane(task.id, anchor, orientationFor(placement), {
			cwd,
			env,
			launch: spec.nativeLaunch,
			outputLogPath: spec.outputLogPath,
			background: !spec.focus,
		});
		log.info("Split a native task pane", { taskId: task.id.slice(0, 8), paneId, anchor });
		return { backend: "native", paneId };
	}

	try {
		const { paneId, stderr } = await tmux.splitWindow({
			target: spec.tmuxTarget || taskSessionName(task.id),
			orientation: orientationFor(placement),
			full: spec.full,
			size,
			printPaneId: true,
			env,
			cwd,
			focus: spec.focus,
			command: spec.tmuxCommand,
			socket,
		});
		if (stderr.trim()) log.warn("splitTaskPane tmux stderr", { stderr: stderr.trim() });
		// `select-pane -T` only sets the title; it never changes the active pane.
		if (paneId && title) {
			await tmux.selectPane(paneId, { socket, title }).catch(() => {});
		}
		log.info("Split a tmux task pane", { taskId: task.id.slice(0, 8), paneId });
		return { backend: "tmux", paneId: paneId ?? "" };
	} catch (err) {
		if (!(err instanceof TmuxError)) throw err;
		if (err.stderr) log.warn("splitTaskPane tmux stderr", { stderr: err.stderr });
		throw new Error(`tmux split-window failed (exit ${err.exitCode}): ${err.stderr || "unknown error"}`);
	}
}

/**
 * tmux only: open the pane as a NEW WINDOW of the task session, without switching
 * to it — the overflow for a run when no window has room for another usable pane.
 * The native backend has no windows; asking it throws instead of guessing.
 */
export async function openTaskPaneWindow(spec: TaskPaneLaunch & { windowName: string }): Promise<AuxPaneHandle> {
	const { task, socket, title } = spec;
	if (backendOf(task) === "native") throw new Error("the native terminal backend has no windows to open");
	const env = { [TASK_SEQ_ENV]: taskSeqLabel(task), ...spec.env };
	try {
		const { paneId, stderr } = await tmux.newWindow({
			target: `${taskSessionName(task.id)}:`,
			name: spec.windowName,
			detached: true,
			printPaneId: true,
			env,
			cwd: spec.cwd,
			command: spec.tmuxCommand,
			socket,
		});
		if (stderr.trim()) log.warn("openTaskPaneWindow tmux stderr", { stderr: stderr.trim() });
		// `select-pane -T` only titles the pane; it does not switch the current window.
		if (paneId && title) await tmux.selectPane(paneId, { socket, title }).catch(() => {});
		log.info("Opened a tmux task window", { taskId: task.id.slice(0, 8), paneId });
		return { backend: "tmux", paneId: paneId ?? "" };
	} catch (err) {
		if (!(err instanceof TmuxError)) throw err;
		throw new Error(`tmux new-window failed (exit ${err.exitCode}): ${err.stderr || "unknown error"}`);
	}
}

/**
 * The first window (lowest index) of the task session this name belongs to: its
 * `@dev3_window_name`, or `window_name` while automatic-rename is off. An unnamed
 * window's `window_name` is its running command, so it never matches.
 */
async function findTaskWindowByName(task: Task, name: string, socket: string): Promise<string | null> {
	const rows = await tmux.listWindows(WINDOW_NAME_FORMAT, { target: taskSessionName(task.id), socket });
	const effective = (row: (typeof rows)[number]) => row.customName.trim() || (row.autoRename ? "" : row.name);
	return rows.filter((row) => effective(row) === name).sort((a, b) => a.index - b.index)[0]?.windowId ?? null;
}

/** Give a window dev3 just created its sticky name, so the tab reads it instead of the host title. Best-effort. */
async function nameCreatedWindow(paneId: string, name: string, socket: string): Promise<void> {
	if (!paneId) return;
	try {
		const row = await tmux.displayMessage(WINDOW_PANE_FORMAT, { target: paneId, socket });
		if (row?.windowId) await tmux.setWindowOption(row.windowId, TMUX_WINDOW_NAME_OPTION, name, { socket });
	} catch (err) {
		log.warn("Could not name the new task window", { paneId, error: String(err) });
	}
}

/**
 * tmux only: open the pane in the task session's window called `windowName`.
 * Found, the pane splits into that window (then only that window is tiled);
 * missing, a new background window with that name is created and named.
 */
export async function openTaskPaneInNamedWindow(spec: TaskPaneLaunch & { windowName: string }): Promise<AuxPaneHandle> {
	const { task, socket } = spec;
	if (backendOf(task) === "native") throw new Error("the native terminal backend has no windows to open");
	const windowName = normalizeWindowName(spec.windowName);
	if (!windowName) throw new Error("the window name is empty");
	let windowId: string | null;
	try {
		windowId = await findTaskWindowByName(task, windowName, socket);
	} catch (err) {
		if (!(err instanceof TmuxError)) throw err;
		throw new Error(`tmux list-windows failed (exit ${err.exitCode}): ${err.stderr || "unknown error"}`);
	}
	if (!windowId) {
		const handle = await openTaskPaneWindow({ ...spec, windowName });
		await nameCreatedWindow(handle.paneId, windowName, socket);
		return handle;
	}
	if (windowId === (await mainWindowId(task, socket))) {
		// The main window keeps its main-half layout: managed, the pane lands last in the right half.
		return withMainHalfLayout(task, socket, (window) => splitTaskPaneRaw({ ...spec, tmuxTarget: window.managed && window.appendTarget ? window.appendTarget : windowId }));
	}
	const handle = await splitTaskPaneRaw({ ...spec, tmuxTarget: windowId });
	await tmux.selectLayout(windowId, "tiled", { socket }).catch(() => {});
	return handle;
}

/**
 * Close one pane the caller opened, on whichever backend it lives, and PROVE it
 * is gone. Deliberately not best-effort: the caller undoing a half-finished
 * launch has to be able to say whether the panes really went away, and a
 * swallowed failure there turns into a user-facing lie ("none were kept" while
 * two panes are still on screen).
 */
export async function closeTaskPane(task: Task, handle: AuxPaneHandle, socket: string): Promise<void> {
	// kill-pane fires no pane-exited hook, so an OpenCode V2 pane's server is stopped here.
	let sessionId = handle.backend === "native"
		? (await listNativeTaskAgents(task)).find((pane) => pane.paneId === handle.paneId)?.sessionId
		: task.sessionState?.panes.find((pane) => pane.paneId === handle.paneId)?.sessionId;
	await reapplyMainHalfLayout(task, socket, async () => {
		let paneClosed = false;
		try {
			if (handle.backend === "native") {
				const { state } = await closeNativeTaskPane(task.id, handle.paneId);
				if (state?.panes.some((pane) => pane.paneId === handle.paneId)) {
					throw new Error(`native pane ${handle.paneId} is still in the pane set after closing it`);
				}
				paneClosed = true;
			} else {
				await tmux.killPane(handle.paneId, { socket });
				paneClosed = true;
				const project = await data.getProject(task.projectId);
				const removed = await data.updateTaskWith(project, task.id, (current) => {
					const panes = current.sessionState?.panes ?? [];
					const entry = panes.find((pane) => pane.paneId === handle.paneId);
					return {
						updates: entry ? { sessionState: { panes: panes.filter((pane) => pane.paneId !== handle.paneId) } } : {},
						result: entry?.sessionId,
					};
				});
				sessionId = removed.result ?? sessionId;
			}
		} finally {
			if (paneClosed && sessionId) await stopOpenCodeServer(task.id, sessionId);
		}
	});
}
