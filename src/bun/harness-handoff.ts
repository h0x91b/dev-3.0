import { randomUUID } from "node:crypto";
import { dev3DefaultModel } from "../shared/agent-live-models";
import { parseDev3ConfigId } from "../shared/dev3-agent";
import { harnessConversationKey, type HarnessChat } from "../shared/harness-chats";
import { paymentOf } from "../shared/harness-accounts";
import { harnessTaskDataDir } from "../shared/project-storage";
import { chatWorkKey } from "../shared/restart-wait";
import type { Project, Task } from "../shared/types";
import { prepareTaskHandoff } from "./conversation-handoff";
import { handoffSourceEntry } from "./handoff-takeover";
import { harnessAccount, harnessAccountDefaultModel, harnessComposerAccounts } from "./harness/accounts";
import { chosenPayment } from "./harness/chat-payment";
import { harnessSessionId } from "./harness/ledger";
import { harnessAccountWorker } from "./harness/runner";
import { isOwnHarnessEnabled } from "./harness-visibility";
import { DEV3_HOME } from "./paths";
import { type RestartGate, restartGate } from "./restart-gate";
import { taskSessionIds } from "./task-sessions";

type HandoffFailure = "source" | "account" | "payment" | "model" | "summary" | "cancelled" | "restart";
type HandoffResult = { state: "ready" | "partial"; summary: string } | { state: "failed"; error: HandoffFailure };

/**
 * The same source and retelling as a terminal handoff, read by the selected chat's model without any tools. It is
 * dev3 Agent work: an app restart waits for it, and one under way or asked for by a person refuses it (the chat offers the retry).
 */
export async function prepareHarnessHandoff(
	project: Project,
	task: Task,
	chat: HarnessChat,
	sourcePaneId?: string,
	signal?: AbortSignal,
	gate: RestartGate = restartGate,
): Promise<HandoffResult> {
	const lease = gate.admitTurn(chatWorkKey(project.id, harnessConversationKey(task.id, chat.id)));
	if (!lease) return { state: "failed", error: "restart" };
	try {
		return await prepareHeld(project, task, chat, sourcePaneId, signal);
	} finally {
		lease.release();
	}
}

async function prepareHeld(project: Project, task: Task, chat: HarnessChat, sourcePaneId?: string, signal?: AbortSignal): Promise<HandoffResult> {
	const cancelled = () => signal?.aborted || !isOwnHarnessEnabled();
	let stage: HandoffFailure = "source";
	try {
		if (cancelled()) return { state: "failed", error: "cancelled" };
		if (!task.worktreePath) return { state: "failed", error: stage };
		const source = sourcePaneId === undefined ? undefined : handoffSourceEntry(task.sessionState?.panes ?? [], sourcePaneId);
		const handoff = await prepareTaskHandoff(task, {
			inline: true,
			target: "markdown",
			sessionIds: source?.sessionId ? [source.sessionId] : taskSessionIds(project, task, task.worktreePath),
		});
		if (cancelled()) return { state: "failed", error: "cancelled" };
		if (!handoff?.preview.turns) return { state: "failed", error: stage };

		stage = "account";
		if (!chat.accountId) return { state: "failed", error: stage };
		const account = await harnessAccount(chat.accountId);
		const worker = harnessAccountWorker(account);
		stage = "model";
		const config = parseDev3ConfigId(chat.configId);
		if (!config) return { state: "failed", error: stage };
		const model = config.model ?? dev3DefaultModel(
			(await worker.models()).map((item) => ({ ...item, selector: `${item.provider}/${item.id}` })),
			harnessAccountDefaultModel(account.agentDir),
		);
		if (cancelled()) return { state: "failed", error: "cancelled" };
		if (!model) return { state: "failed", error: stage };
		// The chat asks about an API key only once it can run: until then nothing of it goes to one it was not given.
		const signIns = (await harnessComposerAccounts()).accounts.find((item) => item.id === chat.accountId)?.signIns;
		const paying = paymentOf(signIns, model.provider);
		const route = { accountId: chat.accountId, provider: model.provider };
		if (paying === "api" && chosenPayment(chat.harnessPayment, [], route).kind === "subscription") return { state: "failed", error: "payment" };

		stage = "summary";
		const taskId = harnessConversationKey(task.id, chat.id);
		const runId = randomUUID();
		const runner = harnessAccountWorker({ ...account, chat: taskId });
		const abort = () => runner.abort(runId);
		signal?.addEventListener("abort", abort, { once: true });
		try {
			const result = await runner.runTurn({
				runId,
				taskId,
				cwd: task.worktreePath,
				sessionDir: harnessTaskDataDir(DEV3_HOME, project, taskId),
				sessionId: harnessSessionId(taskId),
				model: { provider: model.provider, id: model.id },
				summarizeHandoff: true,
				...(paying === "subscription" ? { keepSubscription: true as const } : {}),
				prompt: handoff.text,
				taskEnv: {},
				foreignCode: !!task.foreignCode,
			}, undefined, { wallMs: 180_000 });
			if (cancelled()) return { state: "failed", error: "cancelled" };
			if (result.outcome === "refused") return { state: "failed", error: "model" };
			if (result.outcome !== "settled" || !result.lastText.trim()) return { state: "failed", error: "summary" };
			return { state: handoff.partial || result.lastStopReason === "length" ? "partial" : "ready", summary: result.lastText };
		} finally {
			signal?.removeEventListener("abort", abort);
		}
	} catch {
		// A parser or provider error can quote the conversation. Return only the stage for localized UI text.
		return { state: "failed", error: cancelled() ? "cancelled" : stage };
	}
}
