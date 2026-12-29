/**
 * `dev3 task watch`: a parent's read-only snapshot of the tasks it watches (its direct
 * children, and later the ones it follows). Everything here is pure — the bun side
 * gathers the observations, this module turns them into conditions, order and text.
 * Unknown is reported as unknown, never as stalled. See
 * `decisions/2026/12/21/task-watch-read-only-snapshot.md`.
 */

import type { CustomColumn, Task, TaskStatus, TaskType } from "./types";
import { STATUS_LABELS, isTaskAgentExited, isTaskDisconnected, taskCompletesManually } from "./types";
import { isDev3Variant } from "./dev3-agent";
import type { WatchMemoryOverlay } from "./task-watch-memory";
import type { WatchDependency } from "./task-watch-obligations";
import { OWN_AGENT_NAME } from "./own-agent-name";

export const TASK_WATCH_SNAPSHOT_VERSION = 1;

/** One actionable condition as an acknowledgeable event: `id` survives restarts, `version` bumps on change. */
export interface WatchEventRef {
	id: string;
	version: string;
}

export interface TaskWatchParent {
	taskId: string;
	projectId: string;
	projectName: string;
	seq: number;
	variantIndex: number | null;
	title: string;
}

export interface TaskWatchSnapshot {
	v: typeof TASK_WATCH_SNAPSHOT_VERSION;
	observedAt: string;
	parent: TaskWatchParent;
	/** Actionable first (condition rank, then oldest), then open quiet items, then closed ones. */
	items: TaskWatchItem[];
	counts: { shown: number; actionable: number; closedHidden: number };
	/** What this run could not observe, said once instead of on every item. */
	limits: string[];
}

export type TaskWatchAgentState =
	| { state: "running" }
	| { state: "exited"; since: string | null }
	| { state: "disconnected" }
	| { state: "launch-failed"; at: string | null; exitCode: number | null }
	| { state: "preparing" | "tearing-down" | "hibernated" | "not-started" | "harness" | "closed" | "unknown" };

export interface TaskWatchTurn {
	state: "busy" | "idle" | "unknown";
	since: string | null;
	/** Busy with no turn running: subagents or background commands are at work, and their end wakes the agent. */
	background?: true;
	/** `hooks` = the main pane's last prompt/stop hook; `harness` = a live run lock of any of the dev3 Agent's chats. */
	source: "hooks" | "harness" | null;
}

export interface TaskWatchWait {
	on: "user" | "parent" | "child" | "colleague";
	kind: "approval" | "prompt" | "question" | "reply" | "review";
	detail: string;
	since: string | null;
}

export interface TaskWatchPr {
	number: number;
	url: string | null;
	state: "open" | "draft" | "merged" | "closed" | "unknown";
	ci: "success" | "failure" | "pending" | null;
	review: "approved" | "changes_requested" | "commented" | null;
	cachedAt: string | null;
}

export type TaskWatchUpdateKind = "overview" | "note" | "artifact" | "report" | "pr" | "commit" | "created";

export interface TaskWatchReport {
	at: string;
	subject: string | null;
	messageId: string | null;
}

export const TASK_WATCH_CONDITION_KINDS = [
	"approval-pending",
	"prompt-open",
	"needs-input",
	"usage-limit",
	"agent-exited",
	"launch-failed",
	"pr-merged-open",
	"ci-failed",
	"changes-requested",
	"review-ready",
	"agent-disconnected",
	"stale-prompt",
	"hibernated",
	"activity-unknown",
] as const;

export type TaskWatchConditionKind = (typeof TASK_WATCH_CONDITION_KINDS)[number];

/** Kinds that never wake anyone and never become events: an observation, not a request. */
const INFO_KINDS: ReadonlySet<TaskWatchConditionKind> = new Set(["agent-disconnected", "stale-prompt", "hibernated", "activity-unknown"]);

export interface TaskWatchCondition {
	id: string;
	version: string;
	kind: TaskWatchConditionKind;
	actionable: boolean;
	reason: string;
	since: string | null;
}

