/**
 * Bind a message to one agent PROCESS (a self-reminder's author, an `--agent`
 * address, a sender awaiting a reply), so a multi-agent task never delivers it to
 * the focused sibling or to the shell an exited agent left behind. Why:
 * decisions/2026/10/06/scheduled-self-reminder-author-binding.md and
 * decisions/2026/10/26/agent-addressed-messages-and-replies.md.
 */

import type { ScheduledMessageAuthor, Task } from "../shared/types";
import { pinTaskPane } from "./pane-input";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { collectProcessInfo } from "./port-scanner";
import { isSameAgentProcess, readAgentProcessSignature } from "./agent-process-signature";
import { NATIVE_FIRST_PANE_ID } from "../shared/split-tree";
import { nativeTaskPaneCommandsStrict, nativeTaskPanesState } from "./native-task-panes";
import { DEFAULT_TMUX_SOCKET, PANE_ID_PID_FORMAT, PANE_START_COMMAND_FORMAT, SERVER_IDENTITY_FORMAT, taskSessionName, tmux } from "./tmux";
import { launchRunScriptPath, retryAgentScriptPath, setupAgentScriptPath } from "./launch-script-paths";
import type { SenderEvidence } from "./sender-evidence";
import { createLogger } from "./logger";

const log = createLogger("scheduled-message-author");

export type AuthorPaneResolution = { ok: true; paneId: string } | { ok: false; detail: string };

/**
 * An agent identity, or why none can be proven. `unsupported` and `no-agent` are
 * answers; `unknown` means a probe failed and says nothing about the agent.
 */
export type AgentIdentity =
	| { ok: true; author: ScheduledMessageAuthor }
	| { ok: false; reason: "unsupported" | "no-agent" | "unknown"; detail: string };

/** Why nothing is captured on Windows: the identity is `pid@start`, and only `ps` or `/proc` read that today. */
export const AGENT_IDENTITY_UNSUPPORTED_DETAIL = "agent identity cannot be verified on Windows yet";

const SCRIPT_RUNTIMES = new Set(["node", "bun", "deno", "python", "python3"]);
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ash", "ksh", "mksh", "tcsh", "csh", "nu", "elvish", "xonsh", "pwsh", "powershell"]);
const MAX_ANCESTRY = 64;
const MAX_WRAPPER_DEPTH = 8;

export type ProcessTable = { parentOf: Map<number, number>; childrenOf: Map<number, number[]>; cmdlines: Map<number, string> };

export async function processTable(): Promise<ProcessTable> {
	// Fresh, never the 5 s poller cache: the CLI asking us may be younger than it.
	const { tree, cmdlines } = await collectProcessInfo({ maxAgeMs: 0 });
	const parentOf = new Map<number, number>();
	for (const [ppid, children] of tree) for (const pid of children) parentOf.set(pid, ppid);
	return { parentOf, childrenOf: tree, cmdlines };
}

function isShell(table: ProcessTable, pid: number): boolean {
	const exe = table.cmdlines.get(pid)?.split(/\s+/)[0] ?? "";
	const name = (exe.split(/[\\/]/).pop() ?? "").replace(/^-/, "").replace(/\.exe$/i, "").toLowerCase();
	return SHELLS.has(name);
}

/**
 * The process an agent pane runs: the direct child of the pane's root (the launch
 * script) on the CLI's ancestry. It must not be a shell, and a shell must sit
 * between it and the CLI — that is an agent's tool call. A human typing in a shell
 * split has no such process, so nothing is captured and routing stays task-level.
 */
function agentAncestor(table: ProcessTable, cliPid: number, rootPid: number): number | null {
	const between: number[] = [];
	let pid = cliPid;
	for (let i = 0; i < MAX_ANCESTRY; i++) {
		const parent = table.parentOf.get(pid);
		if (parent === undefined || parent <= 1) return null;
		if (parent === rootPid) break;
		between.push(pid);
		pid = parent;
	}
	if (table.parentOf.get(pid) !== rootPid || pid === cliPid || isShell(table, pid)) return null;
	return between.slice(1).some((p) => isShell(table, p)) ? pid : null;
}

