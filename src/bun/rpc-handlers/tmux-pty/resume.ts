import { recordAgentLaunch } from "../../agent-launch-events";
import { isSetupPending } from "../../setup-failure-watch";
import type { AgentFamily, CodingAgent, PaneSessionEntry, PermissionMode, Project, Task } from "../../../shared/types";
import { ACTIVE_STATUSES, getPrimaryStopTarget, taskProtocolMode } from "../../../shared/types";
import * as data from "../../data";
import * as pty from "../../pty-server";
import { ptyWsUrl } from "../../pty-server-access";
import * as agents from "../../agents";
import { autoRoutingContext } from "../../account-router";
import { releaseAutoReservation } from "../../auto-selector";
import { codexAccountIdForHome, defaultAccountPaths, getActiveClaudeConfigDir } from "../../agent-accounts";
import { AUTO_ACCOUNT_ID, isAutoAccountId } from "../../../shared/agent-accounts";
import { chooseTaskCodexConversations, claimCodexChoices, CodexSelectionRefusal, isCodexPane } from "../../codex-task-selection";
import { getAgentAdapter } from "../../../shared/agent-adapters/registry";
import { agentKey } from "../../../shared/agent-adapters/families";
import { assertQaScopeAgent } from "../../../shared/qa-scope";
import * as repoConfig from "../../repo-config";
import { resolveLaunchProject, rootProjectFor } from "../../ops-worktree";
import { taskOwnedFolder } from "../../task-folder";
import { claudeConfigDirHasSession, resolveResumableSessionIds, type UnreadableStore } from "../../agent-transcripts";
import { DEFAULT_TMUX_SOCKET, isNoTmuxServerError, PANE_SESSION_COMMAND_FORMAT, PANE_START_COMMAND_FORMAT, taskSessionName, tmux } from "../../tmux";
import { dev3TaskTempPath } from "../../temp-paths";
import { taskTerminalBackendIdentity } from "../../task-terminal-backend";
import { openTaskPaneInNamedWindow } from "../../task-aux-panes";
import { nativeTaskPaneCommandsStrict, nativeTaskPanesAlive, stopNativeTaskPanes } from "../../native-task-panes";
import { assertTaskWorkspacePresent } from "../../task-workspace-guard";
import { agentLivenessUnder, agentPaneLiveness, processTable, taskLeftWithIdleShells, taskMainAgentLiveness } from "../../scheduled-message-author";
import { isDev3Variant } from "../../../shared/dev3-agent";
import { MOVED_AGENT_MESSAGES } from "../../../shared/preparation-failure";
import { NATIVE_FIRST_PANE_ID } from "../../../shared/split-tree";
import { isArtifactsOffEnv } from "../../../shared/artifacts-switch";
import { ensureArtifactTemplateEnv } from "../../artifact-template";
import type { ResumePaneMode, ResumePaneReport, ResumeUnavailableReason, TaskResumeResult } from "../../../shared/agent-resume";
import { WAKE_SHELL_NOTICE } from "../../../shared/task-hibernate";
import { mainAgentNeverStarted } from "../../../shared/agent-launch-failure";
import { forgetAgyTask } from "../../agy-session-state";
import { forgetTaskExitState, notePaneStartedIdle } from "../../extra-agent-exit-state";
import { prepareOpenCodeLaunch, stopOpenCodeServer, stopOpenCodeServers, writeOpenCodeLaunchScript } from "../../opencode-server";
import { getPushMessage, buildCmdScript, generatedScriptLaunch, log, writeLaunchScript } from "../shared-pure";
import { agentLiveFlag } from "../../agent-live-flag";
import { giveWindowRoom, splitExtraAgentPane } from "../../extra-agent-split";
import { reapplyMainHalfLayout } from "../../main-half-layout";
import { applyAgentHooksToCommand, ensureAgentTrust, forgetClosedAgentPanes, launchTaskPty, notifyBedrockProfileMissing, notifyStaleAccountDropped, openCodeServerEnv } from "./task-launch";
import { launchRunScriptPath, setupAgentScriptPath } from "../../launch-script-paths";
import { beginSetupRestore, cancelSetupRestore, endSetupRestore, setupRestoreIsCurrent } from "./setup-restore-gate";
import { findTaskAcrossProjects, markTerminalAttached, wakeIfHibernated } from "./task-state";

/**
 * Resume pointers for every pane, healed against the transcripts on disk in one
 * pass so no two panes reopen the same conversation (decision 189, #1950).
 */
export function resolveResumeTargets(project: Project, task: Task, panes: readonly PaneSessionEntry[], logsHealing = true): { sessionId: string | null; mode: ResumePaneMode; unreadable?: UnreadableStore }[] {
	// In a folder other tasks share, the newest unclaimed transcript is usually a sibling task's.
	const ownsFolder = !!taskOwnedFolder(project, task, task.worktreePath ?? null);
	const targets = resolveResumableSessionIds(task.worktreePath ?? "", panes.map((pane, i) => ({ ...pane, adoptsOrphan: i === 0 && ownsFolder })));
	return targets.map((target, i) => {
		if (logsHealing && (target.substituted || target.startFresh)) {
			log.warn(target.startFresh
				? "Stored session id is not resumable and every transcript belongs to another pane — starting this pane on a new conversation"
				: "Stored session id is not resumable for this pane — resuming another conversation instead", {
				taskId: task.id.slice(0, 8),
				pane: i === 0 ? "main" : `pane ${i}`,
				stored: panes[i].sessionId,
				using: target.sessionId ?? (target.startFresh ? "fresh-session" : "agent-latest"),
			});
		}
		// `--continue` here would reopen another pane's conversation, so the pane
		// starts on a new one. An extra pane carrying nothing but a command string
		// cannot be launched that way: it stays `agent-latest` and is not started.
		// A Claude main with no id of its own in a shared folder would `--continue` into a sibling's conversation.
		const sharedClaudeMain = i === 0 && !ownsFolder && !target.sessionId && getAgentAdapter(panes[0].agentCmd, panes[0].agentFamily ?? undefined).command === "claude";
		const startsFresh = (target.startFresh && (i === 0 || !!panes[i].agentId)) || sharedClaudeMain;
		const mode: ResumePaneMode = startsFresh ? "fresh-session"
			: !target.sessionId ? "agent-latest"
			: target.substituted ? "substituted"
			: target.verified ? "exact" : "unverified";
		return { sessionId: target.sessionId, mode, ...(target.unreadable ? { unreadable: target.unreadable } : {}) };
	});
}

/** What a resume does with the task's first saved Claude pane, healed the same way the resume heals
 *  it: the conversation it reopens, whether it falls back to the harness's own latest, and the
 *  account the pane runs on today. Null when no saved pane runs Claude. Writes nothing. */
export function claudeResumePickTarget(project: Project, task: Task): { sessionId: string | null; agentLatest: boolean; savedAccountId: string | null | undefined } | null {
	const panes = task.sessionState?.panes ?? [];
	const index = panes.findIndex(paneTakesAccountChoice);
	if (index < 0) return null;
	const { sessionId, mode } = resolveResumeTargets(project, task, panes, false)[index];
	return { sessionId: mode === "fresh-session" ? null : sessionId, agentLatest: mode === "agent-latest", savedAccountId: panes[index].accountId };
}