export interface TaskWatchItem {
	taskId: string;
	projectId: string;
	projectName: string;
	seq: number;
	variantIndex: number | null;
	/** `seq:N`, or `seq:<project>/N` off the parent's board — what `--task` accepts. */
	ref: string;
	title: string;
	relation: "child" | "followed";
	closed: boolean;
	/** Merge detection reports without suggesting completion: someone closes it by hand. */
	manualCompletion: boolean;
	/** The task's role (`pr-review`, `coordinator`, …), null for a standard task. */
	taskType: TaskType | null;
	column: { status: TaskStatus; customColumnId: string | null; label: string };
	agent: TaskWatchAgentState;
	/** Whether the agent's turn runs, only where it is actually observed; a live terminal alone is not work. */
	turn: TaskWatchTurn;
	lastActivityAt: string | null;
	lastUpdate: { kind: TaskWatchUpdateKind; at: string } | null;
	lastReport: TaskWatchReport | null;
	waiting: TaskWatchWait[];
	pr: TaskWatchPr | null;
	conditions: TaskWatchCondition[];
	/** The actionable conditions only, as acknowledgeable events. */
	events: WatchEventRef[];
	/** What the parent remembers about this task (task watch memory); absent when it remembers nothing. */
	memory?: WatchMemoryOverlay;
	/** Tasks this one waits for: the parent's memo and its own "start after" condition. Absent when none. */
	dependencies?: WatchDependency[];
}

/** A pending approval dialog that concerns the watched task. */
export interface WatchApprovalObservation {
	kind: "complete" | "cancel" | "reset" | "launch";
	requestId: string;
	createdAt: string;
	/** `target` = asked about this task; `requester` = this task asked to launch another one. */
	role: "target" | "requester";
	targetTitle?: string | null;
}

/** An open prompt from the prompt ledger, without content. */
export interface WatchPromptObservation {
	paneId: string | null;
	sessionId: string;
	toolName: string | null;
	openedAt: number | null;
}

/** Everything observed about one task, gathered by the bun side. */
export interface WatchObservation {
	task: Task;
	projectName: string;
	ref: string;
	relation: "child" | "followed";
	/** Variant index only for a real variant group. */
	variantIndex: number | null;
	customColumns: readonly CustomColumn[];
	/** Last hook / prompt / output dev3 saw, ms; null when nothing since this process started. */
	lastActivityMs: number | null;
	approvals: WatchApprovalObservation[];
	prompts: WatchPromptObservation[];
	lastReport: TaskWatchReport | null;
	/** Last message the parent's group delivered to this task, ISO. */
	lastParentMessageAt: string | null;
	prMerged: boolean;
	prNumber: number | null;
	/** The main pane's last hook-reported turn event, when one arrived in this process. */
	mainTurn: { event: "Stop" | "UserPromptSubmit"; at: number } | null;
	/** dev3 Agent task: what any of its chats does now, `background` with no turn running; null = not read. */
	harnessWork: "turn" | "background" | "none" | null;
	/** A terminal task migrated to dev3: its primary is this dev3 chat, so the terminal is not its agent. */
	primaryChatId: string | null;
}

const CONDITION_RANK: Record<TaskWatchConditionKind, number> = Object.fromEntries(
	TASK_WATCH_CONDITION_KINDS.map((kind, index) => [kind, index]),
) as Record<TaskWatchConditionKind, number>;

const WORKING_STATUSES: readonly TaskStatus[] = ["in-progress", "review-by-ai"];