type PaneRoot = { rootPid: number; paneToken: string };

/** The pane's root pid and its generation token: tmux server token, or the native registry session id. */
async function paneRoot(task: Task, paneId: string): Promise<PaneRoot | null> {
	if (taskTerminalBackendIdentity(task) === "native") {
		const pane = (await nativeTaskPanesState(task.id))?.panes.find((p) => p.paneId === paneId);
		return pane?.alive && pane.shellPid > 0 ? { rootPid: pane.shellPid, paneToken: pane.sessionId } : null;
	}
	const pin = await pinTaskPane(task, paneId);
	if (!pin.ok || pin.incarnation.backend !== "tmux") return null;
	const rows = await tmux.listPanes(PANE_ID_PID_FORMAT, {
		target: taskSessionName(task.id),
		scope: "session",
		socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET,
	}).catch(() => []);
	const rootPid = rows.find((row) => row.paneId === paneId)?.panePid ?? 0;
	return rootPid > 0 ? { rootPid, paneToken: pin.incarnation.serverToken } : null;
}

function unproven(reason: "unsupported" | "no-agent" | "unknown", detail: string): AgentIdentity {
	return { ok: false, reason, detail };
}

/** The recorded entry of `paneId`; a native main agent is recorded without a pane id, as the first entry, unless parked (no live pane: a woken shell or a closed last agent). */
function entryFor(task: Task, paneId: string) {
	const panes = task.sessionState?.panes ?? [];
	const exact = panes.find((p) => p.paneId === paneId);
	if (exact || taskTerminalBackendIdentity(task) !== "native" || paneId !== NATIVE_FIRST_PANE_ID) return exact;
	return panes[0]?.paneId || panes[0]?.parked ? undefined : panes[0];
}

/** Start signature of the native main pane's root process: a restart gets a new root, an exit into the handed-over shell keeps it. */
async function nativeMainGeneration(task: Task, paneId: string, root: PaneRoot): Promise<string> {
	if (taskTerminalBackendIdentity(task) !== "native" || paneId !== NATIVE_FIRST_PANE_ID) return "";
	return readAgentProcessSignature(root.rootPid);
}

/** `withGeneration`: read the native root's start signature too, for callers that store or compare it. */
async function identityOf(task: Task, paneId: string, root: PaneRoot, agentPid: number, withGeneration: boolean): Promise<AgentIdentity> {
	const agentProcess = await readAgentProcessSignature(agentPid);
	if (!agentProcess) return unproven("unknown", "the agent process ended while it was being identified");
	const sessionId = entryFor(task, paneId)?.sessionId ?? null;
	const paneGeneration = withGeneration ? await nativeMainGeneration(task, paneId, root) : "";
	return { ok: true, author: { paneId, sessionId, paneToken: root.paneToken, agentProcess, ...(paneGeneration ? { paneGeneration } : {}) } };
}

/**
 * Why the CLI's pane claim cannot stand: its ancestry passes through another pane's root, or the
 * full pane set cannot be proven (strict read: absent, unreadable, or missing the claimed pane).
 */