/** The stored panes, or — when there are none — the lost Codex conversation resumeTask would reopen. Never persisted here. */
export async function sessionStateOrLostCodexPane(project: Project | null, task: Task): Promise<Task["sessionState"] | null> {
	if (task.sessionState?.panes?.length) return task.sessionState;
	if (!project || !task.worktreePath) return null;
	try {
		const resolvedProject = await resolveLaunchProject(project, task, task.worktreePath);
		const lost = await lostCodexMainPane(resolvedProject, task);
		return lost ? { panes: [lost] } : null;
	} catch (err) {
		log.warn("Lost Codex conversation lookup failed (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
		return null;
	}
}

/**
 * A Codex task whose pane record was lost (pane-exit reconciliation emptied it)
 * may still have its conversation on disk. Rebuild the main pane around the one
 * the selection engine would resume; when the choice is unclear the pane keeps
 * no id, so resuming it shows why instead of guessing. Null when the task is not
 * Codex or nothing of this task was found.
 */
async function lostCodexMainPane(project: Project, task: Task): Promise<PaneSessionEntry | null> {
	if (!task.worktreePath || !task.agentId) return null;
	const agent = (await agents.getAllAgents()).find((entry) => entry.id === task.agentId);
	if (!agent) return null;
	const config = agents.findConfig(agent, task.configId);
	const baseCommand = config?.baseCommandOverride || agent.baseCommand;
	if (agentKey(baseCommand, agent.agentFamily) !== "codex") return null;
	const pane: PaneSessionEntry = {
		main: true,
		agentCmd: baseCommand,
		sessionId: null,
		agentId: task.agentId,
		configId: task.configId ?? null,
		...(agent.agentFamily ? { agentFamily: agent.agentFamily } : {}),
	};
	let sessionId: string | null = null;
	try {
		sessionId = (await chooseTaskCodexConversations(project, task, [pane], "explicit-resume", { persist: false })).get(0)?.sessionId ?? null;
	} catch (err) {
		// Something of this task exists but cannot be chosen: offer the resume so it explains itself.
		if (!/No Codex conversation of this task/.test(String(err))) return pane;
		return null;
	}
	if (!sessionId) return null;
	log.warn("Codex task has no pane record — resuming the newest conversation of its worktree", {
		taskId: task.id.slice(0, 8),
		sessionId,
	});
	return { ...pane, sessionId };
}

/** Same harness the relaunch resolves: the pane's agent record first, its own snapshot only without one. */
function paneHarnessCanResume(pane: PaneSessionEntry, allAgents: CodingAgent[]): boolean {
	const agent = pane.agentId ? allAgents.find((entry) => entry.id === pane.agentId) : undefined;
	if (!agent) return getAgentAdapter(pane.agentCmd, pane.agentFamily ?? undefined).supportsResume;
	const config = agents.findConfig(agent, pane.configId);
	return getAgentAdapter(config?.baseCommandOverride || agent.baseCommand, agent.agentFamily).supportsResume;
}

/** The agent a pane from before panes carried an agent id ran, found by its own command; null when none matches. */
export async function agentOfLegacyPane(pane: Pick<PaneSessionEntry, "agentCmd" | "agentFamily">): Promise<CodingAgent | null> {
	const allAgents = await agents.getAllAgents();
	const key = agentKey(pane.agentCmd, pane.agentFamily ?? undefined);
	// Several matches: the builtin one, else none — a pick between custom agents of one CLI would be arbitrary.
	const pick = (matches: CodingAgent[]) => matches.length === 1 ? matches[0] : matches.find((agent) => agent.isDefault) ?? null;
	const sameCommand = allAgents.filter((agent) => agent.baseCommand === pane.agentCmd);
	if (sameCommand.length) return pick(sameCommand);
	// An empty key (family "none", no command) names no CLI: it would match any unrelated agent.
	return key ? pick(allAgents.filter((agent) => agentKey(agent.baseCommand, agent.agentFamily) === key)) : null;
}

/**
 * Whether a saved pane's agent can be launched: deleting an agent leaves the ids saved on panes behind.
 * An unreadable store yields only the shipped builtins, without the user's agents, presets and overrides
 * (an override such as the OpenCode protocol changes the command), so every saved pane is "unknown", whatever
 * its agent or none (a legacy pane resolves by command against the same list).
 */
export async function savedAgentVerdict(agentId: string | null): Promise<"exists" | "deleted" | "unknown"> {
	const { agents: allAgents, storeUnreadable } = await agents.getAllAgentsWithStoreState();
	if (storeUnreadable) return "unknown";
	return agentId === null || allAgents.some((agent) => agent.id === agentId) ? "exists" : "deleted";
}

/** Why a Codex extra stays parked, in words fit for the badge. */
function codexParkedCause(err: unknown): string {
	if (err instanceof CodexSelectionRefusal && err.kind === "account-mismatch") return "a Codex conversation belongs to another account";
	if (err instanceof CodexSelectionRefusal && err.kind === "ambiguous") return "more than one Codex conversation could fit";
	return "a Codex conversation could not be read";
}

/** A resume asked to refuse rather than guess (`dev3 agent resume`) found nothing safe to reopen. Nothing was launched. */
export class ResumeUnavailableError extends Error {
	constructor(readonly reason: ResumeUnavailableReason, message: string, readonly panes?: ResumePaneReport[]) {
		super(message);
	}
}

export interface ResumeTaskOptions {
	/** Replace the live terminal. "always" (user restart) refuses unless every conversation is restored exactly;
	 * "if-exited" (keep-alive) acts only on a dead agent and reopens it like a plain resume. */
	restart?: "always" | "if-exited";
	/** Report a live terminal instead of tearing it down to relaunch. One left with idle shells only counts as dead and is replaced. */
	refuseLive?: boolean;
	/** Refuse when the main pane has no conversation id and would fall back to the harness's own latest. Extras without one are never started. */
	requireSessionIds?: boolean;
	/** Refuse when an agent this resume would start runs a harness that cannot resume and would start over from the description. */
	refuseFresh?: boolean;
	/** Resume every Claude pane on this account instead of its saved one; null is the system login. */
	accountId?: string | null;
}

export type ResumeTaskSessionOutcome =
	| { kind: "resumed"; url: string; result: TaskResumeResult }
	| { kind: "already-running"; backend: "tmux" | "native" };

const resumeFlights = new Map<string, Promise<ResumeTaskSessionOutcome>>();

/** The backend is the ground truth: this process may not hold a handle to a session that is alive. */
export async function taskTerminalAlive(task: Task): Promise<boolean> {
	return taskTerminalBackendIdentity(task) === "native"
		? nativeTaskPanesAlive(task.id)
		: pty.tmuxSessionExists(task.id, task.tmuxSocket ?? DEFAULT_TMUX_SOCKET);
}

/** Alive with something to lose: a terminal its dead agent left with idle shells only is not in use. */
export async function taskTerminalInUse(task: Task): Promise<boolean> {
	return await taskTerminalAlive(task) && !await taskLeftWithIdleShells(task);
}

const TEARDOWN_WAIT_MS = 5_000;
const TEARDOWN_POLL_MS = 100;

/**
 * End a task's terminal and wait until the backend agrees it is gone. A relaunch
 * racing a fire-and-forget `kill-session` attaches to the dying session
 * (`new-session -A`) instead of starting the agent.
 */
async function tearDownTaskTerminal(task: Task): Promise<void> {
	// A reopen still waiting to add its extras must not restore into the session being replaced.
	cancelSetupRestore(task.id);
	// Every agent of the task goes with its terminal; what agy panes were waiting on goes too.
	forgetAgyTask(task.id);
	// Covers the branches that never reach `destroySession`.
	forgetTaskExitState(task.id);
	if (taskTerminalBackendIdentity(task) === "native") {
		if (pty.hasSession(task.id)) await pty.destroySessionAwaited(task.id);
		else await stopNativeTaskPanes(task.id);
		await stopOpenCodeServers(task.id);
		return;
	}
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	// Exactly one kill: a second one still in flight could land on the fresh session.
	if (pty.hasSession(task.id)) pty.destroySession(task.id, socket);
	else await tmux.killSession(taskSessionName(task.id), { socket, bestEffort: true });
	for (let waited = 0; waited < TEARDOWN_WAIT_MS && await pty.tmuxSessionExists(task.id, socket); waited += TEARDOWN_POLL_MS) {
		await new Promise((resolve) => setTimeout(resolve, TEARDOWN_POLL_MS));
	}
	await stopOpenCodeServers(task.id);
}

/**
 * The Resume Session path, shared by the terminal's button and `dev3 agent resume`.
 * One resume per task at a time: a second caller (a click while the CLI resumes,
 * a CLI retry) joins the first instead of tearing its fresh session down.
 */
export function resumeTaskSession(taskId: string, opts: ResumeTaskOptions = {}): Promise<ResumeTaskSessionOutcome> {
	const inFlight = resumeFlights.get(taskId);
	// Joining would drop the account pick and still report success.
	if (inFlight && opts.accountId !== undefined) {
		return Promise.reject(new Error("Another resume of this task is already running. Try the account switch again once it finishes."));
	}
	if (inFlight) return inFlight;
	const run = performTaskResume(taskId, opts).finally(() => resumeFlights.delete(taskId));
	resumeFlights.set(taskId, run);
	return run;
}

export async function resumeTask(params: { taskId: string; restart?: boolean; accountId?: string | null }): Promise<string> {
	let outcome = await resumeTaskSession(params.taskId, params.restart ? { restart: "always" } : { accountId: params.accountId });
	// A concurrent watchdog probe can refuse a live agent; an explicit restart still applies.
	if (params.restart && outcome.kind === "already-running") {
		outcome = await resumeTaskSession(params.taskId, { restart: "always" });
	}
	// An extra skipped for want of its conversation, or on native, had no pane before either: the restart worked.
	if (params.restart && outcome.kind === "resumed" && outcome.result.panes.some((pane) =>
		pane.status === "failed" || (pane.status === "skipped" && outcome.result.backend === "tmux" && (pane.mode === "exact" || pane.mode === "unverified")))) {
		throw new Error("The terminal restarted, but some agent panes could not be restored. Their conversations remain saved.");
	}
	return outcome.kind === "resumed" ? outcome.url : ptyWsUrl(pty.getPtyPort(), params.taskId);
}

/** Only Claude panes take an account choice: a Codex conversation lives in its own account's home. */
export function paneTakesAccountChoice(pane: Pick<PaneSessionEntry, "agentCmd" | "agentFamily">): boolean {
	return agents.isClaudeCommand(pane.agentCmd, pane.agentFamily ?? undefined);
}

/**
 * The checks an account choice must pass whatever the conversations are: a named account
 * that exists and is signed in, and a saved Claude pane for it to reach. Returns that
 * account's config dir. `dev3 agent resume` runs it before asking anybody.
 */
export async function assertResumeAccountUsable(
	accountId: string | null,
	panes: readonly Pick<PaneSessionEntry, "agentCmd" | "agentFamily">[],
	mainOnly: boolean,
	reports?: ResumePaneReport[],
): Promise<string> {
	if (isAutoAccountId(accountId)) {
		throw new ResumeUnavailableError("account-invalid", "Auto picks an account for a new conversation; resume on a named account or the system login.", reports);
	}
	// The native backend relaunches only the main pane; the rest stay saved and are not judged.
	if (!panes.some((pane, i) => paneTakesAccountChoice(pane) && (!mainOnly || i === 0))) {
		throw new ResumeUnavailableError("account-invalid", "No saved pane runs Claude, so there is no account to switch. A Codex conversation stays on the account it started on.", reports);
	}
	try {
		return (await getActiveClaudeConfigDir(accountId)) ?? defaultAccountPaths().claudeHome;
	} catch (err) {
		throw new ResumeUnavailableError("account-invalid", err instanceof Error ? err.message : String(err), reports);
	}
}

/** Refuses an account choice that would fail or silently start over, before anything is woken. */
async function assertAccountReachesPanes(
	accountId: string | null,
	panes: readonly PaneSessionEntry[],
	targets: readonly { sessionId: string | null; mode: ResumePaneMode }[],
	reports: ResumePaneReport[],
	mainOnly: boolean,
	switches: (pane: PaneSessionEntry, i: number) => boolean,
	keepsProjectFolder: (sessionId: string | null) => boolean,
): Promise<void> {
	const configDir = await assertResumeAccountUsable(accountId, panes, mainOnly, reports);
	for (const [i, pane] of panes.entries()) {
		const { sessionId, mode } = targets[i];
		// An extra left on `agent-latest` is never started, so no account can fail to reach it.
		if (!switches(pane, i) || (i > 0 && (mainOnly || mode === "agent-latest"))) continue;
		// The project folder's own login reopens it there, as the launch will. `--continue` only for a
		// pane that ran in that folder (no account): one from another account's folder is elsewhere.
		if ((mode !== "agent-latest" || pane.accountId === undefined) && keepsProjectFolder(sessionId)) continue;
		// `--continue` under another account opens that account's latest, not this pane's conversation.
		if (mode === "agent-latest") {
			throw new ResumeUnavailableError(
				"account-cannot-see-conversation",
				"A saved Claude pane has no conversation id, so on another account it would open that account's latest conversation instead of this one. Nothing was resumed; keep the saved account.",
				reports,
			);
		}
		if (!sessionId || mode === "fresh" || mode === "fresh-session" || claudeConfigDirHasSession(configDir, sessionId)) continue;
		log.warn("Account cannot see the conversation", { sessionId: sessionId.slice(0, 8), configDir });
		throw new ResumeUnavailableError(
			"account-cannot-see-conversation",
			`The chosen account cannot see conversation ${sessionId.slice(0, 8)}: its config folder keeps its own conversation history. Nothing was resumed; keep the saved account or pick another.`,
			reports,
		);
	}
}

/** The relaunched agent is running again: drop the "No agent" mark now, not at the next probe tick. */
async function clearAgentExited(project: Project, task: Task): Promise<void> {
	try {
		let wrote = false;
		// Decided on the row under the lock: the probe may have written since resume started.
		const { task: updated } = await data.updateTaskWith(project, task.id, (current) => {
			wrote = !!current.agentExitedAt;
			return { updates: wrote ? { agentExitedAt: undefined } : {}, result: null };
		});
		if (wrote) getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	} catch (err) {
		log.warn("Failed to clear the agent-exited mark (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

interface ExtraPaneRestore {
	/** Keys the task file; `resolvedProject` supplies the launch config. */
	project: Project;
	resolvedProject: Project;
	task: Task;
	worktreePath: string;
	panes: readonly PaneSessionEntry[];
	targets: readonly { sessionId: string | null; mode: ResumePaneReport["mode"] }[];
	codexHomes: ReadonlyMap<number, string>;
	/** Updated in place, one entry per pane. */
	reports?: ResumePaneReport[];
	accountOverride?: string | null;
	switchesAccount: (pane: PaneSessionEntry, i: number) => boolean;
	/** Panes that stay saved: a reopen restores only what it can resume by a known id. */
	skip?: ReadonlySet<number>;
	/** The pane the agent column hangs on; the session's oldest pane when absent or gone. */
	mainPaneId?: string | null;
	/** False once the session this restore was meant for has been replaced: nothing more is spawned into it. */
	isCurrent?: () => boolean;
}

/** The same agent, whatever id it resumed on: a restart rewrites ids before the panes are restored. */
const sameSavedAgent = (a: PaneSessionEntry, b: PaneSessionEntry) =>
	a.agentCmd === b.agentCmd && (a.agentId ?? null) === (b.agentId ?? null) && (a.configId ?? null) === (b.configId ?? null);

/**
 * Rewrites saved extra panes as stored now, under the task lock: at the saved index, else among the extras,
 * and only an entry of the same agent whose conversation id fits (`exactId`: the same stored id, even none).
 * `apply` returning null removes the entry. The main entry is never touched.
 * Resolves false when `isCurrent` says the session was replaced: nothing was written.
 */
async function rewriteSavedPanes(project: Project, task: Task, changes: ReadonlyArray<{ index: number; saved: PaneSessionEntry; ids: ReadonlyArray<string | null>; apply: (current: PaneSessionEntry) => PaneSessionEntry | null; exactId?: boolean; required?: boolean }>, isCurrent?: () => boolean): Promise<boolean> {
	if (!changes.length) return true;
	const { result: applied } = await data.updateTaskWith(project, task.id, (current) => {
		if (isCurrent && !isCurrent()) return { updates: {}, result: false };
		// A cleared list is an empty one: a required entry missing from it still fails.
		if (!current.sessionState && !changes.some((change) => change.required)) return { updates: {}, result: true };
		const panes = [...(current.sessionState?.panes ?? [])];
		const taken = new Set<number>();
		const removed = new Set<number>();
		for (const { index, saved, ids, apply, exactId, required } of changes) {
			// Ids the update knows (saved, resumed, started): another conversation is another pane, whatever its agent.
			const knowsId = ids.some((id) => id !== null);
			const fits = (i: number) => !taken.has(i) && i !== 0 && !panes[i].main && sameSavedAgent(panes[i], saved) && ((!knowsId && !exactId) || ids.includes(panes[i].sessionId));
			const at = index < panes.length && fits(index) ? index : panes.findIndex((_, i) => fits(i));
			if (at === -1 && required) throw new Error(`Saved pane ${index + 1} disappeared during resume registration.`);
			if (at === -1) {
				log.warn("A saved pane is no longer on the stored list — not rewritten", { taskId: task.id.slice(0, 8), agentId: saved.agentId ?? null, sessionId: saved.sessionId });
				continue;
			}
			taken.add(at);
			const next = apply(panes[at]);
			if (next) panes[at] = next;
			else removed.add(at);
		}
		return { updates: taken.size ? { sessionState: { panes: panes.filter((_, i) => !removed.has(i)) } } : {}, result: true };
	});
	return applied;
}

/** Marks saved panes as parked: no live pane, conversation kept, so a pane exit neither drops nor adopts them. */
async function parkExtraPanes(project: Project, task: Task, panes: readonly PaneSessionEntry[], indices: readonly number[]): Promise<void> {
	try {
		await rewriteSavedPanes(project, task, indices.map((index) => ({ index, saved: panes[index], ids: [panes[index].sessionId], exactId: true, apply: (current) => ({ ...current, paneId: null, parked: true }) })));
	} catch (err) {
		log.warn("Failed to park the extra panes (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/** Removes saved extras with no conversation to come back to. */
async function dropExtraPanes(project: Project, task: Task, panes: readonly PaneSessionEntry[], indices: readonly number[]): Promise<void> {
	try {
		await rewriteSavedPanes(project, task, indices.map((index) => ({ index, saved: panes[index], ids: [panes[index].sessionId], exactId: true, apply: () => null })));
	} catch (err) {
		log.warn("Failed to drop the unresumable extra panes (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/** Brings back panes[1..] next to an already launched main pane, each on its own agent, account and conversation. Returns how many it opened. */
async function restoreExtraPanes({ project, resolvedProject, task, worktreePath, panes, targets, codexHomes, reports, accountOverride, switchesAccount, skip, mainPaneId: anchorPaneId, isCurrent }: ExtraPaneRestore): Promise<number> {
	let restored = 0;
	const backend = taskTerminalBackendIdentity(task);
	if (panes.length > 1 && backend !== "tmux") {
		for (const report of reports?.slice(1) ?? []) report.detail = "The native terminal backend restores only the main pane; this one stays saved.";
	}

	// Resume extra panes (panes[1..]) via split-window.
	// Wait for the tmux session to be ready before splitting.
	if (panes.length > 1 && backend === "tmux") {
		const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
		const maxWaitMs = 3000;
		const pollMs = 100;
		let waited = 0;
		while (!(await pty.tmuxSessionExists(task.id, socket)) && waited < maxWaitMs) {
			await new Promise(r => setTimeout(r, pollMs));
			waited += pollMs;
		}
		if (!(await pty.tmuxSessionExists(task.id, socket))) {
			log.warn("Tmux session not ready after wait — skipping extra pane resume", { taskId: task.id.slice(0, 8) });
			for (const report of reports?.slice(1) ?? []) report.detail = "The tmux session was not ready in time; this pane stays saved.";
		} else {
			const ctx: agents.TemplateContext = {
				taskTitle: task.title,
				taskDescription: "",
				projectName: project.name,
				projectPath: rootProjectFor(project, task).path,
				worktreePath: worktreePath,
			};
			const projectEnv = await repoConfig.resolveProjectEnv(resolvedProject, worktreePath, { foreignCode: task.foreignCode });
			// The new session holds the main pane first (a virtual task's shell comes after it): ids rise with creation.
			const livePaneIds = (await pty.listPaneIds(task.id, socket)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
			const mainPaneId = anchorPaneId && livePaneIds.includes(anchorPaneId) ? anchorPaneId : livePaneIds[0] ?? null;
			const restoreWindowSizing = await giveWindowRoom(task.id, socket);
			const freshPanes = new Map<number, PermissionMode | undefined>();
			const paneIdUpdates: Array<{ index: number; paneId: string; accountId: string | null | undefined; sessionId: string | null; projectLogin: boolean; openCodeSessionId: string | null; reservationKey: string }> = [];
			// A surviving session may not have been reattached since the app restarted: refresh once, before any tab opens.
			if (panes.some((pane, i) => i > 0 && !skip?.has(i) && pane.window)) {
				const session = taskSessionName(task.id);
				await pty.installPaneHooks(session, socket);
				await pty.refreshStalePaneHooks(socket, session);
			}
			const replaced = () => !!isCurrent && !isCurrent();
			/** A server that survives its stop is logged: the loop and the cleanup sweep must still reach the other panes. */
			const stopServer = (sessionId: string) => stopOpenCodeServer(task.id, sessionId).catch((stopError) => {
				log.warn("Could not stop the OpenCode server of an extra pane", { taskId: task.id.slice(0, 8), error: String(stopError) });
			});
			for (let i = 1; i < panes.length; i++) {
				if (skip?.has(i)) continue;
				if (replaced()) break;
				const pane = panes[i];
				let openCodeSessionId: string | null = null;
				const reservationKey = `${task.id}:resume-pane:${crypto.randomUUID()}`;
				// A pane that never spawned gives its Auto reservation back, whichever way the iteration ends.
				let spawned = false;
				try {
					const paneResume = targets[i].sessionId;
					const codexHome = codexHomes.get(i);
					let accountId = codexHome ? codexAccountIdForHome(codexHome) ?? null : switchesAccount(pane, i) ? accountOverride : pane.accountId;
					// Every conversation of this worktree belongs to another pane, so
					// `--continue` would open one of theirs: start this pane over instead.
					const freshSessionId = targets[i].mode === "fresh-session" ? crypto.randomUUID() : null;
					const protocolMode = taskProtocolMode(project, task);
					const cmdOpts: agents.CommandOptions = freshSessionId
						? { sessionId: freshSessionId, accountId, accountFromStore: true, protocolMode }
						: { resume: true, accountId, accountFromStore: true, protocolMode };
					const artifactTemplateEnv = ensureArtifactTemplateEnv(project, task, worktreePath);
					const artifactsOff = isArtifactsOffEnv(artifactTemplateEnv);
					cmdOpts.artifactsOff = artifactsOff;
					cmdOpts.projectEnv = projectEnv;
					// Like the main pane: with no saved account Auto picks one that sees the conversation, for Claude only.
					cmdOpts.autoRouting = await autoRoutingContext(project, reservationKey, projectEnv);
					if (task.foreignCode) {
						cmdOpts.foreignCode = true;
						cmdOpts.setupPending = isSetupPending(task.id);
					}
					if (pane.projectLogin) cmdOpts.projectLogin = true;
					cmdOpts.bedrockProfile = pane.bedrockProfile !== undefined ? pane.bedrockProfile : task.bedrockProfile;
					if (paneResume) cmdOpts.sessionId = paneResume;
					let resumeCmd: string;
					let resumeBaseCmd = pane.agentCmd;
					// The pane's own snapshot is the fallback: without an agent record
					// there is nothing but the command string, and guessing the CLI from
					// a renamed binary is exactly what broke resume.
					let resumeAgentFamily: AgentFamily | undefined = pane.agentFamily ?? undefined;
					let extraEnv: Record<string, string> = {};
					let openCodeLaunch: agents.ResolvedAgentCommand["openCodeLaunch"];
					let projectLogin = !!pane.projectLogin;
					if (pane.agentId) {
						const resolved = await agents.resolveCommandForAgent(pane.agentId, pane.configId, ctx, cmdOpts);
						resumeCmd = resolved.command;
						if (freshSessionId || targets[i].mode === "fresh") freshPanes.set(i, resolved.config?.permissionMode);
						extraEnv = resolved.extraEnv;
						openCodeLaunch = resolved.openCodeLaunch;
						resumeBaseCmd = resolved.config?.baseCommandOverride || resolved.agent?.baseCommand || pane.agentCmd;
						resumeAgentFamily = resolved.agentFamily ?? resumeAgentFamily;
						if (resolved.bedrockProfileMissing) await notifyBedrockProfileMissing(task);
						if (resolved.accountPick) accountId = resolved.resolvedAccountId;
						if (resolved.projectLoginKept) accountId = undefined;
						projectLogin = !!resolved.projectLoginKept;
						if (resolved.staleAccountDropped) {
							accountId = resolved.resolvedAccountId;
							await notifyStaleAccountDropped(task);
						}
					} else {
						if (pane.agentCmd) assertQaScopeAgent(pane.agentCmd);
						resumeCmd = agents.buildResumeCommand(pane.agentCmd, paneResume ?? undefined, resumeAgentFamily) ?? pane.agentCmd;
					}
					if (codexHome) extraEnv.CODEX_HOME = codexHome;
					// The pane inherits the session's project env, so trust follows its CLAUDE_CONFIG_DIR too.
					const paneEnv = { ...projectEnv, ...extraEnv, ...(artifactsOff ? artifactTemplateEnv : {}) };
					await ensureAgentTrust(worktreePath, rootProjectFor(project, task).path, resumeBaseCmd, accountId, task.foreignCode, resumeAgentFamily, paneEnv, { project: resolvedProject, task });
					resumeCmd = await applyAgentHooksToCommand(worktreePath, resumeBaseCmd, resumeCmd, {
						env: paneEnv,
						stopTarget: getPrimaryStopTarget(project.autoReviewEnabled, task.taskType),
						family: resumeAgentFamily,
					});
					if (openCodeLaunch) {
						const serverEnv = openCodeServerEnv(project, task, worktreePath, { ...paneEnv, ...artifactTemplateEnv });
						const prepared = await prepareOpenCodeLaunch({ taskId: task.id, baseCommand: resumeBaseCmd, cwd: worktreePath, env: serverEnv, spec: openCodeLaunch });
						resumeCmd = prepared.command;
						Object.assign(paneEnv, prepared.passwordEnv);
						openCodeSessionId = prepared.sessionId;
					}
					const scriptPath = dev3TaskTempPath(task.id, `resume-pane-${i}.sh`);
					// Export the project env too, like a fresh spawn: a split pane otherwise inherits the main pane's.
					const resumeScript = buildCmdScript(resumeCmd, paneEnv, { keepShell: true, agentLiveFlag: agentLiveFlag({ baseCommand: resumeBaseCmd, family: resumeAgentFamily, tmuxBackend: taskTerminalBackendIdentity(task) === "tmux" }) });
					if (openCodeSessionId) await writeOpenCodeLaunchScript(task.id, openCodeSessionId, scriptPath, resumeScript);
					else await writeLaunchScript(scriptPath, resumeScript, { private: true });
					const wrappedCmd = `bash "${scriptPath}"`;
					// The preparation above awaited: the session may have been replaced meanwhile.
					if (replaced()) {
						if (openCodeSessionId) await stopServer(openCodeSessionId);
						break;
					}
					let newPaneId: string | null;
					if (pane.window) {
						const launch = { task, placement: "right" as const, size: "", cwd: worktreePath, socket, tmuxCommand: wrappedCmd, nativeLaunch: generatedScriptLaunch(scriptPath) };
						newPaneId = (await openTaskPaneInNamedWindow({ ...launch, windowName: pane.window })).paneId || null;
						if (!newPaneId) throw new Error("The agent pane was not created.");
					} else {
						const handle = await splitExtraAgentPane({
							task,
							mainPaneId,
							extraPaneIds: paneIdUpdates.map((update) => update.paneId),
							cwd: worktreePath,
							socket,
							tmuxCommand: wrappedCmd,
							nativeLaunch: generatedScriptLaunch(scriptPath),
						});
						newPaneId = handle.paneId;
						if (!newPaneId) throw new Error("The agent pane was not created.");
					}
					if (newPaneId && replaced()) {
						await tmux.killPane(newPaneId, { socket }).catch((err) => log.warn("Could not close an extra pane of a replaced session", { taskId: task.id.slice(0, 8), paneId: newPaneId, error: String(err) }));
						if (openCodeSessionId) await stopServer(openCodeSessionId);
						break;
					}
					const resumedSessionId = openCodeSessionId ?? freshSessionId ?? paneResume;
					if (newPaneId) {
						spawned = true;
						paneIdUpdates.push({ index: i, paneId: newPaneId, accountId, sessionId: resumedSessionId, projectLogin, openCodeSessionId, reservationKey });
						// Only an agent with turn hooks ever reports the prompt that ends this idle; a hookless one would stay "idle" through its turns.
						if (getAgentAdapter(resumeBaseCmd, resumeAgentFamily).hooksSpec()) notePaneStartedIdle(task.id, newPaneId);
					}
					if (reports) reports[i] = { ...reports[i], status: "resumed", paneId: newPaneId ?? null, accountId: accountId ?? null, sessionId: resumedSessionId };
					log.info("Resumed extra pane", { taskId: task.id.slice(0, 8), paneIndex: i, paneId: newPaneId, command: resumeCmd.slice(0, 100) });
				} catch (err) {
					if (openCodeSessionId) await stopServer(openCodeSessionId);
					log.warn("Failed to resume extra pane", { taskId: task.id.slice(0, 8), paneIndex: i, error: String(err) });
					if (reports) reports[i] = { ...reports[i], status: "failed", detail: String(err) };
				} finally {
					if (!spawned) releaseAutoReservation(reservationKey);
				}
			}
			await restoreWindowSizing();
			restored = paneIdUpdates.length;
			/**
			 * Closes panes nobody recorded and stops their OpenCode servers, each guarded so one failure leaves no other behind.
			 * The window is re-cut around each kill unless the session was replaced, which tears the old window down anyway.
			 */
			const discard = async (updates: typeof paneIdUpdates, detail: string, recut: boolean) => {
				for (const update of updates) {
					freshPanes.delete(update.index);
					releaseAutoReservation(update.reservationKey);
					const kill = () => tmux.killPane(update.paneId, { socket }).catch((closeError) => {
						log.warn("Could not close an unregistered resumed pane", { paneId: update.paneId, error: String(closeError) });
					});
					await (recut ? reapplyMainHalfLayout(task, socket, kill, { mainPaneId }) : kill());
					if (update.openCodeSessionId) {
						await stopServer(update.openCodeSessionId);
					}
					restored--;
					if (reports) reports[update.index] = { ...reports[update.index], status: "failed", detail };
				}
			};
			// Update pane IDs (they change across tmux server restarts) and the ids each pane resumed.
			// A replaced session's ids are dead: the rewrite re-checks that under the lock.
			let sessionReplaced = replaced();
			if (paneIdUpdates.length > 0 && !sessionReplaced) {
				try {
					sessionReplaced = !(await rewriteSavedPanes(project, task, paneIdUpdates.map(({ index, paneId, accountId, sessionId, projectLogin, openCodeSessionId }) => ({
						index,
						saved: panes[index],
						required: !!openCodeSessionId,
						ids: [panes[index].sessionId, targets[index].sessionId, sessionId],
						apply: (prior) => {
							// `--continue` names no id, so the stored one stays. A replaced id was found
							// in this worktree's own store, so the origin goes with the old one.
							const resumed = sessionId ?? prior.sessionId;
							const originCwd = resumed === prior.sessionId ? prior.sessionOriginCwd : undefined;
							return { ...prior, paneId, accountId, sessionId: resumed, sessionOriginCwd: originCwd, parked: undefined, projectLogin: projectLogin || undefined };
						},
					})), isCurrent));
				} catch (err) {
					log.warn("Failed to update pane IDs after resume (non-fatal)", { error: String(err) });
					// A resumed V2 pane nobody recorded would keep a server nobody can stop: undo it.
					await discard(paneIdUpdates.filter((update) => update.openCodeSessionId), `Pane ownership could not be saved: ${String(err)}`, true);
				}
			}
			// Nothing of a replaced session is recorded, so none of its panes may outlive it.
			if (sessionReplaced) await discard(paneIdUpdates, "The session was replaced before this agent was restored.", false);
			for (const { index } of paneIdUpdates) {
				if (freshPanes.has(index)) recordAgentLaunch(panes[index].agentId ?? null, "person", freshPanes.get(index));
			}
		}
	}
	return restored;
}

const SETUP_WAIT_MS = 10 * 60_000;
const SETUP_WAIT_TOTAL_MS = 30 * 60_000;
const SETUP_POLL_MS = 1000;
const SETUP_POLL_MAX_MS = 10_000;
const SETUP_POLL_BACKOFF = 1.5;

interface SetupWaitTiming {
	/** How long neither the agent pane nor the setup pane may show up. */
	timeoutMs: number;
	/** The whole wait, however far setup has come. */
	totalMs: number;
	pollMs: number;
	maxPollMs: number;
}

/**
 * A setup-wrapped launch splits the agent pane off the wrapper pane — at once in parallel mode, once the
 * script succeeded in blocking mode. The agent pane is the one started from the agent's launch script, the
 * wrapper the one started from the session's run script; the wrapper closes itself after setup.
 */
async function findSetupPanes(taskId: string, socket: string): Promise<{ agent: string | null; setupOpen: boolean }> {
	const agentMarker = setupAgentScriptPath(taskId);
	const wrapperMarker = launchRunScriptPath(taskId);
	const rows = await tmux.listPanes(PANE_START_COMMAND_FORMAT, { target: taskSessionName(taskId), scope: "session", socket });
	return {
		agent: rows.find((row) => row.startCommand.includes(agentMarker))?.paneId ?? null,
		setupOpen: rows.some((row) => row.startCommand.includes(wrapperMarker)),
	};
}

type SetupWaitResult = { paneId: string } | { why: string; silent?: true };

/**
 * The agent pane's id once setup is over (extras beside the open setup pane would split the window side by
 * side), or why there will be none. A failed setup in parallel mode still returns the running agent pane.
 */
async function waitForSetupToFinish(project: Project, task: Task, token: symbol, timing: SetupWaitTiming): Promise<SetupWaitResult> {
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	const startedAt = Date.now();
	let pollMs = timing.pollMs;
	let anySeen = false;
	let pollFailed = false;
	for (;;) {
		if (!setupRestoreIsCurrent(task.id, token)) return { why: "a newer reopen took over", silent: true };
		try {
			if (!(await pty.tmuxSessionExists(task.id, socket))) return { why: "the session is gone", silent: true };
			const { agent, setupOpen } = await findSetupPanes(task.id, socket);
			// Both panes were there and now neither is: the user closed them, or the session was replaced.
			if (anySeen && !agent && !setupOpen) return { why: "the setup and agent panes are gone", silent: true };
			anySeen ||= !!agent || setupOpen;
			pollFailed = false;
			if (agent && !setupOpen) return { paneId: agent };
			const current = await data.getTask(project, task.id);
			if (current.setupFailedExitCode != null) return agent && current.setupFailedAgentRunning ? { paneId: agent } : { why: "the setup script failed" };
		} catch (err) {
			// One failed read must not end the wait; the next poll retries, bounded by the overall cap.
			pollFailed = true;
			log.warn("Reading the terminal while waiting for setup failed — retrying", { taskId: task.id.slice(0, 8), error: String(err) });
		}
		const elapsed = Date.now() - startedAt;
		if (elapsed >= timing.totalMs) return { why: pollFailed ? "the terminal could not be read" : "the setup script is still running" };
		if (!anySeen && elapsed >= timing.timeoutMs) return { why: pollFailed ? "the terminal could not be read" : "the agent pane did not appear in time" };
		await new Promise((resolve) => setTimeout(resolve, pollMs));
		pollMs = Math.min(pollMs * SETUP_POLL_BACKOFF, timing.maxPollMs);
	}
}

export interface ReopenedExtraPanesOptions {
	/** The launch ran the project's setup script, so the agent pane is split off a setup pane, possibly much later. */
	waitForSetup?: boolean;
	setupWait?: Partial<SetupWaitTiming>;
}

/** One badge when fewer extras came back than were saved; says what happened to the rest. */
async function notifyFewerExtras(project: Project, task: Task, found: { total: number; restored: number; dropped: number; stuck: string | null }, isCurrent?: () => boolean): Promise<void> {
	const { total, restored, dropped, stuck } = found;
	const parked = total - restored - dropped;
	if (restored >= total) return;
	const causes = [
		...(dropped ? [`${dropped} could not be resumed and ${dropped === 1 ? "was" : "were"} dropped`] : []),
		...(parked > 0 ? [stuck ?? "some could not be started"] : []),
	];
	// The native backend restores only the main pane, so Resume Session cannot bring the rest back there.
	const reason = `Restored ${restored} of ${total} extra agents: ${causes.join("; ")}.${parked > 0 && taskTerminalBackendIdentity(task) === "tmux" ? " The saved ones stay on the task; Resume Session tries them again." : ""}`;
	try {
		// Loaded on demand: ../shared pulls in the desktop shell, which breaks suites that import this module.
		const { pushCliAttention } = await import("../shared");
		// The user may have replaced the session while the import loaded.
		if (isCurrent && !isCurrent()) return;
		pushCliAttention({ taskId: task.id, projectId: project.id, reason });
	} catch (err) {
		log.warn("Could not tell the user that fewer extra agents came back (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/**
 * After a reopen launched the main agent: restores every extra whose conversation is known by id, drops the
 * unrestored ones with no saved id and keeps the rest parked. Never throws: a failed preparation removes the worktree.
 * With a setup script the extras start in the background once the agent pane exists; fewer returning raises a badge.
 */
export async function restoreReopenedExtraPanes(project: Project, task: Task, worktreePath: string, panes: readonly PaneSessionEntry[], resumeTargets: ReturnType<typeof resolveResumeTargets>, options: ReopenedExtraPanesOptions = {}): Promise<void> {
	try {
		// Safety net: the launch already parks them, unless its own write failed or this runs standalone.
		await parkExtraPanes(project, task, panes, panes.slice(1).map((_, i) => i + 1));
		// The native backend restores only the main pane: nothing to choose, the extras stay saved.
		if (taskTerminalBackendIdentity(task) !== "tmux") {
			if (panes.length > 1) await notifyFewerExtras(project, task, { total: panes.length - 1, restored: 0, dropped: 0, stuck: "the native terminal restores only the main agent" });
			return;
		}
		// The verdict comes from the read that built the list: a concurrent read may repair the store meanwhile.
		const { agents: allAgents, storeUnreadable } = await agents.getAllAgentsWithStoreState();
		const targets: { sessionId: string | null; mode: ResumePaneMode }[] = resumeTargets.map(({ sessionId, mode }) => ({ sessionId, mode }));
		const codexHomes = new Map<number, string>();
		const skip = new Set<number>();
		const dropped: number[] = [];
		// Why the extras that stay parked did, in words fit for the badge.
		const parkedCauses = new Set<string>();
		for (let i = 1; i < panes.length; i++) {
			const pane = panes[i];
			let why: string | null = null;
			// Badge words for a `why` that is an error message.
			let cause: string | null = null;
			let noneRecorded = false;
			if (storeUnreadable) {
				// The fallback list holds the shipped builtins only, without the user's agents, presets and overrides: nothing saved is launched from it.
				why = "the agent list could not be read";
			} else if (pane.agentId && !allAgents.some((agent) => agent.id === pane.agentId)) {
				why = "an agent no longer exists";
			} else if (isCodexPane(pane, allAgents) && !pane.sessionId) {
				// Codex records its conversation only once running: with none saved, the reopen selection has nothing to pick.
				why = "no Codex conversation was recorded for it";
			} else if (isCodexPane(pane, allAgents)) {
				try {
					const choice = (await chooseTaskCodexConversations(project, { ...task, worktreePath }, [pane], "reopen", { persist: false })).get(0);
					if (!choice) throw new Error("no conversation chosen");
					targets[i] = { sessionId: choice.sessionId, mode: "exact" };
					codexHomes.set(i, choice.codexHome);
				} catch (err) {
					why = err instanceof Error ? err.message : String(err);
					cause = codexParkedCause(err);
					noneRecorded = err instanceof CodexSelectionRefusal && err.kind === "none";
				}
			} else if (!paneHarnessCanResume(pane, allAgents)) why = "an agent cannot resume a conversation";
			else if (!targets[i].sessionId || targets[i].mode === "agent-latest" || targets[i].mode === "fresh-session") why = pane.sessionId ? "a saved conversation was not found" : "its conversation id is not known";
			if (why) {
				// A known conversation stays saved, parked. Except a `none` verdict of the Codex selector: there is nothing
				// to resume, and parked the entry would make it refuse every later Resume of the whole task.
				const drop = !storeUnreadable && (!pane.sessionId || noneRecorded);
				log.warn("Extra agent not restored on reopen", { taskId: task.id.slice(0, 8), paneIndex: i, reason: why, dropped: drop });
				skip.add(i);
				if (drop) dropped.push(i);
				else parkedCauses.add(cause ?? why);
			}
		}
		if (dropped.length) await dropExtraPanes(project, task, panes, dropped);
		const total = panes.length - 1;
		const report = (restored: number, stuck: string | null, isCurrent?: () => boolean) => notifyFewerExtras(project, task, { total, restored, dropped: dropped.length, stuck }, isCurrent);
		const stayed = parkedCauses.size ? [...parkedCauses].join("; ") : null;
		if (skip.size === total) {
			await report(0, stayed);
			return;
		}
		const restore = (mainPaneId: string | null, isCurrent?: () => boolean) => restoreExtraPanes({ project, resolvedProject: project, task, worktreePath, panes, targets, codexHomes, switchesAccount: () => false, skip, mainPaneId, isCurrent });
		const shortfall = (restored: number) => restored < total - skip.size ? "some could not be started" : stayed;
		if (!options.waitForSetup) {
			const saved = await data.getTask(project, task.id).catch(() => null);
			const restored = await restore(saved?.sessionState?.panes[0]?.paneId ?? null);
			await report(restored, shortfall(restored));
			return;
		}
		const token = beginSetupRestore(task.id);
		const timing: SetupWaitTiming = { timeoutMs: SETUP_WAIT_MS, totalMs: SETUP_WAIT_TOTAL_MS, pollMs: SETUP_POLL_MS, maxPollMs: SETUP_POLL_MAX_MS, ...options.setupWait };
		const stillCurrent = () => setupRestoreIsCurrent(task.id, token);
		void (async () => {
			try {
				const found = await waitForSetupToFinish(project, task, token, timing);
				if ("why" in found) {
					log.warn("Extra agents stay saved — the main agent pane never came up", { taskId: task.id.slice(0, 8), reason: found.why });
					if (!found.silent) await report(0, found.why, stillCurrent);
					return;
				}
				if (!setupRestoreIsCurrent(task.id, token)) {
					log.warn("Extra agents stay saved — the session was replaced while waiting", { taskId: task.id.slice(0, 8) });
					return;
				}
				const restored = await restore(found.paneId, stillCurrent);
				await report(restored, shortfall(restored), stillCurrent);
			} catch (err) {
				log.warn("Extra agents were not restored on reopen (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
			} finally {
				endSetupRestore(task.id, token);
			}
		})();
	} catch (err) {
		log.warn("Extra agents were not restored on reopen (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/**
 * Refuses while an agent of this task still runs in a pane the user moved to another tmux session: a resume or reopen would open its
 * conversation a second time. Pane ids are reused after a tmux server restart, so the pane must run an agent script of the task.
 */
export async function assertNoMovedAgentPane(task: Task): Promise<void> {
	// Nothing starts the terminal agents of a Bobr task again: they only assist.
	if (taskTerminalBackendIdentity(task) !== "tmux" || isDev3Variant(task)) return;
	const recorded = new Set((task.sessionState?.panes ?? []).flatMap((pane) => (pane.paneId && !pane.parked && !pane.columnAgent ? [pane.paneId] : [])));
	if (!recorded.size) return;
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	let rows: Array<{ paneId: string; panePid: number; dead: boolean; sessionName: string; startCommand: string }>;
	try {
		rows = await tmux.listPanes(PANE_SESSION_COMMAND_FORMAT, { scope: "server", socket });
	} catch (err) {
		if (isNoTmuxServerError(err)) return;
		throw new Error(MOVED_AGENT_MESSAGES.unlisted);
	}
	const own = new Set(rows.flatMap((row) => (row.sessionName === taskSessionName(task.id) ? [row.paneId] : [])));
	const agentScripts = ["run.", "cmd.", "spawn-", "resume-pane-", "bughunt-"].map((kind) => dev3TaskTempPath(task.id, kind));
	const moved = rows.filter((row) => !row.dead && recorded.has(row.paneId) && !own.has(row.paneId) && agentScripts.some((script) => row.startCommand.includes(script)));
	if (!moved.length) return;
	const processes = await processTable();
	// An agent that provably ended left only its shell behind: nothing runs twice, whatever the user does in it.
	if (moved.some((row) => agentLivenessUnder(task, row.paneId, row.panePid, processes) !== "exited")) {
		throw new Error(MOVED_AGENT_MESSAGES.running);
	}
}

async function performTaskResume(taskId: string, opts: ResumeTaskOptions): Promise<ResumeTaskSessionOutcome> {
	const params = { taskId };
	log.info("→ resumeTask", { taskId: params.taskId.slice(0, 8) });
	const { task, project } = await findTaskAcrossProjects(params.taskId);
	if (!task || !project || !task.worktreePath) {
		throw new Error(`Cannot resume: task ${params.taskId} not found or has no worktree`);
	}
	const backend = taskTerminalBackendIdentity(task);
	if (opts.restart) {
		if (!ACTIVE_STATUSES.includes(task.status) || task.draft || task.hibernated || task.preparing || task.shuttingDown) {
			throw new Error("Cannot restart: the task must be active and neither preparing, shutting down nor hibernated.");
		}
		assertTaskWorkspacePresent(project, task.worktreePath, task);
		// A user restart must restore everything it stops; the watchdog only revives an agent that already died.
		if (opts.restart === "always" && backend === "native") {
			const live = await nativeTaskPaneCommandsStrict(task.id);
			if ((task.sessionState?.panes.filter((pane) => !pane.parked).length ?? 0) > 1 || (live.kind === "read" && live.panes.some((pane) => pane.paneId !== NATIVE_FIRST_PANE_ID))) {
				throw new Error("Cannot restart a native terminal with extra panes: only its main agent can be restored. Close the extra panes first. Nothing was stopped.");
			}
		}
		// Before anything is claimed or woken: a leave-alone pass must write nothing.
		if (opts.restart === "if-exited" && await taskTerminalAlive(task) && await taskMainAgentLiveness(task) !== "exited") {
			return { kind: "already-running", backend };
		}
	}
	let replacesTerminal = !!opts.restart;
	if (opts.refuseLive && await taskTerminalAlive(task)) {
		if (!await taskLeftWithIdleShells(task)) return { kind: "already-running", backend };
		replacesTerminal = true;
	}
	// A raw `tmux kill-window` fires no hook: forget closed agents before a terminal is replaced.
	if (replacesTerminal || pty.hasSession(task.id)) {
		await forgetClosedAgentPanes(task.id);
		task.sessionState = (await data.getTask(project, task.id)).sessionState;
	}
	await assertNoMovedAgentPane(task);
	const woke = task.hibernated === true;
	const resolvedProject = await resolveLaunchProject(project, task, task.worktreePath);
	const recordedPanes = task.sessionState?.panes ?? [];
	const stored = recordedPanes.filter((pane) => !pane.columnAgent);
	if (stored.length !== recordedPanes.length) task.sessionState = { panes: stored };
	const lost = stored.length ? null : await lostCodexMainPane(resolvedProject, task);
	const panes = lost ? [lost] : [...stored];
	if (!panes.length) {
		throw new ResumeUnavailableError("no-saved-session", `Cannot resume: task ${params.taskId} has no stored pane sessions`);
	}
	if (lost) task.sessionState = { panes };
	// Every Codex pane is chosen from one snapshot; one that cannot be chosen safely, unless an extra without an id,
	// refuses the whole resume. The choice is claimed only after every other refusal below.
	const panesBeforeChoices = [...panes];
	const undecidedExtras = new Set<number>();
	const codexChoices = await chooseTaskCodexConversations(resolvedProject, task, panes, "explicit-resume", { persist: false, undecidedExtras });
	const codexHomes = new Map<number, string>();
	for (const [index, choice] of codexChoices) {
		panes[index] = { ...panes[index], sessionId: choice.sessionId };
		codexHomes.set(index, choice.codexHome);
	}
	// launchTaskPty rewrites pane[0] and copies the rest from here, so it must
	// carry the claimed ids, not the snapshot's.
	if (codexChoices.size) task.sessionState = { panes };
	const allAgents = await agents.getAllAgents();
	const targets = resolveResumeTargets(project, task, panes).map((target, i) => {
		// The launch is unchanged; only the report admits that this harness starts over.
		if (!paneHarnessCanResume(panes[i], allAgents)) return { ...target, mode: "fresh" as const };
		// The selection engine chose a Codex id from the transcripts it read.
		return codexChoices.has(i) && target.sessionId ? { ...target, mode: "exact" as const } : target;
	});
	// The first launch died before a conversation existed: pane 0 starts on the task prompt, everything else resumes as usual.
	const mainNeverStarted = mainAgentNeverStarted(task);
	if (mainNeverStarted) {
		log.warn("Main agent never started — relaunching fresh instead of resuming", { taskId: task.id.slice(0, 8), sessionId: task.launchFailure?.sessionId });
		targets[0] = { sessionId: null, mode: "fresh-session" };
	}
	// Never started: every extra on native (main pane only). On tmux, one with no known id ("latest" may be another pane's,
	// and a CLI that cannot resume would only start over), one whose saved conversation was not found, and a parked one that
	// could only start over: it is kept for its own conversation.
	const skippedExtras = targets.flatMap((target, i) => (i > 0 && (backend !== "tmux" || !panes[i].sessionId || target.mode === "agent-latest" || (panes[i].parked && (target.mode === "fresh-session" || target.mode === "fresh"))) ? [i] : []));
	const accountOverride = opts.accountId;
	// Re-picking the account a pane already runs on is not a switch.
	const switchesAccount = (pane: PaneSessionEntry, i: number) =>
		accountOverride !== undefined && accountOverride !== pane.accountId && !codexHomes.has(i) && paneTakesAccountChoice(pane);
	const reports: ResumePaneReport[] = panes.map((pane, i) => ({
		index: i,
		agentId: pane.agentId,
		configId: pane.configId,
		accountId: (switchesAccount(pane, i) ? accountOverride : pane.accountId) ?? null,
		agentFamily: pane.agentFamily ?? null,
		storedSessionId: stored[i]?.sessionId ?? null,
		sessionId: targets[i].mode === "fresh" ? null : targets[i].sessionId,
		mode: targets[i].mode,
		status: "skipped",
		paneId: null,
	}));
	if (mainNeverStarted) reports[0].detail = "The agent never started, so it was launched fresh with the task prompt instead of resuming a conversation that does not exist.";
	// An extra that is not started has no history to read.
	const unreadableIndex = targets.findIndex((target, i) => target.unreadable && !skippedExtras.includes(i));
	if (unreadableIndex >= 0) {
		const { dir, code } = targets[unreadableIndex].unreadable!;
		const stored = panes[unreadableIndex].sessionId;
		throw new ResumeUnavailableError(
			"history-unreadable",
			`Cannot read this task's conversation history (${dir}: ${code}). The task stays bound to ${stored ? `conversation ${stored.slice(0, 8)}` : "its saved conversation"}. Restore access and resume again, or choose Start fresh for a new conversation.`,
			reports,
		);
	}
	// A parked extra has no pane to stop, so it cannot refuse the restart.
	if (opts.restart === "always" && targets.some((target, i) =>
		!(mainNeverStarted && i === 0) && !(i > 0 && panes[i].parked) && (!target.sessionId || (target.mode !== "exact" && target.mode !== "unverified")
		|| (stored[i]?.sessionId && target.sessionId !== stored[i].sessionId)),
	)) {
		throw new ResumeUnavailableError("session-id-unknown", "Cannot restart: every agent needs its own saved, resumable conversation. Nothing was stopped.", reports);
	}
	if (opts.refuseFresh && targets.some((target, i) => target.mode === "fresh" && !skippedExtras.includes(i))) {
		throw new ResumeUnavailableError(
			"harness-cannot-resume",
			"A saved agent runs on an agent CLI dev3 cannot resume, so it would start over from the task description. Use Resume Session or Start Fresh in the app if that is what you want.",
			reports,
		);
	}
	if (opts.requireSessionIds && targets[0].mode === "agent-latest") {
		throw new ResumeUnavailableError(
			"session-id-unknown",
			"No conversation id is known for the main agent, so the harness would pick its own latest and may start a new conversation.",
			reports,
		);
	}
	if (accountOverride !== undefined) {
		const launch = {
			projectEnv: await repoConfig.resolveProjectEnv(resolvedProject, task.worktreePath, { foreignCode: task.foreignCode }),
			projectPath: rootProjectFor(project, task).path,
			worktreePath: task.worktreePath,
			resume: true,
		};
		const keepsProjectFolder = (sessionId: string | null) =>
			typeof accountOverride === "string" && agents.claudeLaunchKeepsProjectFolder(accountOverride, { ...launch, sessionId: sessionId ?? undefined });
		await assertAccountReachesPanes(accountOverride, panes, targets, reports, backend !== "tmux", switchesAccount, keepsProjectFolder);
	}
	// Keep-alive judged the main agent only: a live extra that would not come back on its own conversation must not die with the old terminal.
	if (opts.restart === "if-exited" && backend === "tmux") {
		for (const [i, pane] of panes.entries()) {
			const comesBack = (targets[i].mode === "exact" || targets[i].mode === "unverified") && (!pane.agentId || allAgents.some((agent) => agent.id === pane.agentId));
			if (i === 0 || pane.parked || comesBack) continue;
			const liveness = await agentPaneLiveness(task, pane.paneId);
			// Not proved either way: left alone, and keep-alive tries again later.
			if (liveness === "unknown") return { kind: "already-running", backend };
			if (liveness === "alive") {
				throw new ResumeUnavailableError("session-id-unknown", "An extra agent that could not be started again on its conversation is still running, so the terminal was not replaced.", reports);
			}
		}
	}
	// No conversation was claimed above, so a refused resume keeps every saved one.
	if (codexChoices.size) await claimCodexChoices(project, task, stored, panesBeforeChoices, codexChoices);
	await wakeIfHibernated(project, task);

	if (replacesTerminal) {
		// Pane-exit reconciliation must not discard the conversations while the old terminal dies.
		const priorState = task.sessionState;
		// An extra with no target keeps its saved id: it may stay parked, unstarted.
		task.sessionState = { panes: panes.map((pane, i) => ({ ...pane, sessionId: i > 0 ? targets[i].sessionId ?? pane.sessionId : targets[i].sessionId, paneId: null, parked: true })) };
		await data.updateTask(project, task.id, { sessionState: task.sessionState });
		try {
			await tearDownTaskTerminal(task);
			if (await taskTerminalAlive(task)) throw new Error("Cannot restart: the previous terminal has not stopped. Try again once it exits.");
		} catch (error) {
			await data.updateTask(project, task.id, { sessionState: priorState });
			throw error;
		}
	} else if (pty.hasSession(params.taskId)) {
		cancelSetupRestore(params.taskId);
		await pty.destroySessionAwaited(params.taskId);
	}

	// Launch main pane (panes[0]) with resume
	const main = panes[0];
	const mainResume = targets[0].sessionId;
	const mainFreshSessionId = targets[0].mode === "fresh-session" ? crypto.randomUUID() : undefined;
	// Start again re-asks Auto when the failed launch ran on Auto's pick, instead of retrying that same account.
	const mainRanOnAutoPick = !!task.accountPick && main.accountId != null && main.accountId === task.accountId;
	const mainAccountRequest = switchesAccount(main, 0) ? accountOverride : mainNeverStarted && mainRanOnAutoPick ? AUTO_ACCOUNT_ID : main.accountId;
	// Extras stay parked until each has its pane, so a pane exit meanwhile deletes none of them.
	const mainAccountId = await launchTaskPty(
		resolvedProject,
		task,
		task.worktreePath,
		main.agentId,
		main.configId,
		false,
		true,
		{ ...(targets[0].mode === "fresh" ? { launchSource: "person" as const } : {}), sessionId: mainResume ?? undefined, accountId: mainAccountRequest, bedrockProfile: main.bedrockProfile, projectLogin: main.projectLogin, codexHome: codexHomes.get(0), freshSessionId: mainFreshSessionId, freshWithTaskPrompt: mainNeverStarted || undefined, parkExtras: true },
	);
	if (mainAccountId !== undefined) reports[0].accountId = mainAccountId;
	// Start Fresh and reconnect read the task's account, so a switch must not revert there.
	if (switchesAccount(main, 0)) await data.updateTask(project, task.id, { accountId: accountOverride });
	reports[0].status = "resumed";
	if (mainFreshSessionId) reports[0].sessionId = mainFreshSessionId;
	const dropped = backend === "tmux" ? skippedExtras.filter((i) => !panes[i].sessionId && !undecidedExtras.has(i)) : [];
	// Matched on the ids stored now: a replaced terminal stored its own.
	if (dropped.length) await dropExtraPanes(project, task, task.sessionState?.panes ?? panes, dropped);
	const restored = await restoreExtraPanes({ project, resolvedProject, task, worktreePath: task.worktreePath, panes, targets, codexHomes, reports, accountOverride, switchesAccount, skip: new Set(skippedExtras) });
	// On native, `restoreExtraPanes` has already said why the extras stay saved.
	if (backend === "tmux" && skippedExtras.length) {
		for (const i of skippedExtras) {
			log.warn("Extra agent not resumed: it has no conversation to resume", { taskId: task.id.slice(0, 8), paneIndex: i });
			reports[i].detail = dropped.includes(i)
				? "It has no conversation to resume, so it was not started and is no longer saved."
				: undecidedExtras.has(i) ? "More than one agent could own the Codex conversation found, so it was not started. It stays saved."
				: "Its saved conversation could not be reopened, so it was not started. It stays saved.";
		}
		await notifyFewerExtras(project, task, { total: panes.length - 1, restored, dropped: dropped.length, stuck: null });
	}

	await markTerminalAttached(project, task);
	await clearAgentExited(project, task);

	try {
		const mainPaneId = (await data.getTask(project, params.taskId)).sessionState?.panes?.[0]?.paneId ?? null;
		reports[0] = { ...reports[0], paneId: mainPaneId };
	} catch (err) {
		log.warn("Could not read the main pane id after resume (non-fatal)", { error: String(err) });
	}
	getPushMessage()?.("taskTerminalResumed", { taskId: params.taskId, projectId: project.id });

	const url = ptyWsUrl(pty.getPtyPort(), params.taskId);
	log.info("← resumeTask", { taskId: params.taskId.slice(0, 8) });
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	return {
		kind: "resumed",
		url,
		result: {
			taskId: task.id,
			seq: task.seq,
			projectId: project.id,
			backend,
			...(backend === "tmux" ? { tmux: { socket, session: taskSessionName(task.id) } } : {}),
			woke,
			panes: reports,
		},
	};
}

export async function restartTask(params: { taskId: string }): Promise<string> {
	log.info("→ restartTask", { taskId: params.taskId.slice(0, 8) });
	const { task, project } = await findTaskAcrossProjects(params.taskId);
	if (!task || !project || !task.worktreePath) {
		throw new Error(`Cannot restart: task ${params.taskId} not found or has no worktree`);
	}
	await wakeIfHibernated(project, task);

	// Destroy any dead session in memory
	cancelSetupRestore(params.taskId);
	if (pty.hasSession(params.taskId)) {
		await pty.destroySessionAwaited(params.taskId);
	}

	// Remember agent info before clearing
	// A pane that ran the global default does not pin it: starting fresh follows the current default.
	const mainPane = task.sessionState?.panes?.[0];
	const pinnedPane = mainPane?.agentFromDefault ? undefined : mainPane;
	const agentId = pinnedPane?.agentId ?? task.agentId;
	const configId = pinnedPane?.configId ?? task.configId;

	// The agents being replaced take their waits with them, before their identities are overwritten.
	forgetAgyTask(task.id);

	// Clear old session state — a new one will be generated by launchTaskPty.
	// The abandoned conversation stays on disk; the floor keeps a scan off it.
	const priorState = { sessionState: task.sessionState ?? null, codexScanFloorAt: task.codexScanFloorAt ?? null };
	await data.updateTask(project, task.id, { sessionState: null, codexScanFloorAt: new Date().toISOString() });

	const resolvedProject = await resolveLaunchProject(project, task, task.worktreePath);
	try {
		await launchTaskPty(
			resolvedProject,
			task,
			task.worktreePath,
			agentId,
			configId,
			false,
			false,
		);
	} catch (err) {
		// A refused launch must not cost the saved conversation.
		await data.updateTask(project, task.id, priorState);
		throw err;
	}

	await markTerminalAttached(project, task);
	await clearAgentExited(project, task);

	const url = ptyWsUrl(pty.getPtyPort(), params.taskId);
	log.info("← restartTask", { taskId: params.taskId.slice(0, 8) });
	return url;
}

/**
 * The wake screen's "plain shell": the task's terminal comes back with a shell
 * and no agent. Unlike {@link restartTask} it neither re-runs the brief nor
 * clears `sessionState`, so every saved pane can still be resumed later.
 */
export async function wakeTaskShell(params: { taskId: string }): Promise<string> {
	log.info("→ wakeTaskShell", { taskId: params.taskId.slice(0, 8) });
	const { task, project } = await findTaskAcrossProjects(params.taskId);
	if (!task || !project || !task.worktreePath) {
		throw new Error(`Cannot wake: task ${params.taskId} not found or has no worktree`);
	}
	if (!task.hibernated) throw new Error(`Cannot wake: task ${params.taskId} is not hibernated`);
	// Before the flag clears: a launch that then throws would strand the task awake with no terminal.
	assertTaskWorkspacePresent(project, task.worktreePath, task);
	// The shell's launch forgets every pane id, and with it an agent still running elsewhere.
	await assertNoMovedAgentPane(task);
	await wakeIfHibernated(project, task);
	cancelSetupRestore(params.taskId);
	if (pty.hasSession(params.taskId)) {
		await pty.destroySessionAwaited(params.taskId);
	}
	const resolvedProject = await resolveLaunchProject(project, task, task.worktreePath);
	await launchTaskPty(resolvedProject, task, task.worktreePath, null, null, false, false, { shellNotice: WAKE_SHELL_NOTICE });
	await markTerminalAttached(project, task);
	getPushMessage()?.("taskTerminalResumed", { taskId: params.taskId, projectId: project.id });
	const url = ptyWsUrl(pty.getPtyPort(), params.taskId);
	log.info("← wakeTaskShell", { taskId: params.taskId.slice(0, 8) });
	return url;
}
