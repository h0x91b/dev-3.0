import { primaryChat } from "./harness-sender";
import type { Project, Task } from "../shared/types";
import type { ApprovalReason } from "../shared/approval-reason";
import type { MainAgentOutcome } from "../shared/main-agent";
import { LEGACY_AGENT_HANDLE_PREFIX, decodeAgentHandle } from "../shared/agent-handle";
import { mainPaneEntry } from "../shared/main-pane-entry";
import { askSessionApproval, perTaskJoiner, sameRunAfterApproval } from "./cli-session-approval";
import { extraAgentLabel } from "./extra-agent-exit";
import { mainAgentRefusal, setMainAgentPane } from "./main-agent";
import { AGENT_IDENTITY_UNSUPPORTED_DETAIL, resolveScheduledMessageAuthorPane } from "./scheduled-message-author";

export interface AgentPromoteOptions {
	project: Project;
	task: Task;
	/** The task whose agent asked; null for a person at a terminal, who acts directly. */
	requester: Task | null;
	/** The pane the CLI runs in, when its shell was told one. */
	selfPaneId: string | null;
	/** `--agent <handle>`: another agent of the task. */
	agentHandle: string | null;
	reason?: ApprovalReason;
}

const refused = (message: string): MainAgentOutcome => ({ outcome: "refused", message });

/** The live pane an agent handle (`dev3 pane list`) names in this task, or why it names none. */
export async function paneOfAgentHandle(task: Task, handle: string): Promise<{ paneId: string } | { error: string }> {
	if (process.platform === "win32") return { error: `--agent: ${AGENT_IDENTITY_UNSUPPORTED_DETAIL}.` };
	if (handle.trim().startsWith(LEGACY_AGENT_HANDLE_PREFIX)) return { error: "that agent handle was written by an older dev3." };
	const author = decodeAgentHandle(handle);
	if (!author) return { error: "not an agent handle (copy one from `dev3 pane list`)." };
	const resolved = await resolveScheduledMessageAuthorPane(task, author);
	return resolved.ok ? { paneId: resolved.paneId } : { error: `${resolved.detail}.` };
}

async function targetPane(opts: AgentPromoteOptions): Promise<{ paneId: string } | MainAgentOutcome> {
	if (!opts.agentHandle) {
		if (!opts.selfPaneId) return refused("This shell has no pane id, so it is not an agent pane. Pass --agent <handle> from `dev3 pane list`.");
		if (opts.requester?.id !== opts.task.id) return refused("Without --agent, dev3 agent promote makes only your own pane the main agent of your own task; pass --agent <handle>.");
		return { paneId: opts.selfPaneId };
	}
	const pane = await paneOfAgentHandle(opts.task, opts.agentHandle);
	return "error" in pane ? refused(`--agent: ${pane.error}`) : pane;
}

async function performPromote(opts: AgentPromoteOptions): Promise<MainAgentOutcome> {
	const { project, task, requester } = opts;
	const pane = await targetPane(opts);
	if ("outcome" in pane) return pane;
	const { paneId } = pane;
	const refusal = await mainAgentRefusal(task, paneId);
	if (refusal) return refused(refusal);
	const entry = (task.sessionState?.panes ?? []).find((candidate) => candidate.paneId === paneId)!;
	// Already main: nothing to ask about.
	if (!primaryChat(task) && mainPaneEntry(task.sessionState?.panes ?? [])?.paneId === paneId) return setMainAgentPane(project, task, paneId);

	let current = task;
	if (requester) {
		const answer = await askSessionApproval({
			project, task, requester, reason: opts.reason,
			subject: { sessionAction: { kind: "make-main", paneId, agentLabel: await extraAgentLabel(entry) } },
			alreadyPending: "Another approval is pending for this task — answer it first.",
		});
		if (!answer.approved) return { outcome: "declined", taskId: task.id, seq: task.seq, ...(answer.stale ? { stale: true } : {}) };
		current = await sameRunAfterApproval(project, task, "The target task's run changed while waiting — nothing was done.");
	}
	return setMainAgentPane(project, current, paneId);
}

/** Retries join the whole operation, approval included, so one answer acts once. */
const joinOrRun = perTaskJoiner("Another main-agent request for this task is pending — wait for its answer first.");

/** `dev3 agent promote`: make an agent pane the task's main agent, asking the user first when an agent asks. */
export function promoteCliAgent(opts: AgentPromoteOptions): Promise<MainAgentOutcome> {
	const target = opts.agentHandle ?? opts.selfPaneId ?? "";
	return joinOrRun(opts.task.id, `promote:${target}:${opts.requester?.id ?? ""}`, () => performPromote(opts));
}