async function otherPaneVerdict(task: Task, paneId: string, table: ProcessTable, cliPid: number): Promise<"other-pane" | "unreadable" | null> {
	let panes: Array<{ paneId: string; root: number }>;
	try {
		if (taskTerminalBackendIdentity(task) === "native") {
			const read = await nativeTaskPaneCommandsStrict(task.id);
			if (read.kind !== "read") return "unreadable";
			panes = read.panes.map((p) => ({ paneId: p.paneId, root: p.shellPid }));
		} else {
			const rows = await tmux.listPanes(PANE_ID_PID_FORMAT, { target: taskSessionName(task.id), scope: "session", socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET });
			panes = rows.map((row) => ({ paneId: row.paneId, root: row.panePid }));
		}
	} catch {
		return "unreadable";
	}
	if (!panes.some((p) => p.paneId === paneId)) return "unreadable";
	const others = new Set(panes.filter((p) => p.paneId !== paneId).map((p) => p.root));
	for (let pid: number | undefined = cliPid, i = 0; pid !== undefined && i < MAX_ANCESTRY; pid = table.parentOf.get(pid), i++) {
		if (others.has(pid)) return "other-pane";
	}
	return null;
}

/** `$TMUX` is `<socket path>,<server pid>,<session index>`; the path may itself hold commas. */
function parseTmuxEnv(raw: string | null | undefined): { socketPath: string; serverPid: number } | null {
	const match = /^(.+),(\d+),\d+$/.exec(raw ?? "");
	return match ? { socketPath: match[1], serverPid: Number(match[2]) } : null;
}

/**
 * A CLI the pane's process tree does not reach may speak for the pane only with
 * evidence it runs there: a live pid, this task's id in its env, and (tmux) the
 * task's own tmux server in its `$TMUX`. Null when proven, else the first failed gate.
 */
async function senderRefusal(task: Task, pane: string, table: ProcessTable, cliPid: number, evidence: SenderEvidence): Promise<string | null> {
	const refuse = (gate: string, detail: string) => {
		log.debug("sender fallback refused", { taskId: task.id.slice(0, 8), paneId: pane, gate });
		return detail;
	};
	if (!table.cmdlines.has(cliPid)) return refuse("pid-absent", "the dev3 process is no longer running");
	if (evidence.envTaskId !== task.id) return refuse("task-env", "dev3 runs outside this task's environment");
	if (taskTerminalBackendIdentity(task) !== "native") {
		const claimed = parseTmuxEnv(evidence.tmuxEnv);
		const server = await tmux.listPanes(SERVER_IDENTITY_FORMAT, {
			target: taskSessionName(task.id),
			scope: "session",
			socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET,
		}).then((rows) => rows[0], () => undefined);
		if (!server || !server.socketPath || !(server.serverPid > 0)) {
			return refuse("tmux-server-unreadable", "the task's tmux server could not be read");
		}
		if (!claimed || claimed.socketPath !== server.socketPath || claimed.serverPid !== server.serverPid) {
			return refuse("tmux-server", "dev3 runs under another tmux server");
		}
	}
	const verdict = await otherPaneVerdict(task, pane, table, cliPid);
	if (verdict === "other-pane") return refuse("other-pane", "dev3 runs under another pane of this task");
	if (verdict === "unreadable") return refuse("panes-unreadable", "the task's panes could not be read");
	return null;
}

/**
 * The agent that ran a `dev3` command from `paneId` (the CLI's own pid), or why none can be proven.
 * A wrapper may detach the agent from the CLI's ancestry: a recorded pane then names it, given evidence.
 */
export async function captureSenderAgent(
	task: Task,
	paneId: string | null | undefined,
	cliPid: number | null | undefined,
	options: { generation?: boolean } & SenderEvidence = {},
): Promise<AgentIdentity> {
	if (process.platform === "win32") return unproven("unsupported", AGENT_IDENTITY_UNSUPPORTED_DETAIL);
	const pane = paneId?.trim();
	if (!pane || !cliPid || !Number.isInteger(cliPid)) {
		return unproven("no-agent", "dev3 was not run from a task terminal pane, so there is no sending agent");
	}
	const root = await paneRoot(task, pane);
	if (!root) return unproven("unknown", `the sender's pane ${pane} could not be found`);
	const table = await processTable();
	const agentPid = agentAncestor(table, cliPid, root.rootPid);
	if (!agentPid) {
		if (entryFor(task, pane)) {
			const refusal = await senderRefusal(task, pane, table, cliPid, options);
			if (refusal) return unproven("no-agent", refusal);
			const inPane = await agentInPane(task, pane, root, table, options.generation === true);
			if (inPane.ok || inPane.reason === "unknown") return inPane;
		}
		return unproven("no-agent", "no agent process runs dev3 here (a shell in the pane, or an agent started through a wrapper script)");
	}
	return identityOf(task, pane, root, agentPid, options.generation === true);
}

