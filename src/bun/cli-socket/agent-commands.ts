import { terminalIsSecondary } from "../harness-sender";
import { getPrimaryStopTarget } from "../../shared/types";
import { AGENT_STATUS_HOOK_EVENTS, SELF_PARKING_HARNESSES, getAgentHookTargetStatus, hookEventStartsTurn, hookMoveKeepsCustomColumn, type AgentStatusHookEvent } from "../../shared/agent-hooks";
import {
	CLAUDE_STOP_FAILURE_ERRORS,
	claudeStopFailureKind,
	codexTurnFailureKind,
	describeClaudeStopFailure,
	describeCodexTurnError,
	type ClaudeStopFailureError,
} from "../../shared/agent-stop-failure";
import type { Task } from "../../shared/types";
import { getPushMessage, pushCliAttention } from "../rpc-handlers";
import { recordTerminalPromptSubmission } from "../agent-terminal-prompt-log";
import type { PromptSubmitHarness } from "../../shared/agent-terminal-prompt";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { permissionRegistry } from "../permission-requests/registry";
import { capturePaneSession, taskCodexHomes } from "./pane-sessions";
import { isInteractiveCodexConversation } from "../codex-resume-home";
import { noteAgentTurnEnded } from "../turn-end-feed";
import { forgetTerminalBoardBaselines } from "../coordinator-board-baselines";
import { agentSessionRecord, isLatestAgentLaunch, noteAgentExited, noteAgentSessionActive, noteAgentSessionStarted } from "../agent-session-receipts";
import { forgetApprovalResumeStatus, getApprovalResumeStatus, rememberResumeStatus } from "../approval-resume-status";
import { forgetAgyPane, addAgyPending, agyPendingSessionsOf, forgetReplacedAgyConversations, removeAgyPending } from "../agy-session-state";
import { forgetClaudeSessionDump } from "../rate-limit-monitor";
import { recordLaunchFailure } from "../agent-launch-failure";
import { log, type Handler, withSenderVariant } from "./shared";
import { requirePaneTask, resolveRequesterTask, resolveTaskFromParams, resumeAccountParam, senderRequester } from "./task-resolution";
import { claudeSessionWatches, type ClaudeIdleEvent } from "../claude-session-watch";
import { rememberTaskSession } from "../task-sessions";
import { claimFileForTask } from "../file-leases";
import { paneTurnOpen, recordAgentTurnEvent } from "../extra-agent-exit";
import { forgetPaneTurn } from "../extra-agent-exit-state";
import { mainAgentBusyBeside } from "./main-agent-busy";
import { codexTurnWatches, type CodexTurnFailure } from "../codex-turn-watch";
import { approvalReasonFromParams } from "../../shared/approval-reason";
import { normalizeWindowName } from "../../shared/window-name";
import { scheduleBackgroundExpiry } from "./background-agent-expiry";
import { applyClaudeHookStatus } from "./claude-hook-status";
import { applyCodexSubagentEvent, withCodexSubagents } from "./codex-subagent-status";
import { heldForOtherPane } from "./held-for-other-pane";
import { agentApprovals } from "../agent-approval-state";
import { noteClaudeHook } from "../claude-lifecycle-shadow";
import { recordTaskActivity } from "../task-activity";
import { onItsWay } from "../card-delivery";
import { moveTerminalCard } from "../terminal-card-move";
import { parkFailedTurn, raiseTurnAttention } from "../turn-attention";
import { claudeUsageLimit, codexUsageLimit } from "../usage-limit";
import { assertTaskHasTerminal, NO_RESUME_REFUSAL } from "../dev3-task-terminal";

/** `--from <handle>` on a spawn: the pane it names, with the agent as the approval dialog shows it. */
async function handoffSourceOf(task: Task, handle: string): Promise<{ paneId: string; agent: string }> {
	const { paneOfAgentHandle } = await import("../cli-agent-promote");
	const pane = await paneOfAgentHandle(task, handle);
	if ("error" in pane) throw new Error(`--from: ${pane.error}`);
	const entry = task.sessionState?.panes.find((candidate) => candidate.paneId === pane.paneId);
	if (!entry) throw new Error(`--from: pane ${pane.paneId} is not an agent pane dev3 launched for this task.`);
	const { extraAgentLabel } = await import("../extra-agent-exit");
	return { paneId: pane.paneId, agent: await extraAgentLabel(entry) };
}

async function claudeReturnedToInput(event: ClaudeIdleEvent): Promise<void> {
	noteAgentTurnEnded();
	await agentPromptLedger.run(event.taskId, async () => {
		const { task: stored } = await resolveTaskFromParams({ projectId: event.projectId, taskId: event.taskId });
		const task = onItsWay(stored);
		if (terminalIsSecondary(task) || !claudeSessionWatches.isCurrentIdle(event)) return;
		if (task.status !== "in-progress" && task.status !== "review-by-ai") return;
		if (task.hibernated || task.worktreePath !== event.cwd) return;
		const panes = task.sessionState?.panes ?? [];
		if (!claudeSessionWatches.allIdle(task.id, panes)) return;
		noteClaudeHook({ taskId: task.id, sessionId: event.sessionId, event: "Interrupt" });
		// Stop runs while Claude is still busy and already chose the review lane.
		// An idle edge left in a working lane instead needs the user's next input.
		// The user just pressed Escape, so there is nothing new to call them about.
		await moveTerminalCard(stored, { newStatus: "user-questions", ifStatus: task.status, skipQuestionsBadge: true });
	});
}