function iso(ms: number | null | undefined): string | null {
	return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function latest<T extends { at: string }>(entries: Array<T | null>): T | null {
	let best: T | null = null;
	for (const entry of entries) {
		if (!entry || !Number.isFinite(Date.parse(entry.at))) continue;
		if (!best || Date.parse(entry.at) > Date.parse(best.at)) best = entry;
	}
	return best;
}

export function columnOf(task: Task, customColumns: readonly CustomColumn[]): TaskWatchItem["column"] {
	const custom = task.customColumnId ? customColumns.find((c) => c.id === task.customColumnId) : undefined;
	return {
		status: task.status,
		customColumnId: task.customColumnId ?? null,
		label: custom?.name ?? STATUS_LABELS[task.status] ?? task.status,
	};
}

/**
 * Runtime, kept apart from the column: a working column says nothing about whether an agent runs.
 * A task whose primary is a dev3 chat is run by the harness, so an empty or exited terminal is no exit.
 */
export function agentStateOf(task: Task, primaryChatId: string | null = null): TaskWatchAgentState {
	if (task.status === "completed" || task.status === "cancelled") return { state: "closed" };
	if (task.hibernated) return { state: "hibernated" };
	if (task.preparing || task.runtimeState?.runtime === "preparing") return { state: "preparing" };
	if (task.shuttingDown || task.runtimeState?.runtime === "tearing-down") return { state: "tearing-down" };
	if (primaryChatId && task.status !== "todo" && !task.draft) return { state: "harness" };
	if (task.launchFailure) return { state: "launch-failed", at: task.launchFailure.at ?? null, exitCode: task.launchFailure.exitCode ?? null };
	if (task.preparationError || task.setupFailedExitCode != null) {
		return { state: "launch-failed", at: null, exitCode: task.setupFailedExitCode ?? null };
	}
	if (task.draft || task.status === "todo" || !task.worktreePath) return { state: "not-started" };
	if (isDev3Variant(task)) return { state: "harness" };
	if (isTaskAgentExited(task)) return { state: "exited", since: task.agentExitedAt ?? null };
	if (isTaskDisconnected(task)) return { state: "disconnected" };
	if (task.runtimeState?.runtime === "running") return { state: "running" };
	return { state: "unknown" };
}

/**
 * Whether a ledger prompt still belongs to an agent that runs: its pane is a live
 * (not parked) agent pane of the task and, when both are known, the same session.
 * Unverifiable (no pane, no recorded panes) counts as live — never invented staleness.
 */
export function isPromptLive(prompt: WatchPromptObservation, task: Task, agent: TaskWatchAgentState): boolean {
	if (agent.state === "exited" || agent.state === "disconnected" || agent.state === "hibernated" || agent.state === "closed") return false;
	if (!prompt.paneId) return true;
	const panes = task.sessionState?.panes ?? [];
	if (!panes.some((p) => p.paneId)) return true;
	const pane = panes.find((p) => p.paneId === prompt.paneId);
	if (!pane || pane.parked) return false;
	if (pane.sessionId && prompt.sessionId && !prompt.sessionId.startsWith("pane:") && pane.sessionId !== prompt.sessionId) return false;
	return true;
}

function prOf(task: Task, prNumber: number | null, merged: boolean): TaskWatchPr | null {
	if (prNumber == null) return null;
	const cache = task.prStatusCache?.number === prNumber ? task.prStatusCache : null;
	const record = (task.pullRequests ?? []).find((pr) => pr.number === prNumber);
	const closedState = cache?.mergeState?.state === "CLOSED" || record?.state === "CLOSED";
	const state: TaskWatchPr["state"] = merged ? "merged" : closedState ? "closed" : cache ? (cache.isDraft ? "draft" : "open") : "unknown";
	return {
		number: prNumber,
		url: cache?.url ?? record?.url ?? (task.prNumber === prNumber ? task.prUrl ?? null : null),
		state,
		ci: cache?.ciStatus ?? null,
		review: cache?.reviewState ?? null,
		cachedAt: cache?.cachedAt ?? null,
	};
}

function lastUpdateOf(task: Task, report: TaskWatchReport | null, pr: TaskWatchPr | null): TaskWatchItem["lastUpdate"] {
	const overview = [...(task.history ?? [])].reverse().find((h) => h.changed === "overview" || h.changed === "both");
	const note = (task.notes ?? []).reduce<string | null>((max, n) => (!max || n.createdAt > max ? n.createdAt : max), null);
	const artifact = (task.sharedArtifacts ?? []).reduce<number>((max, a) => Math.max(max, a.createdAt ?? 0), 0);
	const prRecord = pr ? (task.pullRequests ?? []).find((r) => r.number === pr.number) : undefined;
	const commit = pr && task.prStatusCache?.number === pr.number ? task.prStatusCache.lastCommitAt ?? null : null;
	return latest<{ kind: TaskWatchUpdateKind; at: string }>([
		overview ? { kind: "overview", at: overview.at } : null,
		note ? { kind: "note", at: note } : null,
		iso(artifact) ? { kind: "artifact", at: iso(artifact)! } : null,
		report ? { kind: "report", at: report.at } : null,
		prRecord ? { kind: "pr", at: prRecord.firstSeenAt } : null,
		commit ? { kind: "commit", at: commit } : null,
	]) ?? (task.createdAt ? { kind: "created", at: task.createdAt } : null);
}

function turnOf(agent: TaskWatchAgentState, mainTurn: WatchObservation["mainTurn"], harnessWork: WatchObservation["harnessWork"]): TaskWatchTurn {
	if (agent.state === "harness") {
		// The card is no proof: it lags a crash, and only the primary chat moves it. The run lock is.
		if (harnessWork === null) return { state: "unknown", since: null, source: null };
		return { state: harnessWork === "none" ? "idle" : "busy", ...(harnessWork === "background" ? { background: true as const } : {}), since: null, source: "harness" };
	}
	if (agent.state !== "running" || !mainTurn) return { state: "unknown", since: null, source: null };
	return { state: mainTurn.event === "UserPromptSubmit" ? "busy" : "idle", since: iso(mainTurn.at), source: "hooks" };
}

/** One plain line: control characters and line breaks never reach a consumer. */
export function plainLine(text: string): string {
	// eslint-disable-next-line no-control-regex
	return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
}

function condition(kind: TaskWatchConditionKind, id: string, version: string, reason: string, since: string | null): TaskWatchCondition {
	return { id, version, kind, actionable: !INFO_KINDS.has(kind), reason: plainLine(reason), since };
}

function after(a: string | null, b: string | null): boolean {
	if (!a) return false;
	if (!b) return true;
	return Date.parse(a) > Date.parse(b);
}

/** Turn one task's observations into its watch item. Pure: it reads no clock. */
export function deriveWatchItem(obs: WatchObservation, processStartedAt: number | null): TaskWatchItem {
	const { task } = obs;
	const closed = task.status === "completed" || task.status === "cancelled";
	const column = columnOf(task, obs.customColumns);
	const agent = agentStateOf(task, obs.primaryChatId);
	const pr = prOf(task, obs.prNumber, obs.prMerged);
	const manualCompletion = taskCompletesManually(task);
	const conditions: TaskWatchCondition[] = [];
	const waiting: TaskWatchWait[] = [];
	const statusSince = task.statusEnteredAt ?? task.movedAt ?? null;

	if (!closed) {
		for (const approval of obs.approvals) {
			const what = approval.role === "requester"
				? `asked to launch ${approval.targetTitle ? `"${approval.targetTitle}"` : "another task"}`
				: `${approval.kind === "launch" ? "start" : approval.kind} approval`;
			conditions.push(condition("approval-pending", `approval:${approval.role === "requester" ? "launch-other" : approval.kind}`, approval.requestId,
				`${what} waiting for the user`, approval.createdAt));
			waiting.push({ on: "user", kind: "approval", detail: what, since: approval.createdAt });
		}

		const livePrompts = obs.prompts.filter((p) => isPromptLive(p, task, agent));
		const stalePrompts = obs.prompts.filter((p) => !isPromptLive(p, task, agent));
		if (livePrompts.length > 0) {
			const oldest = livePrompts.reduce((min, p) => Math.min(min, p.openedAt ?? Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
			const tools = [...new Set(livePrompts.map((p) => p.toolName).filter((t): t is string => !!t))];
			const detail = tools.length ? `prompt open (${tools.slice(0, 3).join(", ")})` : "question open";
			conditions.push(condition("prompt-open", "prompt", iso(oldest) ?? "open", `${detail} in the agent's terminal`, iso(oldest)));
			waiting.push({ on: "user", kind: "prompt", detail, since: iso(oldest) });
		}
		if (stalePrompts.length > 0) {
			conditions.push(condition("stale-prompt", "stale-prompt", "1",
				`${stalePrompts.length} prompt record(s) from a replaced or gone agent pane — ignored`, null));
		}

		const parentWaitsOnReply = after(obs.lastReport?.at ?? null, obs.lastParentMessageAt);
		if (task.status === "user-questions" && !task.hibernated) {
			if (task.usageLimit) {
				const resets = task.usageLimit.resetsAt ? `, resets ${new Date(task.usageLimit.resetsAt).toISOString()}` : "";
				conditions.push(condition("usage-limit", "usage-limit", statusSince ?? "1", `parked on a usage limit${resets}`, statusSince));
			} else if (livePrompts.length === 0) {
				const on = parentWaitsOnReply ? "parent" : "user";
				const reason = parentWaitsOnReply
					? `waiting for input; reported "${obs.lastReport?.subject ?? "(no subject)"}" with no reply from the parent since`
					: "turn ended waiting for input";
				conditions.push(condition("needs-input", "needs-input", statusSince ?? "1", reason, statusSince));
				waiting.push({ on, kind: parentWaitsOnReply ? "reply" : "question", detail: reason, since: statusSince });
			}
		}

		if (agent.state === "exited" && (WORKING_STATUSES.includes(task.status) || task.status === "user-questions")) {
			conditions.push(condition("agent-exited", "agent-exited", agent.since ?? "1",
				`column "${column.label}" but the agent exited; only a shell is left`, agent.since));
		} else if (agent.state === "disconnected") {
			conditions.push(condition("agent-disconnected", "agent-disconnected", "1",
				`column "${column.label}" but no terminal session is attached (app or machine restarted)`, null));
		} else if (agent.state === "launch-failed") {
			const why = task.launchFailure
				? `agent launch failed (exit ${task.launchFailure.exitCode ?? "?"})`
				: task.setupFailedExitCode != null ? `setup script failed (exit ${task.setupFailedExitCode})` : "worktree preparation failed";
			conditions.push(condition("launch-failed", "launch-failed", agent.at ?? `${task.setupFailedExitCode ?? "prep"}`, why, agent.at));
		}

		if (pr?.state === "merged") {
			const reason = manualCompletion
				? `PR #${pr.number} merged; manual completion is on, so the task stays open until someone closes it`
				: `PR #${pr.number} merged but the task is still in "${column.label}"`;
			conditions.push(condition("pr-merged-open", `pr-merged-open:${pr.number}`, "1", reason, task.mergeCompletionPrompt?.promptedAt ?? null));
		} else if (pr && (pr.state === "open" || pr.state === "draft")) {
			// Versioned by the PR head, never by the cache time: a refresh reading the same state must not re-raise it.
			const head = task.prStatusCache?.lastCommitAt ?? "head-unknown";
			if (pr.ci === "failure") conditions.push(condition("ci-failed", `ci-failed:${pr.number}`, head, `CI failing on PR #${pr.number}`, pr.cachedAt));
			if (pr.review === "changes_requested") {
				conditions.push(condition("changes-requested", `changes-requested:${pr.number}`, head, `changes requested on PR #${pr.number}`, pr.cachedAt));
			}
		}

		if (task.status === "review-by-user" && pr?.state !== "merged") {
			conditions.push(condition("review-ready", "review-ready", statusSince ?? "1", "ready for review", statusSince));
			waiting.push({ on: "user", kind: "review", detail: "ready for review", since: statusSince });
		}
		if (task.status === "review-by-colleague") {
			waiting.push({ on: "colleague", kind: "review", detail: "in PR review", since: statusSince });
		}
		if (task.hibernated) conditions.push(condition("hibernated", "hibernated", "1", "hibernated: agent stopped, work kept", null));

		if (obs.lastActivityMs == null && (agent.state === "running" || agent.state === "harness" || agent.state === "unknown")) {
			const window = processStartedAt ? ` (observed since ${new Date(processStartedAt).toISOString()})` : "";
			conditions.push(condition("activity-unknown", "activity-unknown", "1", `no agent activity observed yet${window} — unknown, not stalled`, null));
		}
		if (task.status === "in-progress" && after(obs.lastParentMessageAt, obs.lastReport?.at ?? null)) {
			waiting.push({ on: "child", kind: "reply", detail: "parent wrote last; no report since", since: obs.lastParentMessageAt });
		}
	}

	conditions.sort((a, b) => CONDITION_RANK[a.kind] - CONDITION_RANK[b.kind]);
	return {
		taskId: task.id,
		projectId: task.projectId,
		projectName: obs.projectName,
		seq: task.seq,
		variantIndex: obs.variantIndex,
		ref: obs.ref,
		title: plainLine(obs.task.customTitle || obs.task.title),
		relation: obs.relation,
		closed,
		manualCompletion,
		taskType: task.taskType ?? null,
		column,
		agent,
		turn: turnOf(agent, obs.mainTurn, obs.harnessWork),
		lastActivityAt: iso(obs.lastActivityMs),
		lastUpdate: lastUpdateOf(task, obs.lastReport, pr),
		lastReport: obs.lastReport,
		waiting,
		pr,
		conditions,
		events: conditions.filter((c) => c.actionable).map(({ id, version }) => ({ id, version })),
	};
}

export function isActionable(item: TaskWatchItem): boolean {
	return item.events.length > 0;
}

/**
 * Whether the parent should look now: with memory, only events it has not acknowledged
 * at their current version (unless snoozed), or a next check that came due.
 */
export function needsAttention(item: TaskWatchItem): boolean {
	const memory = item.memory;
	if (!memory) return isActionable(item);
	if (memory.nextCheckDue) return true;
	return !memory.snoozed && memory.unacked.length > 0;
}

function rankOf(item: TaskWatchItem): number {
	const first = item.conditions.find((c) => c.actionable);
	return first ? CONDITION_RANK[first.kind] : Number.POSITIVE_INFINITY;
}

function sinceOf(item: TaskWatchItem): number {
	const first = item.conditions.find((c) => c.actionable);
	const at = first?.since ? Date.parse(first.since) : Number.NaN;
	return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
}

/** Actionable first (worst condition, then oldest), then open quiet items by seq, closed last. */
export function sortWatchItems(items: readonly TaskWatchItem[]): TaskWatchItem[] {
	const band = (item: TaskWatchItem) => (needsAttention(item) ? 0 : item.closed ? 2 : 1);
	return [...items].sort((a, b) =>
		band(a) - band(b)
		|| rankOf(a) - rankOf(b)
		|| sinceOf(a) - sinceOf(b)
		|| a.seq - b.seq
		|| (a.variantIndex ?? 0) - (b.variantIndex ?? 0));
}

// ---- Compact text ----

export function formatAgeShort(fromIso: string | null, nowMs: number): string | null {
	if (!fromIso) return null;
	const at = Date.parse(fromIso);
	if (!Number.isFinite(at)) return null;
	const s = Math.max(0, Math.round((nowMs - at) / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.round(s / 60);
	if (m < 60) return `${m}m`;
	const h = Math.round(m / 60);
	if (h < 48) return `${h}h`;
	return `${Math.round(h / 24)}d`;
}

function clip(text: string, width: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length <= width ? flat : `${flat.slice(0, Math.max(1, width - 1))}…`;
}

const AGENT_LABEL: Record<TaskWatchAgentState["state"], string> = {
	running: "agent running",
	exited: "agent exited",
	disconnected: "no terminal",
	"launch-failed": "launch failed",
	preparing: "preparing",
	"tearing-down": "closing",
	hibernated: "hibernated",
	"not-started": "not started",
	harness: OWN_AGENT_NAME,
	closed: "closed",
	unknown: "agent unknown",
};

function quietSummary(item: TaskWatchItem, nowMs: number): string {
	const parts: string[] = [];
	const active = formatAgeShort(item.lastActivityAt, nowMs);
	if (!item.closed) parts.push(active ? `active ${active} ago` : "activity unknown");
	if (item.lastUpdate) parts.push(`${item.lastUpdate.kind} ${formatAgeShort(item.lastUpdate.at, nowMs) ?? "?"} ago`);
	if (item.pr) parts.push(`PR #${item.pr.number} ${item.pr.state}${item.pr.ci ? `/${item.pr.ci}` : ""}`);
	return parts.join(" · ");
}

/** The parent's own memo, quoted: it is a note, never an instruction. */
function memorySummary(memory: WatchMemoryOverlay, nowMs: number): string {
	const parts: string[] = [];
	if (memory.follow === "explicit") parts.push("followed");
	if (memory.follow === "muted") parts.push("muted");
	if (memory.hold) parts.push(`on hold: ${memory.hold.on}`);
	const timeLeft = (iso: string) => formatAgeShort(new Date(nowMs).toISOString(), Date.parse(iso)) ?? "?";
	if (memory.snoozed) parts.push(memory.snoozeUntil ? `snoozed ${timeLeft(memory.snoozeUntil)} more` : "snoozed until a change");
	if (memory.snoozeBrokenBy?.length) parts.push("snooze broken");
	if (memory.snoozeEndedAt) parts.push("snooze ended");
	if (memory.nextCheckDue) parts.push("check due");
	else if (memory.nextCheck && !memory.closed) parts.push(`check in ${timeLeft(memory.nextCheck)}`);
	if (memory.expectation) parts.push(`expect "${memory.expectation}"`);
	if (memory.nextAction) parts.push(`next "${memory.nextAction}"`);
	return parts.join(" · ");
}

/** One line per item: `!` marks one that needs the parent now. Never carries message bodies. */
export function formatWatchLine(item: TaskWatchItem, nowMs: number): string {
	const mark = needsAttention(item) ? "!" : " ";
	const ref = item.variantIndex !== null ? `<${item.ref}-${item.variantIndex}>` : `<${item.ref}>`;
	const agentLabel = item.turn.state === "unknown" ? AGENT_LABEL[item.agent.state] : item.turn.background ? "in the background" : `agent ${item.turn.state}`;
	const where = `${clip(item.column.label, 16)} · ${agentLabel}`;
	const first = item.conditions.find((c) => c.actionable);
	let what: string;
	if (first) {
		const age = formatAgeShort(first.since, nowMs);
		what = `${first.reason}${age ? ` (${age})` : ""}`;
		if (item.lastReport) what += ` · report ${formatAgeShort(item.lastReport.at, nowMs) ?? "?"} ago`;
	} else {
		what = quietSummary(item, nowMs);
		const info = item.conditions.find((c) => c.kind === "stale-prompt" || c.kind === "agent-disconnected" || c.kind === "hibernated");
		if (info) what += ` · ${info.reason}`;
	}
	const memo = [...(item.dependencies ?? []).map(({ ref: on, state }) => `depends on <${on}> (${state})`), item.memory ? memorySummary(item.memory, nowMs) : ""].filter(Boolean).join(" · ");
	return `${mark} ${ref.padEnd(14)} ${clip(item.title, 32).padEnd(32)}  ${where.padEnd(34)}  ${clip(what, 140)}${memo ? ` · ${clip(memo, 120)}` : ""}`;
}

/** The compact list: a header line, at most `limit` items (actionable ones are never cut), and a tail line. */
export function formatWatchSnapshot(snapshot: TaskWatchSnapshot, opts: { limit: number }): string {
	const now = Date.parse(snapshot.observedAt);
	const { parent, counts } = snapshot;
	const parentRef = parent.variantIndex !== null ? `<seq:${parent.seq}-${parent.variantIndex}>` : `<seq:${parent.seq}>`;
	const lines: string[] = [];
	const hidden = counts.closedHidden ? ` · ${counts.closedHidden} closed hidden (--all)` : "";
	lines.push(`Watching ${counts.shown} task${counts.shown === 1 ? "" : "s"} of ${parentRef} · ${counts.actionable} need${counts.actionable === 1 ? "s" : ""} attention${hidden}`);
	if (snapshot.items.length === 0) lines.push("  (no direct children)");
	const actionable = snapshot.items.filter(needsAttention);
	const rest = snapshot.items.filter((item) => !needsAttention(item));
	const room = Math.max(0, opts.limit - actionable.length);
	for (const item of [...actionable, ...rest.slice(0, opts.limit <= 0 ? rest.length : room)]) lines.push(formatWatchLine(item, now));
	const cut = opts.limit <= 0 ? 0 : rest.length - Math.min(rest.length, room);
	if (cut > 0) lines.push(`  … ${cut} more without anything to act on (--limit 0 or --json for all)`);
	for (const limit of snapshot.limits) lines.push(`  note: ${limit}`);
	return lines.join("\n");
}