/** Record the agent that ran `dev3 message` from `paneId`, or null when no agent can be proven. */
export async function captureScheduledMessageAuthor(
	task: Task,
	paneId: string | null | undefined,
	cliPid: number | null | undefined,
	evidence: SenderEvidence = {},
): Promise<ScheduledMessageAuthor | null> {
	const captured = await captureSenderAgent(task, paneId, cliPid, { generation: true, ...evidence });
	return captured.ok ? captured.author : null;
}

/**
 * The agent running in `paneId` right now: the non-shell child of its launch
 * script (through a wrapper script, see {@link launchedAgentPid}), or the same
 * agent started again by hand in the shell it handed over to.
 * `no-agent` only on proof, that shell being the pane root and running no such agent; any shell
 * below the script, a setup script still running or a failed `ps` is `unknown`.
 */
export async function readPaneAgentIdentity(task: Task, paneId: string, options: { generation?: boolean } = {}): Promise<AgentIdentity> {
	if (process.platform === "win32") return unproven("unsupported", AGENT_IDENTITY_UNSUPPORTED_DETAIL);
	const root = await paneRoot(task, paneId);
	if (!root) return unproven("unknown", `pane ${paneId} could not be read`);
	return agentInPane(task, paneId, root, await processTable(), options.generation === true);
}

/** The agent process running in `paneId`: its full command line and pid. Null when it cannot be read (always on Windows). */
export async function paneAgentProcess(task: Task, paneId: string): Promise<{ command: string; pid: number } | null> {
	if (process.platform === "win32") return null;
	const root = await paneRoot(task, paneId);
	if (!root) return null;
	const table = await processTable();
	if (!table.cmdlines.has(root.rootPid)) return null;
	const pid = isHandedOverShell(table, root.rootPid)
		? relaunchedAgentPid(task, paneId, table, root.rootPid)
		: launchedAgentPid(task, paneId, table, root.rootPid, "launch-only");
	const command = typeof pid === "number" ? table.cmdlines.get(pid) : undefined;
	return typeof pid === "number" && command ? { command, pid } : null;
}

async function agentInPane(task: Task, paneId: string, root: PaneRoot, table: ProcessTable, withGeneration: boolean): Promise<AgentIdentity> {
	if (!table.cmdlines.has(root.rootPid)) return unproven("unknown", "the process table could not be read");
	if (isHandedOverShell(table, root.rootPid)) {
		const relaunched = relaunchedAgentPid(task, paneId, table, root.rootPid);
		if (relaunched === "starting") return unproven("unknown", `the agent restarted in pane ${paneId} is not running yet`);
		if (!relaunched) return unproven("no-agent", `the agent in pane ${paneId} has exited`);
		return identityOf(task, paneId, root, relaunched, withGeneration);
	}
	const agentPid = launchedAgentPid(task, paneId, table, root.rootPid, "launch-only");
	if (!agentPid) return unproven("unknown", `no agent process is running in pane ${paneId} yet`);
	return identityOf(task, paneId, root, agentPid, withGeneration);
}

/**
 * Does `paneId` run an agent right now — a live non-shell child of its launch script?
 * A bare shell, at the root or below the script, is what an exited agent leaves: whatever runs
 * in it, a dev server or the agent started again by hand, is not the agent a message may follow.
 */