async function codexTurnFailed(failure: CodexTurnFailure): Promise<void> {
	await agentPromptLedger.run(failure.taskId, async () => {
		const { project, task: stored } = await resolveTaskFromParams({ projectId: failure.projectId, taskId: failure.taskId });
		const task = onItsWay(stored);
		if (task.status !== "in-progress" && task.status !== "review-by-ai") return;
		if (terminalIsSecondary(task) || task.hibernated) return;
		// A subagent's or `codex exec`'s failed turn says nothing about the user's own conversation.
		if (!(await isInteractiveCodexConversation(failure.sessionId, await taskCodexHomes(project, task)))) return;
		log.info("Codex turn ended on an error", { taskId: task.id.slice(0, 8), sessionId: failure.sessionId });
		const reason = describeCodexTurnError(failure.message);
		const limit = codexUsageLimit(failure.message);
		const turnFailure = { reason, at: new Date().toISOString(), kind: codexTurnFailureKind(failure.message, Boolean(limit)) };
		const updated = await parkFailedTurn(project, stored, reason, limit, turnFailure);
		if (updated.status === "user-questions") rememberResumeStatus(`${task.id}:${failure.sessionId}`, task.status);
	});
}

/**
 * Esc in Codex: the turn is over without a Stop, and nothing is claimed as done. The card goes where Claude's does
 * (`claudeReturnedToInput`): Has Questions, with no badge, since the user is at the terminal.
 */
async function codexTurnInterrupted({ projectId, taskId, sessionId }: { projectId: string; taskId: string; sessionId: string }): Promise<Task> {
	const { project, task: stored } = await resolveTaskFromParams({ projectId, taskId });
	const task = onItsWay(stored);
	// A turn that began meanwhile is followed again: the user interrupted to say something else.
	if (codexTurnWatches.isWatching(task.id, sessionId)) return task;
	const panes = task.sessionState?.panes ?? [];
	const own = panes.find((pane) => pane.sessionId === sessionId)?.paneId;
	// Left open, it would count as a working agent beside every other pane.
	if (own) forgetPaneTurn(task.id, own);
	if (terminalIsSecondary(task) || task.hibernated || (task.status !== "in-progress" && task.status !== "review-by-ai")) return task;
	const othersWork = panes.some(({ paneId, sessionId: other }) => paneId && paneId !== own && paneTurnOpen(task.id, paneId) && !claudeSessionWatches.isIdle(task.id, paneId, other ?? null));
	if (othersWork) return task;
	// A `codex exec` the agent ran itself says nothing about the user's own conversation.
	if (!own && !(await isInteractiveCodexConversation(sessionId, await taskCodexHomes(project, task)))) return task;
	return moveTerminalCard(stored, { newStatus: "user-questions", ifStatus: task.status, skipQuestionsBadge: true });
}

/** An agy conversation id is spliced into the resume command line, so only a plain token is taken. */
const AGY_CONVERSATION_ID = /^[A-Za-z0-9._-]+$/;

const permissionAwaits = (taskId: string, sessionId: string) => (agentId: string) => permissionRegistry.awaitsAnswer(taskId, sessionId, agentId);

/** What a Codex hook says about the requests that wait for a click. Its `Interrupt` and `Stop` are the main agent's alone. */
function settlePermissionRequests(taskId: string, sessionId: string, agentId: string | null, event: AgentStatusHookEvent, { toolName, inputDigest }: Record<string, unknown>): void {
	if (event === "PostToolUse") {
		if (typeof toolName === "string" && typeof inputDigest === "string") permissionRegistry.callFinished({ taskId, sessionId, agentId, toolName, inputDigest });
	} else if (event === "SessionEnd") permissionRegistry.agentStopped(taskId, sessionId, undefined);
	else if (event === "Stop" || event === "SubagentStop" || event === "Interrupt" || event === "UserPromptSubmit") permissionRegistry.agentStopped(taskId, sessionId, agentId);
}