async function paneRunsAgent(task: Task, paneId: string): Promise<PaneRoot | null> {
	const root = await paneRoot(task, paneId);
	if (!root) return null;
	const table = await processTable();
	if (!table.cmdlines.has(root.rootPid) || isHandedOverShell(table, root.rootPid)) return null;
	return launchedAgentPid(task, paneId, table, root.rootPid, "launch-only") ? root : null;
}

/** The task's launch scripts (no-setup `run`, setup `cmd`): the start command of its main agent pane names one. */
function mainLaunchScripts(task: Task): string[] {
	return [launchRunScriptPath(task.id), setupAgentScriptPath(task.id)];
}

/**
 * Recorded pane ids plus the session panes started from a main launch script. Null when the listing
 * fails, or when fewer such panes exist than paneless entries: the recorded panes alone must never
 * pass for the task's only agents while an entry's pane is unaccounted for.
 */
async function taskSessionAgentCandidates(task: Task, recorded: string[], paneless: number): Promise<string[] | null> {
	try {
		const rows = await tmux.listPanes(PANE_START_COMMAND_FORMAT, {
			target: taskSessionName(task.id),
			scope: "session",
			socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET,
		});
		const scripts = mainLaunchScripts(task);
		const launched = rows.filter((row) => scripts.some((script) => row.startCommand.includes(script))).map((row) => row.paneId);
		const unrecorded = new Set(launched.filter((paneId) => !recorded.includes(paneId)));
		if (unrecorded.size < paneless) {
			log.debug("agent pane candidates unknown: a paneless entry has no launched pane", { taskId: task.id.slice(0, 8) });
			return null;
		}
		return [...new Set([...recorded, ...launched])];
	} catch {
		log.debug("agent pane candidates unknown: the session's panes could not be listed", { taskId: task.id.slice(0, 8) });
		return null;
	}
}

/**
 * The panes of the task that run an agent right now, or null when that cannot be told.
 * A pane counts when it runs its agent, launched or started again by hand; stale records and shell splits never do.
 * Why the candidates are chosen this way: decisions/2026/11/11/pr-watch-subscriber-without-process-link.md.
 */
export async function liveAgentPaneIds(task: Task): Promise<string[] | null> {
	const native = taskTerminalBackendIdentity(task) === "native";
	let candidates: string[];
	if (native) {
		const state = await nativeTaskPanesState(task.id);
		if (!state) return null;
		candidates = state.panes.filter((pane) => pane.alive).map((pane) => pane.paneId);
	} else {
		const recorded = task.sessionState?.panes ?? [];
		if (recorded.some((pane) => !pane.paneId)) {
			const paneless = recorded.filter((pane) => !pane.paneId && !pane.parked).length;
			const found = await taskSessionAgentCandidates(task, recorded.flatMap((pane) => (pane.paneId ? [pane.paneId] : [])), paneless);
			if (!found) return null;
			candidates = found;
		} else candidates = recorded.map((pane) => pane.paneId as string);
	}
	if (process.platform === "win32") {
		return native && candidates.length === 1 && candidates[0] === NATIVE_FIRST_PANE_ID ? candidates : null;
	}
	const table = await processTable();
	const live: string[] = [];
	for (const paneId of new Set(candidates)) {
		const root = await paneRoot(task, paneId);
		if (!root) continue;
		if (!table.cmdlines.has(root.rootPid)) return null; // `ps` failed or raced the pane
		// A pane whose root is a bare interactive shell is a shell once its agent has ended: an agent
		// pane's root is its launch script. Only the same agent started there again by hand counts.
		if (isHandedOverShell(table, root.rootPid)) {
			if (typeof relaunchedAgentPid(task, paneId, table, root.rootPid) === "number") live.push(paneId);
			continue;
		}
		if (launchedAgentPid(task, paneId, table, root.rootPid, "include-relaunched")) live.push(paneId);
	}
	return live;
}

/**
 * Of `paneIds`, the panes whose agent provably exited: the root is the shell it handed over
 * to, running no agent again. Anything a probe cannot establish is left out, never guessed.
 */
export async function exitedAgentPaneIds(task: Task, paneIds: readonly string[]): Promise<string[]> {
	if (process.platform === "win32" || paneIds.length === 0) return [];
	const table = await processTable().catch(() => null);
	if (!table) return [];
	const exited: string[] = [];
	for (const paneId of paneIds) {
		const root = await paneRoot(task, paneId);
		if (!root || !table.cmdlines.has(root.rootPid)) continue;
		if (isHandedOverShell(table, root.rootPid) && !relaunchedAgentPid(task, paneId, table, root.rootPid)) exited.push(paneId);
	}
	return exited;
}

/** What the process table proves about the agent of one pane. */
export type AgentLiveness = "alive" | "exited" | "unknown";

/** A bare interactive shell: what the launch script `exec`s once its agent has ended. */
function isHandedOverShell(table: ProcessTable, pid: number): boolean {
	const words = table.cmdlines.get(pid)?.trim().split(/\s+/) ?? [];
	return words.length === 1 && isShell(table, pid);
}

function binaryName(word: string | undefined): string {
	return (word?.split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "").toLowerCase();
}

/** The command dev3 launched in `paneId` (`claude`, or a wrapper script's name); empty when it is a bare shell. */
function launchedCommand(task: Task, paneId: string): string {
	const launched = binaryName(entryFor(task, paneId)?.agentCmd?.trim().split(/\s+/)[0]);
	return SHELLS.has(launched) ? "" : launched;
}

/** Does `pid` run `launched`: as itself, under a script runtime (`node …/codex`), or as a shell script (a wrapper)? */
function runsLaunched(table: ProcessTable, pid: number, launched: string): boolean {
	const [exe, ...args] = table.cmdlines.get(pid)?.trim().split(/\s+/) ?? [];
	const runtime = binaryName(exe);
	if (runtime === launched) return true;
	return (SCRIPT_RUNTIMES.has(runtime) || SHELLS.has(runtime)) && binaryName(args.find((word) => !word.startsWith("-"))) === launched;
}

/** `pid` itself, or for a wrapper script the first non-shell process it started, looked for through nested shells. */
function agentBehind(table: ProcessTable, pid: number): number | null {
	let shells = [pid];
	for (let depth = 0; depth < MAX_WRAPPER_DEPTH && shells.length > 0; depth++) {
		const agent = shells.find((candidate) => !isShell(table, candidate));
		if (agent !== undefined) return agent;
		shells = shells.flatMap((shell) => table.childrenOf.get(shell) ?? []);
	}
	return null;
}

/**
 * The agent process under a pane's running launch script: its non-shell child, or, when the agent
 * command is a shell script that does not `exec`, the first non-shell process below that script.
 * A shell child running anything else (a setup script) is never looked through, except
 * dev3's own nested launch scripts (`cmd`, `original-cmd`): the native root runs `run`, not them.
 * `include-relaunched` also finds the agent started again by hand in the bare shell that replaced
 * the innermost script. That proves liveness only: its conversation may be a new one, so an
 * identity or a message address is `launch-only`.
 */
function launchedAgentPid(task: Task, paneId: string, table: ProcessTable, rootPid: number, mode: "launch-only" | "include-relaunched"): number | null {
	const children = table.childrenOf.get(rootPid) ?? [];
	const direct = children.find((pid) => !isShell(table, pid));
	if (direct !== undefined) return direct;
	const nested = [setupAgentScriptPath(task.id), retryAgentScriptPath(task.id)];
	const script = children.find((pid) => table.cmdlines.get(pid)?.split(/\s+/).some((word) => nested.includes(word)));
	if (script !== undefined) return launchedAgentPid(task, paneId, table, script, mode);
	const launched = launchedCommand(task, paneId);
	const wrapper = launched ? children.find((pid) => runsLaunched(table, pid, launched)) : undefined;
	if (wrapper !== undefined) return agentBehind(table, wrapper);
	const shell = mode === "include-relaunched" ? children.find((pid) => isHandedOverShell(table, pid)) : undefined;
	const relaunched = shell === undefined ? null : relaunchedAgentPid(task, paneId, table, shell);
	return typeof relaunched === "number" ? relaunched : null;
}