export const agentHandlers: Record<string, Handler> = {
	"task.claudeTurnEnded": (params) => agentPromptLedger.run(String(params.taskId), async () => {
		const { task } = await resolveTaskFromParams(params);
		if (typeof params.sessionId === "string") {
			const sessionId = params.sessionId;
			permissionRegistry.agentStopped(task.id, sessionId, params.sessionEnded === true ? undefined : null);
			if (params.sessionEnded === true || params.paneId || params.paneless === true) noteClaudeHook({ taskId: task.id, sessionId, event: params.sessionEnded === true ? "SessionEnd" : "Stop" });
			await agentApprovals.run(task.id, async () => {
				const { task: stored } = await resolveTaskFromParams(params);
				const current = onItsWay(stored);
				let target: Task["status"] | null = null;
				const stopTarget = params.stopTarget;
				if (params.sessionEnded === true) {
					const resumed = agentApprovals.endSession(task.id, sessionId);
					// A nested SDK session can finish while the pane's own agent is still working.
					if (!params.paneId && current.status === "user-questions") target = resumed;
				} else if ((params.paneId || params.paneless === true) && (
					stopTarget === "review-by-user" || stopTarget === "review-by-ai" || stopTarget === "user-questions" || stopTarget === "in-progress"
				)) {
					target = mainAgentBusyBeside(current, typeof params.paneId === "string" ? params.paneId : null)
						? agentApprovals.stopBesideBusyMain(task.id, current.status, sessionId)
						: agentApprovals.stopParent(task.id, current.status, sessionId, stopTarget);
				}
				if (terminalIsSecondary(current)) target = null;
				const wanted = target;
				const held = (card: Task) => wanted !== null && heldForOtherPane(card, wanted, [sessionId], params.sessionEnded === true ? "SessionEnd" : "Stop");
				if (held(current)) target = null;
				const keepCustomColumn = target !== null && hookMoveKeepsCustomColumn(false, target);
				if (target && (target !== current.status || (current.customColumnId != null && !keepCustomColumn))) {
					await moveTerminalCard(stored, { newStatus: target, keepCustomColumn, ifStatus: current.status }, held);
				}
			}).finally(() => scheduleBackgroundExpiry(task.id, task.projectId));
		}
		if (typeof params.paneId === "string" && params.paneId && params.sessionEnded !== true) {
			await recordAgentTurnEvent(task, params.paneId, "Stop", typeof params.sessionId === "string" ? params.sessionId : null);
		}
		if (typeof params.paneId === "string" && typeof params.sessionId === "string") {
			claudeSessionWatches.endTurn(task.id, params.paneId, params.sessionId);
			agentPromptLedger.claudeSessionReturned(task.id, params.sessionId, permissionAwaits(task.id, params.sessionId));
			noteAgentSessionActive(task.id, params.sessionId, params.paneId);
		}
		return { ok: true };
	}),
	// Claude's SessionStart from a launched pane: the evidence the launch handoff
	// waits for. Moves no status — an opened session is not work.
	"agent.sessionStarted": async (params) => {
		const { task } = await resolveTaskFromParams(params);
		const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
		if (!sessionId) throw new Error("sessionId is required");
		const paneId = typeof params.paneId === "string" && params.paneId.trim() ? params.paneId.trim() : null;
		noteAgentSessionStarted(task.id, sessionId, paneId);
		// Startup, /clear and compaction all leave a context without the last board: the next one goes whole.
		forgetTerminalBoardBaselines(task.id);
		return { ok: true };
	},
	// The launch wrapper saw its agent exit. An agent that died — before Claude's
	// SessionStart, or with a non-zero code under any harness — fires no hook that
	// moves the card, so it would otherwise read "Agent is Working" forever.
	// `sessionId` is the launch id the wrapper was minted with.
	"agent.exited": (params) => agentPromptLedger.run(String(params.taskId), async () => {
		const { project, task: stored } = await resolveTaskFromParams(params);
		const task = onItsWay(stored);
		const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
		if (!sessionId) throw new Error("sessionId is required");
		const exitCode = typeof params.exitCode === "number" ? params.exitCode : null;
		forgetClaudeSessionDump(task.id);
		// Judged before the exit is recorded: only the launch the task answers to may clear its pane's
		// agy state, so the late exit of a replaced or earlier agent cannot wipe the current one's.
		const answersForTask = isLatestAgentLaunch(task.id, sessionId);
		const exitedPane = typeof params.paneId === "string" && params.paneId.trim() ? params.paneId.trim() : null;
		if (answersForTask && exitedPane) {
			const conversationId = task.sessionState?.panes.find((pane) => pane.paneId === exitedPane)?.sessionId ?? null;
			forgetAgyPane(task.id, { paneId: exitedPane, conversationId });
		}
		// The agent is gone, and so is any menu it showed: nothing is left to answer.
		const promptPane = exitedPane ?? agentSessionRecord(task.id, sessionId)?.paneId ?? null;
		if (promptPane) {
			agentPromptLedger.closePane(task.id, promptPane);
			agentPromptLedger.forgetPaneQuestions(task.id, promptPane);
			// A turn it left open would hold every other pane's Stop beside a main agent that is gone.
			forgetPaneTurn(task.id, promptPane);
		}
		// Its approval waits died with it; left behind, they would pin the next session in Has Questions.
		// A resume reports a launch id of its own, so the pane's own conversation id is ended too.
		const paneConversation = answersForTask && promptPane
			? task.sessionState?.panes.find((pane) => pane.paneId === promptPane)?.sessionId ?? null
			: null;
		const settled = await agentApprovals.run(task.id, async () => {
			const lane = agentApprovals.stoppedLane(task.id);
			const ended = [agentApprovals.endSession(task.id, sessionId)];
			if (paneConversation && paneConversation !== sessionId) ended.push(agentApprovals.endSession(task.id, paneConversation));
			if (paneConversation) codexTurnWatches.endSubagents(task.id, paneConversation);
			noteClaudeHook({ taskId: task.id, sessionId: paneConversation ?? sessionId, event: "Exit" });
			return lane && ended.includes(lane) ? lane : null;
		}).finally(() => scheduleBackgroundExpiry(task.id, task.projectId));
		const verdict = noteAgentExited(task.id, sessionId, exitCode);
		if (terminalIsSecondary(task)) {
			const { invalidateMainAgentChoices } = await import("../main-agent");
			invalidateMainAgentChoices(task.id);
			return { moved: false };
		}
		// Its turn was over, and only the background agents that died with it still held the card.
		if (!verdict && settled && task.status === "in-progress") {
			await moveTerminalCard(stored, { newStatus: settled, keepCustomColumn: hookMoveKeepsCustomColumn(false, settled), ifStatus: "in-progress" });
			return { moved: true };
		}
		if (!verdict) return { moved: false };
		(await import("../agent-exit-probe")).probeAgentExitsSoon();
		log.info("Launched agent exited", { taskId: task.id.slice(0, 8), verdict, exitCode });
		// Before the card moves: the pane still shows what the agent printed.
		const stillCurrent = await recordLaunchFailure(project, task, { exitCode, sessionId, neverStarted: verdict === "early" }, (payload) => getPushMessage()?.("taskUpdated", payload));
		// A launch that started during the capture replaced this agent: its exit says nothing about the new one.
		if (!stillCurrent) return { moved: false };
		if (task.status !== "in-progress" || task.hibernated) return { moved: false };
		const code = exitCode === null ? "" : ` (exit code ${exitCode})`;
		pushCliAttention({
			taskId: task.id,
			projectId: task.projectId,
			reason: verdict === "early"
				? `The agent exited before it started${code}. Its terminal shows why.`
				: `The agent exited${code}. Its terminal shows why.`,
		});
		await moveTerminalCard(stored, { newStatus: "user-questions", ifStatus: "in-progress", skipQuestionsBadge: true });
		return { moved: true };
	}),
	"agent.list": async () => (await import("../cli-agent-spawn")).listCliAgents(),
	"agent.awsProfiles.list": async (params) => {
		if (params.agentId !== undefined && typeof params.agentId !== "string") throw new Error("agentId must be a string.");
		return (await import("../agent-aws-profiles")).listAgentAwsProfiles(params.agentId as string | undefined);
	},
	"agent.awsProfiles.set": async (params) => {
		if (typeof params.agentId !== "string" || !params.agentId) throw new Error("agentId is required.");
		const result = await (await import("../agent-aws-profiles")).setAgentAwsProfiles(params.agentId, params.profiles, params.defaultProfile);
		getPushMessage()?.("agentsUpdated", await (await import("../agents")).getRendererAgents());
		// Any agent can call this, and it moves every later launch to another AWS account: say so on screen.
		(await import("../rpc-handlers/shared")).pushCliToast({
			taskId: null,
			projectId: null,
			level: "info",
			message: "The dev3 CLI changed an agent's AWS profiles, which decide the AWS account its launches use. Check them in Settings → Agents.",
			messageKey: "kanban.awsProfilesChangedFromCli",
		});
		return result;
	},
	"agent.spawn": async (params) => {
		if ("accountId" in params) throw new Error("Account selection is not supported by agent.spawn — the default account is used unless the user changes it in the approval dialog.");
		const window = params.window === undefined ? undefined : typeof params.window === "string" ? normalizeWindowName(params.window) : "";
		if (window === "") throw new Error("window must be a non-empty string.");
		const { project, task } = await requirePaneTask(params);
		const requester = await resolveRequesterTask(params, "launch request");
		for (const key of ["agentId", "configId", "prompt"]) {
			if (params[key] !== undefined && params[key] !== null && typeof params[key] !== "string") throw new Error(`${key} must be a string.`);
		}
		if (typeof params.prompt === "string" && !params.prompt.trim()) throw new Error("prompt must not be empty.");
		if (params.configId && !params.agentId) throw new Error("configId requires agentId.");
		if (params.handoffFrom !== undefined && (typeof params.handoffFrom !== "string" || !params.handoffFrom.trim())) throw new Error("handoffFrom must be an agent handle.");
		const handoffFrom = typeof params.handoffFrom === "string" ? await handoffSourceOf(task, params.handoffFrom.trim()) : undefined;
		const { spawnCliAgent } = await import("../cli-agent-spawn");
		return spawnCliAgent({
			project, task, requester,
			choice: { agentId: (params.agentId as string | null) ?? null, configId: (params.configId as string | null) ?? null },
			prompt: typeof params.prompt === "string" ? params.prompt : undefined, handoff: params.handoff === true,
			...(window ? { window } : {}),
			...(handoffFrom ? { handoffFrom } : {}),
			...(params.asMain === true ? { asMain: true } : {}),
			...(params.closeSource === true ? { closeSource: true } : {}),
			...approvalReasonFromParams(params),
		});
	},
	// An extra agent ends its own session, or another extra agent is closed by handle.
	// Only schedules: the pane closes once its turn is over (extra-agent-exit.ts).
	"agent.exit": async (params) => {
		const requestedAt = Date.now();
		for (const key of ["selfPaneId", "agentHandle"]) {
			if (params[key] !== undefined && params[key] !== null && typeof params[key] !== "string") throw new Error(`${key} must be a string.`);
		}
		const { project, task } = await requirePaneTask(params);
		const requester = await resolveRequesterTask(params, "exit request");
		const { exitCliAgent } = await import("../cli-agent-exit");
		return exitCliAgent({
			project, task, requester, requestedAt,
			selfPaneId: typeof params.selfPaneId === "string" && params.selfPaneId.trim() ? params.selfPaneId.trim() : null,
			agentHandle: typeof params.agentHandle === "string" && params.agentHandle.trim() ? params.agentHandle.trim() : null,
			now: params.now === true,
			...approvalReasonFromParams(params),
		});
	},
	// Another agent pane takes over as the task's main agent.
	"agent.promote": async (params) => {
		for (const key of ["selfPaneId", "agentHandle"]) {
			if (params[key] !== undefined && params[key] !== null && typeof params[key] !== "string") throw new Error(`${key} must be a string.`);
		}
		const { project, task } = await requirePaneTask(params);
		const requester = await resolveRequesterTask(params, "main-agent request");
		const { promoteCliAgent } = await import("../cli-agent-promote");
		return promoteCliAgent({
			project, task, requester,
			selfPaneId: typeof params.selfPaneId === "string" && params.selfPaneId.trim() ? params.selfPaneId.trim() : null,
			agentHandle: typeof params.agentHandle === "string" && params.agentHandle.trim() ? params.agentHandle.trim() : null,
			...approvalReasonFromParams(params),
		});
	},
	...withSenderVariant("agent.resume", async (params) => {
		for (const key of ["agentId", "configId", "prompt"]) {
			if (key in params) throw new Error(`agent.resume takes no ${key} — it restores the saved harness and config.`);
		}
		const accountId = resumeAccountParam(params);
		const { project, task } = await requirePaneTask(params);
		assertTaskHasTerminal(task, NO_RESUME_REFUSAL);
		const requester = senderRequester(params) ?? await resolveRequesterTask(params, "resume request");
		const { resumeCliAgent } = await import("../cli-agent-resume");
		return resumeCliAgent({ project, task, requester, allowAgentLatest: params.allowAgentLatest === true, ...(accountId !== undefined ? { accountId } : {}), ...approvalReasonFromParams(params) });
	}),

	"task.agentHook": (params) => agentPromptLedger.run(String(params.taskId), async () => {
		const { project, task: stored } = await resolveTaskFromParams(params);
		const task = onItsWay(stored);
		const event = params.event as AgentStatusHookEvent;
		if (!AGENT_STATUS_HOOK_EVENTS.includes(event)) {
			throw new Error(`Unsupported status hook event: ${String(params.event)}`);
		}
		// The CLI that reports is the managed copy under ~/.dev3.0/bin, which a
		// worktree build does not replace; one from before Copilot names no harness.
		const harness: PromptSubmitHarness = params.harness === "omp" || params.harness === "pi" || params.harness === "copilot" || params.harness === "agy" || params.harness === "cursor"
			? params.harness
			: "codex";
		let sessionId = typeof params.sessionId === "string" ? params.sessionId : null;
		if (harness === "agy" && sessionId && !AGY_CONVERSATION_ID.test(sessionId)) sessionId = null;
		// A wait that goes on: refresh its liveness, move nothing. One the app no longer holds (expired
		// meanwhile) is a wait coming back, and takes the ordinary PermissionRequest path below.
		if (params.heartbeat === true) {
			if (harness !== "agy") return task;
			const heartbeatPane = typeof params.paneId === "string" ? params.paneId : null;
			const heartbeatKey = sessionId ?? heartbeatPane ?? "unknown";
			if (agyPendingSessionsOf(task.id).has(heartbeatKey)) {
				addAgyPending(task.id, heartbeatKey, Date.now(), heartbeatPane);
				return task;
			}
		}
		// A conversation starting in a pane ends whatever an earlier agent in that pane was waiting on.
		if (harness === "agy" && event === "SessionStart" && sessionId && typeof params.paneId === "string" && params.paneId) {
			forgetReplacedAgyConversations(task.id, params.paneId, sessionId);
		}
		// A report that only names the session: record it on the pane, move nothing.
		if (params.captureOnly === true) {
			if (!sessionId) return task;
			const paneId = typeof params.paneId === "string" ? params.paneId : null;
			await capturePaneSession(project, task.id, paneId, sessionId, harness);
			rememberTaskSession(project, task, sessionId);
			return task;
		}
		recordTaskActivity(task.id);
		// The prompt gate first: agy's PostToolUse branch below may return before the card logic.
		const hookPane = typeof params.paneId === "string" && params.paneId ? params.paneId : null;
		// With no session id, one pane's events must not close another pane's prompt.
		const gateSessionId = sessionId ?? (hookPane ? `pane:${hookPane}` : "unknown");
		const agentId = typeof params.agentId === "string" && params.agentId ? params.agentId : null;
		if (harness === "codex" && sessionId) settlePermissionRequests(task.id, sessionId, agentId, event, params);
		if (harness === "codex" && sessionId && agentId) {
			return applyCodexSubagentEvent({
				stored, event, sessionId, agentId, paneId: hookPane,
				toolName: typeof params.toolName === "string" ? params.toolName : undefined,
				toolUseId: typeof params.toolUseId === "string" ? params.toolUseId : undefined,
				transcriptPath: typeof params.transcriptPath === "string" ? params.transcriptPath : null,
				parentTranscriptPath: typeof params.parentTranscriptPath === "string" ? params.parentTranscriptPath : null,
				stopTarget: getPrimaryStopTarget(project.autoReviewEnabled, task.taskType),
			});
		}
		agentPromptLedger.applyStatusHookGate({
			taskId: task.id,
			sessionId: gateSessionId,
			event,
			harness,
			paneId: hookPane,
			toolName: typeof params.toolName === "string" ? params.toolName : undefined,
			toolUseId: typeof params.toolUseId === "string" ? params.toolUseId : undefined,
			promptEnd: params.promptEnd === true,
			heartbeat: params.heartbeat === true,
		}, permissionAwaits(task.id, gateSessionId));
		const resumeKey = sessionId ? `${task.id}:${sessionId}` : null;
		const agyWaitKey = sessionId ?? (typeof params.paneId === "string" ? params.paneId : "unknown");
		if (harness === "agy" && event === "PermissionRequest" && resumeKey && task.status === "user-questions"
			&& !getApprovalResumeStatus(resumeKey)) {
			// A second pane's wait joins one already parked: its end hands the card back the same way.
			for (const other of agyPendingSessionsOf(task.id)) {
				const inherited = getApprovalResumeStatus(`${task.id}:${other}`);
				if (inherited) { rememberResumeStatus(resumeKey, inherited); break; }
			}
		}
		let rememberedResumeStatus = getApprovalResumeStatus(resumeKey);
		let agyHold = false;
		if (harness === "agy") {
			if (event === "PermissionRequest") addAgyPending(task.id, agyWaitKey, Date.now(), typeof params.paneId === "string" ? params.paneId : null);
			if (event === "Stop" || event === "SessionEnd" || event === "Interrupt" || event === "SessionStart") {
				removeAgyPending(task.id, agyWaitKey);
				if (resumeKey) forgetApprovalResumeStatus(resumeKey);
			}
			// A started session has no tool waiting: a resumed, idle agy leaves a parked card where it is.
			if (event === "SessionStart") rememberedResumeStatus = undefined;
			// This session's own turn moves on, but another pane's wait still parks the card.
			if (event === "UserPromptSubmit" && removeAgyPending(task.id, agyWaitKey) > 0 && task.status === "user-questions") {
				agyHold = true;
				if (resumeKey) forgetApprovalResumeStatus(resumeKey);
			}
			// The statusLine says a tool wait ended, and can say it late (after Esc or a reject, or once the
			// agent finished): the wait is dropped first, then only a card parked by that very wait goes
			// back, and only when no other pane of the task still waits.
			if (event === "PostToolUse") {
				const stillWaiting = removeAgyPending(task.id, agyWaitKey);
				if (task.status !== "user-questions" || !rememberedResumeStatus) return task;
				if (stillWaiting > 0) {
					if (resumeKey) forgetApprovalResumeStatus(resumeKey);
					return task;
				}
			}
		}

		const questionState = agentPromptLedger.applyStatusHook({
			taskId: task.id,
			sessionId: sessionId ?? "unknown",
			event,
			status: task.status === "user-questions" ? rememberedResumeStatus ?? task.status : task.status,
			harness,
			paneId: hookPane,
			toolName: typeof params.toolName === "string" ? params.toolName : undefined,
			toolUseId: typeof params.toolUseId === "string" ? params.toolUseId : undefined,
			questionIds: Array.isArray(params.questionIds) ? params.questionIds.filter((id): id is string => typeof id === "string") : undefined,
			answeredQuestionId: typeof params.answeredQuestionId === "string" ? params.answeredQuestionId : undefined,
		});
		const currentStatus = questionState.resumeStatus && task.status === "user-questions"
			? questionState.resumeStatus : task.status;
		let target = getAgentHookTargetStatus(event, currentStatus, getPrimaryStopTarget(project.autoReviewEnabled, task.taskType), rememberedResumeStatus);
		// Only a Stop that would have moved the card may park it; a finished task stays finished.
		const approvalHold = !terminalIsSecondary(task) && event === "Stop" && harness === "codex" && typeof params.approvalHold === "string"
			&& (target !== null || task.status === "user-questions") ? params.approvalHold : null;
		if (questionState.pending || approvalHold) target = "user-questions";
		else if (questionState.resumeStatus && task.status === "user-questions" && event !== "Stop") {
			target = event === "Interrupt" ? null : event === "SessionEnd" ? "review-by-user" : questionState.resumeStatus;
		}
		// A To Do card has no run to report on — not even a pending question.
		if (terminalIsSecondary(task) || task.status === "todo" || agyHold) target = null;
		if (SELF_PARKING_HARNESSES.has(harness) && task.status === "user-questions" && event !== "UserPromptSubmit") target = null;
		// An extra pane's Stop beside a main agent still mid-turn does not end the run.
		if (event === "Stop" && hookPane && target !== null && target !== "user-questions" && mainAgentBusyBeside(task, hookPane)) target = null;
		if (harness === "codex" && sessionId) {
			target = await withCodexSubagents({ task, event, sessionId, target, paneId: hookPane, stopTarget: getPrimaryStopTarget(project.autoReviewEnabled, task.taskType) });
		}
		// Its terminal shows no menu meanwhile, so only this card says that a request waits: another agent's events keep it.
		if (harness === "codex" && event !== "PermissionRequest" && target !== null && target !== "user-questions" && task.status === "user-questions"
			&& permissionRegistry.open(task.id).some((request) => request.harness === "codex")) target = null;
		const resumeStatus = (event === "PermissionRequest" || approvalHold)
			&& (task.status === "in-progress" || task.status === "review-by-ai")
			? task.status
			: null;
		const clearResumeStatus = rememberedResumeStatus !== undefined
			&& task.status === "user-questions"
			&& target === rememberedResumeStatus;
		// This session's own wait may be over, but the card stays parked for the other pane's.
		// Own keys: the ledger's session keys, plus the bare pane id an agy wait is filed under.
		const wanted = target;
		const held = (card: Task) => wanted !== null && heldForOtherPane(card, wanted, [sessionId ?? "unknown", gateSessionId, hookPane], event);
		const heldByOtherPane = held(task);
		if (heldByOtherPane) target = null;
		let updated = task;
		let moveAccepted = false;
		// agy reports every model invocation as a prompt: only the first one after the pane's Stop starts a turn.
		const agyMidTurn = harness === "agy" && event === "UserPromptSubmit" && (!hookPane || paneTurnOpen(task.id, hookPane));
		const keepCustomColumn = target !== null && hookMoveKeepsCustomColumn(hookEventStartsTurn(event) && !agyMidTurn, target);
		// Before the move, which can wait for a busy board.
		if (approvalHold && (target !== null || task.status === "user-questions")) await raiseTurnAttention(project, task, `Security hold — reply "${approvalHold}" in the terminal`);
		if (target !== null && (task.status !== target || (task.customColumnId != null && !keepCustomColumn))) {
			updated = await moveTerminalCard(stored, {
				newStatus: target,
				keepCustomColumn,
				ifStatus: event === "Stop" && task.status === "in-progress"
					? "in-progress,user-questions"
					: task.status,
				skipQuestionsBadge: Boolean(approvalHold),
			}, held);
			moveAccepted = updated.status === target && (keepCustomColumn || updated.customColumnId == null);
		}
		if (resumeKey && resumeStatus && moveAccepted) {
			rememberResumeStatus(resumeKey, resumeStatus);
		} else if (resumeKey && clearResumeStatus && (moveAccepted || heldByOtherPane)) {
			forgetApprovalResumeStatus(resumeKey);
		}

		if (harness === "codex" && sessionId) {
			// Codex names the rollout after its session, so a path that is not that session's file is ignored.
			if ((event === "SessionStart" || event === "UserPromptSubmit") && typeof params.transcriptPath === "string"
				&& params.transcriptPath.endsWith(`${sessionId}.jsonl`)) {
				codexTurnWatches.observe({ projectId: project.id, taskId: task.id, sessionId, transcriptPath: params.transcriptPath }, codexTurnFailed, {
					// Codex allows its Interrupt hook 3 s, which a loaded machine can miss.
					onEnd: async ({ kind }) => {
						noteAgentTurnEnded();
						if (kind === "interrupted") await agentPromptLedger.run(task.id, () => codexTurnInterrupted({ projectId: project.id, taskId: task.id, sessionId }));
					},
				});
			} else if (event === "Stop" || event === "SessionEnd" || event === "Interrupt") {
				codexTurnWatches.endTurn(task.id, sessionId);
			}
		}

		if (harness === "codex" && sessionId && event === "Interrupt") updated = await codexTurnInterrupted({ projectId: project.id, taskId: task.id, sessionId });

		// Record the session id for this pane (targeted per-pane recovery).
		// A Codex hook without a pane id (a native session with no pane suffix) is
		// still placed when the task has only one pane; other harnesses need the id.
		const paneId = typeof params.paneId === "string" ? params.paneId : null;
		if (sessionId && (paneId || harness === "codex")) {
			await capturePaneSession(project, task.id, paneId, sessionId, harness);
		}
		rememberTaskSession(project, task, sessionId);
		// After the capture, so a Stop that starts an exit sees the pane's session id.
		if (paneId && (event === "Stop" || event === "UserPromptSubmit")) {
			const current = (await resolveTaskFromParams(params)).task;
			await recordAgentTurnEvent(current, paneId, event, sessionId, harness === "codex"
				? async () => !!sessionId && isInteractiveCodexConversation(sessionId, await taskCodexHomes(project, current))
				: undefined);
		}

		// The submitted text rides on the same payload, so recording costs the
		// pane no second dev3 process.
		if (event === "UserPromptSubmit" && typeof params.prompt === "string") {
			recordTerminalPromptSubmission({
				project,
				task: updated,
				harness,
				prompt: params.prompt,
				sessionId,
				submissionId: typeof params.turnId === "string" ? params.turnId : null,
			});
		}

		const hookTrace = {
			taskId: task.id,
			harness,
			sessionId,
			event,
			toolName: typeof params.toolName === "string" ? params.toolName : null,
			toolUseId: typeof params.toolUseId === "string" ? params.toolUseId : null,
			pendingQuestions: questionState.pending,
			previousStatus: task.status,
			targetStatus: target,
			actualStatus: updated.status,
			moveAccepted,
			heldByOtherPane,
		};
		if (questionState.pending || questionState.resumeStatus || event === "SessionStart" || event === "Stop" || event === "PermissionRequest") {
			log.info("Codex lifecycle hook", hookTrace);
		} else {
			log.debug("Codex lifecycle hook", hookTrace);
		}

		return updated;
	}),

	/**
	 * A harness reported that a prompt was submitted in a task's pane. Whether
	 * that was the human is decided in `recordTerminalPromptSubmission`, which
	 * throws out everything dev3 itself typed before writing anything.
	 *
	 * Returns the verdict rather than a bare ok, so a suppressed submission is
	 * distinguishable from a recorded one in the hook's own logs and tests.
	 */
	"task.promptSubmitted": (params) => agentPromptLedger.run(String(params.taskId), async () => {
		const { project, task } = await resolveTaskFromParams(params);
		recordTaskActivity(task.id);
		const harness: PromptSubmitHarness = params.harness === "codex" || params.harness === "copilot"
			? params.harness
			: "claude";
		const sessionId = typeof params.sessionId === "string" ? params.sessionId : null;
		rememberTaskSession(project, task, sessionId);
		if (typeof params.paneId === "string" && params.paneId) await recordAgentTurnEvent(task, params.paneId, "UserPromptSubmit", sessionId);

		// Claude starts a new conversation on `/clear` and switches on `/resume`;
		// the pane's resume pointer follows whichever one this prompt went to.
		if (harness === "claude" && sessionId) {
			agentPromptLedger.claudeSessionReturned(task.id, sessionId, permissionAwaits(task.id, sessionId));
			noteAgentSessionActive(task.id, sessionId, typeof params.paneId === "string" && params.paneId ? params.paneId : null);
		}
		if (harness === "claude" && sessionId && typeof params.paneId === "string" && params.paneId) {
			await capturePaneSession(project, task.id, params.paneId, sessionId, harness);
			if (task.worktreePath && typeof params.sessionStateDirectory === "string") {
				claudeSessionWatches.observe({
					projectId: project.id, taskId: task.id, sessionId, paneId: params.paneId,
					directory: params.sessionStateDirectory, cwd: task.worktreePath,
				}, claudeReturnedToInput);
			}
		}
		if (harness === "claude") {
			await applyClaudeHookStatus({ ...params, event: "UserPromptSubmit" });
		}
		const outcome = recordTerminalPromptSubmission({
			project,
			task,
			harness,
			prompt: typeof params.prompt === "string" ? params.prompt : "",
			sessionId,
			submissionId: typeof params.submissionId === "string" ? params.submissionId : null,
		});
		return { outcome };
	}),

	// Claude Code's PreToolUse hook on its edit tools, in a folder other tasks
	// share. Answers the live task that holds the file, or no conflict.
	"task.claimFile": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		if (typeof params.path !== "string" || !params.path) return { conflict: null };
		return { conflict: await claimFileForTask(project, task, params.path) };
	},

	// Claude Code's StopFailure hook: an API error ended the turn, so the agent is
	// parked at its prompt with nothing to show for it. Park the task in front of
	// the user too — the board would otherwise keep claiming the agent is working.
	"task.claudeStopFailure": (params) => agentPromptLedger.run(String(params.taskId), async () => {
		const { project, task: stored } = await resolveTaskFromParams(params);
		const task = onItsWay(stored);
		noteClaudeHook({ taskId: task.id, sessionId: params.sessionId, event: "StopFailure" });
		const rawError = params.error;
		const error: ClaudeStopFailureError = CLAUDE_STOP_FAILURE_ERRORS.includes(rawError as ClaudeStopFailureError)
			? rawError as ClaudeStopFailureError
			: "unknown";
		const failure = {
			error,
			...(typeof params.errorDetails === "string" ? { errorDetails: params.errorDetails } : {}),
			...(typeof params.lastAssistantMessage === "string" ? { lastAssistantMessage: params.lastAssistantMessage } : {}),
		};
		const reason = describeClaudeStopFailure(failure);

		// A To Do task has no turn to park: the failing agent outlived its run.
		if (terminalIsSecondary(task) || task.status === "completed" || task.status === "cancelled" || task.status === "todo") {
			return { task, moved: false, reason };
		}

		let limit: Task["usageLimit"];
		if (error === "rate_limit") {
			limit = claudeUsageLimit(failure.lastAssistantMessage ?? "");
			if (!limit?.resetsAt && failure.errorDetails) limit = claudeUsageLimit(failure.errorDetails) ?? limit;
		}
		const turnFailure = { reason, at: new Date().toISOString(), kind: claudeStopFailureKind(error) };
		const updated = await parkFailedTurn(project, stored, reason, limit, turnFailure);
		return { task: updated, moved: updated.status === "user-questions", reason };
	}),
};