/**
 * The agent the user started again by hand in the shell an exited agent left
 * behind: a child of that shell running the command dev3 launched in this pane
 * (`claude`, `node …/codex`, or a wrapper script). Any other program there is not the agent.
 * `starting`: a wrapper started again that has not started its agent yet.
 */
function relaunchedAgentPid(task: Task, paneId: string, table: ProcessTable, rootPid: number): number | "starting" | null {
	const launched = launchedCommand(task, paneId);
	if (!launched) return null;
	const relaunched = (table.childrenOf.get(rootPid) ?? []).find((pid) => runsLaunched(table, pid, launched));
	return relaunched === undefined ? null : agentBehind(table, relaunched) ?? "starting";
}

/**
 * A pane's agent, seen through the shell that outlives it (`keepShell`).
 * `exited` is proof, not absence of evidence: the pane's launch script has been
 * replaced by the interactive shell it hands over to only after the agent ends,
 * and that shell runs no agent the user started again by hand.
 * A shell below the script can only prove `alive`: a failed setup script leaves one too.
 * Anything a probe cannot establish — no pane id, tmux or `ps` failing, a setup
 * script still running, Windows (no `ps`) — is `unknown`, because the watchdog
 * tears the terminal down on `exited`.
 */
export async function agentPaneLiveness(task: Task, recordedPaneId: string | null | undefined, sharedTable?: ProcessTable): Promise<AgentLiveness> {
	if (process.platform === "win32") return "unknown";
	const paneId = recordedPaneId?.trim();
	if (!paneId) return "unknown";
	const root = await paneRoot(task, paneId);
	if (!root) return "unknown";
	return agentLivenessUnder(task, paneId, root.rootPid, sharedTable ?? await processTable());
}

/** {@link agentPaneLiveness} for a pane whose root process is known, whatever tmux session it sits in. */
export function agentLivenessUnder(task: Task, paneId: string, rootPid: number, table: ProcessTable): AgentLiveness {
	if (!table.cmdlines.has(rootPid)) return "unknown"; // `ps` failed, timed out, or raced the pane
	if (isHandedOverShell(table, rootPid)) {
		const relaunched = relaunchedAgentPid(task, paneId, table, rootPid);
		return relaunched === null ? "exited" : relaunched === "starting" ? "unknown" : "alive";
	}
	return launchedAgentPid(task, paneId, table, rootPid, "include-relaunched") ? "alive" : "unknown";
}

/** {@link agentPaneLiveness} of the task's MAIN agent. */
export async function taskMainAgentLiveness(task: Task, sharedTable?: ProcessTable): Promise<AgentLiveness> {
	return agentPaneLiveness(task, task.sessionState?.panes?.[0]?.paneId, sharedTable);
}

/**
 * True when the main agent provably exited and every pane of the terminal is an idle shell:
 * nothing is lost by replacing it. A dev server, a log tail or another agent in any pane says no.
 */
export async function taskLeftWithIdleShells(task: Task): Promise<boolean> {
	if (await taskMainAgentLiveness(task) !== "exited") return false;
	let roots: number[];
	try {
		if (taskTerminalBackendIdentity(task) === "native") {
			const read = await nativeTaskPaneCommandsStrict(task.id);
			if (read.kind !== "read") return false;
			roots = read.panes.map((pane) => pane.shellPid);
		} else {
			const rows = await tmux.listPanes(PANE_ID_PID_FORMAT, { target: taskSessionName(task.id), scope: "session", socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET });
			roots = rows.map((row) => row.panePid);
		}
	} catch {
		return false;
	}
	const table = await processTable();
	return roots.length > 0 && roots.every((pid) => isIdleShell(table, pid));
}

/** A bare shell running nothing but what a prompt keeps in the background: its own workers and gitstatusd. */
function isIdleShell(table: ProcessTable, pid: number, depth = 0): boolean {
	return depth < MAX_WRAPPER_DEPTH && isHandedOverShell(table, pid) && (table.childrenOf.get(pid) ?? []).every((child) =>
		binaryName(table.cmdlines.get(child)?.trim().split(/\s+/)[0]).startsWith("gitstatusd") || isIdleShell(table, child, depth + 1));
}

/**
 * The pane the author lives in now, or a refusal. The recorded agent process still
 * running proves it outright. If it is gone, the only other acceptable answer is the
 * same conversation resumed somewhere NEW (another pane or tmux server) and running
 * an agent there; the same pane on the same server means the agent exited and what
 * is left is a shell. On native only the main agent can be found again: see
 * {@link resolveNativeMainAuthor}.
 */
export async function resolveScheduledMessageAuthorPane(task: Task, author: ScheduledMessageAuthor): Promise<AuthorPaneResolution> {
	if (process.platform === "win32") return { ok: false, detail: `${AGENT_IDENTITY_UNSUPPORTED_DETAIL}; not sent to another pane` };
	const who = `the addressed agent (pane ${author.paneId}${author.sessionId ? `, session ${author.sessionId.slice(0, 8)}` : ""})`;
	const gone: AuthorPaneResolution = { ok: false, detail: `${who} is no longer running in this task; not sent to another pane` };

	if (await isSameAgentProcess(author.agentProcess)) {
		const root = await paneRoot(task, author.paneId);
		if (root && root.paneToken === author.paneToken) return { ok: true, paneId: author.paneId };
		return gone;
	}

	if (taskTerminalBackendIdentity(task) === "native") return resolveNativeMainAuthor(task, author, gone);
	if (!author.sessionId) return gone;
	const matches = (task.sessionState?.panes ?? []).filter((p) => p.sessionId === author.sessionId && p.paneId);
	if (matches.length > 1) return { ok: false, detail: `${who} matches several panes; not guessing` };
	const candidate = matches[0]?.paneId;
	if (!candidate) return gone;
	const live = await paneRunsAgent(task, candidate);
	if (!live) return gone;
	const moved = candidate !== author.paneId || live.paneToken !== author.paneToken;
	return moved ? { ok: true, paneId: candidate } : gone;
}

/**
 * A native pane keeps its registry session id across a restart, so the generation
 * is the start signature of its root process: a resumed main agent runs under a new
 * root, an agent that exited leaves its shell under the same one. Only the main
 * agent (pane-1, recorded as the first `sessionState` entry) is rebound, and only
 * to the same conversation; anything recorded without a generation is dropped.
 */
async function resolveNativeMainAuthor(task: Task, author: ScheduledMessageAuthor, gone: AuthorPaneResolution): Promise<AuthorPaneResolution> {
	if (author.paneId !== NATIVE_FIRST_PANE_ID || !author.sessionId || !author.paneGeneration) return gone;
	if (entryFor(task, NATIVE_FIRST_PANE_ID)?.sessionId !== author.sessionId) return gone;
	const root = await paneRunsAgent(task, NATIVE_FIRST_PANE_ID);
	if (!root) return gone;
	const current = await readAgentProcessSignature(root.rootPid);
	// Compared by pid: a signature string alone can differ for the same process (lstart is local time).
	const was = rootPidOf(author.paneGeneration);
	return current && Number.isInteger(was) && rootPidOf(current) !== was ? { ok: true, paneId: NATIVE_FIRST_PANE_ID } : gone;
}

const rootPidOf = (signature: string): number => Number.parseInt(signature.split("@")[0] ?? "", 10);
