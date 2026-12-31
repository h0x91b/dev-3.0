/**
 * The conversation view's RPC (H2b): a harness task's transcript, composer and turns. Every
 * handler refuses while `experimentalOwnHarness` is off. The work is in `harness/conversation.ts`.
 */
import { finishedSince } from "../../shared/harness-away";
import { chatExtension } from "../chat-extension";
import { currentPrStatuses } from "../waited-pr-statuses";
import type { UnsentSend } from "../../shared/unsent-text";
import { takingUnsentText } from "../unsent-text-service";
import { withdrawCompletionRequest } from "../agent-requests";
import { noteLastWord } from "../task-last-word";
import { answeringExtension, ButtonReplies } from "../button-replies";
import { type ButtonReplyResult, buttonReplyText } from "../../shared/extension-reply";
import { countOwnDecision, countPassage, countQuestion, countUserMessage } from "../attention-counts";
import { homedir } from "node:os";
import { harnessChatId, harnessConversationKey, harnessOwnerTaskId } from "../../shared/harness-chats";
import { backgroundWorkNow, noteBackgroundWork } from "../harness-background-work";
import { afterChoices, inChoiceOrder } from "../harness/choice-order";
import { chatHandoff, chatOf, conversationTask, updateChat } from "../harness-chat-store";
import { defaultEffortOf } from "../../shared/harness-conversation";
import type { HarnessApproval, HarnessConversation, HarnessInboxOrigin, HarnessModelRef, HarnessPendingSource, HarnessPictureRead, HarnessPromptImage, HarnessQuestionPick, HarnessThinkingLevel } from "../../shared/harness-conversation";
import { type HarnessContextBudget, type HarnessContextBudgets, parseContextBudget, sameBudget } from "../../shared/harness-context-budget";
import { changeSharedBudget, readSharedBudget } from "../harness/context-budget-store";
import type { HarnessContextChange } from "../../shared/harness-context-choices";
import type { HarnessMcpPick } from "../../shared/harness-mcp";
import { isRemoteRpcCall } from "../rpc-origin";
import { parseRoleChoices, type SubagentRoleChoices } from "../../shared/harness-subagent-roles";
import type { FinishedTopicsCursor, HarnessDiscussionAnchor } from "../../shared/harness-discussions";
import { inPlainWords } from "../plain-approval";
import type { CoordinatorJob } from "../../shared/coordinator-jobs";
import type { TaskApproval } from "../../shared/task-approvals";
import { byUrgency, type WaitingCard, type WaitingCardKind } from "../../shared/waiting-cards";
import { HISTORY_PAGE_MESSAGES, type HarnessHistoryPage, type HarnessUserMessagePlace, type HistoryAnchor, MAX_WINDOW_MESSAGES } from "../../shared/harness-history";
import { type HarnessHistorySearchParams, MAX_HISTORY_QUERY_CHARS } from "../../shared/harness-history-search";
import { ACTIVE_STATUSES, getTaskTitle, taskUsesWorktree, type HarnessSkillList, type Project, type Task } from "../../shared/types";
import * as data from "../data";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { type Dev3Mode, dev3ConfigId, isDev3Variant, parseDev3ConfigId } from "../../shared/dev3-agent";
import { type ChatPayment, type HarnessSignInKind, providerFamily } from "../../shared/harness-accounts";
import { modelFor, type TaskSubscription, type TaskSubscriptions } from "../../shared/provider-subscriptions";
import { type ChatIds, ChatSubscriptions } from "../harness/chat-subscriptions";
import { subscriptionsAtStart } from "../harness/provider-defaults";
import { type ChatOfferTarget, type ConversationDeps, type ConversationTask, HarnessConversations, type OfferDelivery, TASK_CLOSING_ERROR } from "../harness/conversation";
import type { ChatOfferContext } from "../harness/offer-context";
import { primaryChat, provenDev3Agent, sendingChatId, speaksForTask } from "../harness-sender";
import { taskWatchAllowed, topicsAllowed } from "../harness-task-watch";
import { harnessTopicEvents } from "../harness-topic-events";
import { autonomyOn } from "../../shared/coordinator-autonomy";
import { readAutonomy } from "../harness/autonomy-store";
import { chunkPiVersion } from "../harness/account-worker";
import type { CoordinatorDev3Block } from "../../shared/coordinator-launch";
import { BEDROCK_PROVIDER } from "../harness/bedrock-catalog";
import { bedrockWorkerEnv, harnessAccountDefaultModel, harnessAccountEffortDefaults, defaultHarnessAccountsRoot, harnessAccount, harnessAccountDir, harnessComposerAccounts, readHarnessContextLimits, readHarnessSignIns, withContextLimits } from "../harness/accounts";
import { harnessSkillCatalog, harnessSkillRows, harnessSkillsDir, skillScope } from "../harness/skill-catalog";
import { type AwsSignInDeps, AwsSignIns } from "../harness/aws-sign-in";
import { spawn } from "../spawn";
import { getUserIdleSeconds } from "../user-activity";
import { which } from "../which";
import type { AwsSignInState, AwsSignInTarget } from "../../shared/aws-sign-in";
import { imageGenHost, readGeneratedOriginal } from "./harness-image-gen";
import { harnessTerminalHost } from "../harness-terminal";
import { harnessClaudeDir } from "../harness-task-env";
import { claudeUserDir } from "../harness/claude-files";
import { harnessAccountWorker, harnessRuntimePaths } from "../harness/runner";
import { readWorktreeImage, worktreeMediaPath } from "../harness/worktree-image";
import { type ChatImage, clipVersion, imageVersion, keepFinishedReply, keepReplyMedia, keepShownImages, modelVersion, worktreeModel } from "../reply-media";
import type { ChatImageRef, ChatMediaRequest } from "../../shared/reply-media";
import { plainRefs } from "../../shared/task-refs";
import { mintFileLink } from "../file-links";
import { getPtyPort } from "../pty-server";
import { ptyHttpUrl } from "../pty-server-access";
import type { HarnessAutoPreview, HarnessAutoRequest } from "../../shared/harness-usage";
import { harnessAccountExcluded, harnessAccountOut, noteHarnessAccountRefused, pickHarnessAutoAccount, previewHarnessAutoAccount } from "../harness/auto-account";
import { usageSink } from "../harness/usage-readings";
import { settingsInMemory } from "../settings-memory";
import { DEV3_HOME } from "../paths";
import { pushDev3AgentLimits } from "../rate-limit-monitor";
import { liveStorage } from "../project-storage-live";
import { getPushMessage } from "./shared";
import { log } from "./shared-pure";
import { assertTaskWorkspacePresent } from "../task-workspace-guard";
import { deliveryOf, trackDelivery } from "../harness-deliveries";
import { wakeIfHibernated } from "./tmux-pty/task-state";
import { isScratchPlaceholderDescription } from "../board-operations/task-metadata";
import { firstWords } from "../first-words";
import { OWN_AGENT_OFF } from "../../shared/own-agent-name";

/** A queued message goes out only to a task at work: not To Do or finished, not hibernated, not being torn down. */
export function harnessTaskTakesMessages(task: Task): boolean {
	return isDev3Variant(task) && ACTIVE_STATUSES.includes(task.status) && !task.hibernated && task.runtimeState?.runtime !== "tearing-down";
}

/** Why a task that neither takes nor keeps messages refuses one, and what its sender can do. */
function refusalOf(task: Task): string {
	if (!ACTIVE_STATUSES.includes(task.status)) return `the task is in ${task.status}, so no agent works on it. Nothing was sent. Start it first: \`dev3 task move --status in-progress\` asks the user`;
	if (task.runtimeState?.failed) return "closing the task stopped on an error. Nothing was sent. Ask the user to look at the task's card";
	return TASK_CLOSING_ERROR;
}

/** A conversation's permission question that waits for the user now. */
export async function openApproval(ids: { projectId: string; taskId: string }): Promise<HarnessApproval | null> {
	const { project, task } = await loadHarnessTask(ids);
	return conversations.openApproval(project, task);
}

/** A job's conversation, for its card in the coordinator's chat. */
export async function jobConversation(ids: { projectId: string; taskId: string }): Promise<HarnessConversation> {
	const { project, task } = await loadHarnessTask(ids);
	return conversations.conversation(project, task);
}

/** A hibernated task is parked, not gone: what is sent to it waits in its inbox until it wakes. */
export function harnessTaskParked(task: Task): boolean {
	return isDev3Variant(task) && ACTIVE_STATUSES.includes(task.status) && task.hibernated === true && task.runtimeState?.runtime !== "tearing-down";
}

/** The user's own act in a parked task's view is refused until they wake it: the view offers Wake. */
function assertAwake(task: Task): void {
	if (task.hibernated) throw new Error(HARNESS_TASK_HIBERNATED_ERROR);
	const id = harnessChatId(task.id);
	if (id && (!harnessTaskTakesMessages(task) || chatOf(task, id).handoff?.state === "preparing")) throw new Error("This chat is not ready to run.");
}

const pictureAnswer = (read: HarnessPictureRead): { dataUrl: string | null; removed?: true } => (typeof read === "string" || read === null ? { dataUrl: read } : { dataUrl: null, removed: true });

export const HARNESS_TASK_HIBERNATED_ERROR = "This dev3 task is hibernated: wake it first";

export async function loadHarnessTask(ids: { projectId: string; taskId: string }): Promise<{ project: Project; task: Task }> {
	const project = liveStorage(await data.getProject(ids.projectId));
	const owner = await data.getTask(project, harnessOwnerTaskId(ids.taskId));
	const chatId = harnessChatId(ids.taskId);
	return { project, task: chatId ? conversationTask(owner, chatId) : owner };
}

/** One write of a task's or chat's choice. A chat keeps every field it is given: an account without its model is a route pi cannot run. */
async function saveChoice(ids: { projectId: string; taskId: string }, patch: Partial<Pick<Task, "harnessThinkingLevel" | "accountId" | "accountLabel" | "harnessPayment">>) {
	const { project } = await loadHarnessTask(ids);
	if (!harnessChatId(ids.taskId)) {
		await data.updateTask(project, ids.taskId, patch);
		return;
	}
	await updateChat(project, ids.taskId, (chat) => ({
		...chat, accountId: patch.accountId ?? chat.accountId,
		accountLabel: patch.accountLabel ?? chat.accountLabel,
		...("harnessThinkingLevel" in patch ? { harnessThinkingLevel: patch.harnessThinkingLevel } : {}),
		...("harnessPayment" in patch ? { harnessPayment: patch.harnessPayment } : {}),
	}));
}

/** One write of a task's or chat's choice, worked out from the record as it is stored; every window hears it. */
async function changeChoice(ids: { projectId: string; taskId: string }, change: (current: Task) => { configId: string; foreignBypass?: true; accountId?: string; accountLabel?: string; harnessThinkingLevel?: HarnessThinkingLevel | null; harnessPayment?: ChatPayment | null }, { leavesAuto = false }: { leavesAuto?: boolean } = {}): Promise<Task> {
	const { project } = await loadHarnessTask(ids);
	const chatId = harnessChatId(ids.taskId);
	if (chatId) {
		const owner = await updateChat(project, ids.taskId, (chat, task) => ({ ...chat, ...change(conversationTask(task, chatId)) }));
		return conversationTask(owner, chatId);
	}
	const { task } = await data.updateTaskWith(project, ids.taskId, (current) => {
		if (!isDev3Variant(current)) throw new Error("Only a harness task has a conversation");
		const next = change(current);
		// Auto chose the old account, and never an API key: neither is its choice any more.
		return { updates: { ...next, ...(leavesAuto || (next.accountId !== undefined && next.accountId !== current.accountId) ? { accountPick: null } : {}) }, result: null };
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return task;
}

/** One provider's account in a chat. When the chat runs on that provider, its own account moves with it in the same write. */
async function saveSubscription(ids: ChatIds, family: string, entry: TaskSubscription, start: TaskSubscriptions | null): Promise<Task> {
	const target = (await deps.harnessAccounts()).accounts.find(({ id }) => id === entry.accountId);
	let previous: string | null = null;
	let moved = false;
	const change = (current: Task) => {
		const config = parseDev3ConfigId(current.configId);
		const model = config?.model;
		previous = current.accountId ?? null;
		const own = entry.accountId && model && providerFamily(model.provider) === family;
		moved = !!own && previous !== entry.accountId;
		const named = own ? modelFor(model, target?.signIns, entry.mode === "key") : null;
		const at = new Date().toISOString();
		return {
			harnessSubscriptions: { ...(current.harnessSubscriptions ?? start), [family]: entry },
			...(moved && named ? { accountId: entry.accountId, accountLabel: target?.label ?? entry.label, harnessPayment: { accountId: entry.accountId as string, provider: named.provider, kind: entry.mode === "key" ? "api" as const : "subscription" as const, at } } : {}),
			...(config && named ? { configId: dev3ConfigId(config.mode, named) } : {}),
		};
	};
	const { project } = await loadHarnessTask(ids);
	const chatId = harnessChatId(ids.taskId);
	let saved: Task;
	if (chatId) {
		saved = conversationTask(await updateChat(project, ids.taskId, (chat, task) => ({ ...chat, ...change(conversationTask(task, chatId)) })), chatId);
	} else {
		const { task } = await data.updateTaskWith(project, ids.taskId, (current) => {
			const updates = change(current);
			return { updates: { ...updates, ...(moved ? { accountPick: null } : {}) }, result: null };
		});
		getPushMessage()?.("taskUpdated", { projectId: project.id, task });
		saved = task;
	}
	if (moved) conversations.accountMoved(project, ids.taskId, previous, entry.accountId as string);
	return saved;
}

/** Each chat's account per provider, for its own turns and for its subagents alike. */
export const chatSubscriptions = new ChatSubscriptions<ConversationTask>({
	task: async (ids) => (await loadHarnessTask(ids)).task,
	start: (task) => subscriptionsAtStart(task, { early: true }),
	save: saveSubscription,
	accounts: async () => (await deps.harnessAccounts()).accounts,
	out: harnessAccountOut,
	excluded: harnessAccountExcluded,
	auto: (request, reserveAs) => (reserveAs === null ? previewHarnessAutoAccount(request) : pickHarnessAutoAccount({ ...request, reservationKey: reserveAs })),
});

/** Stores a chat's own token limits when they are still `expected`; null when another window changed them first. */
async function saveChatBudget(ids: { projectId: string; taskId: string }, expected: HarnessContextBudget | null, next: HarnessContextBudget | null): Promise<Task | null> {
	const { project } = await loadHarnessTask(ids);
	const current = (holder: { harnessContextBudget?: HarnessContextBudget | null }) => parseContextBudget(holder.harnessContextBudget);
	const chatId = harnessChatId(ids.taskId);
	let saved = true;
	if (chatId) {
		const owner = await updateChat(project, ids.taskId, (chat) => {
			saved = sameBudget(current(chat), expected);
			return saved ? { ...chat, harnessContextBudget: next } : chat;
		});
		return saved ? conversationTask(owner, chatId) : null;
	}
	const { task } = await data.updateTaskWith(project, ids.taskId, (task) => {
		saved = sameBudget(current(task), expected);
		return { updates: saved ? { harnessContextBudget: next } : {}, result: null };
	});
	if (!saved) return null;
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return task;
}

/** Stores who may pay for the chat, unless another window moved it to another account first. */
async function savePayment(ids: { projectId: string; taskId: string }, payment: ChatPayment): Promise<Task | null> {
	const { project } = await loadHarnessTask(ids);
	const chatId = harnessChatId(ids.taskId);
	let saved = true;
	if (chatId) {
		const owner = await updateChat(project, ids.taskId, (chat) => {
			saved = chat.accountId === payment.accountId;
			return saved ? { ...chat, harnessPayment: payment } : chat;
		});
		return saved ? conversationTask(owner, chatId) : null;
	}
	const { task } = await data.updateTaskWith(project, ids.taskId, (task) => {
		saved = task.accountId === payment.accountId;
		return { updates: saved ? { harnessPayment: payment } : {}, result: null };
	});
	if (!saved) return null;
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return task;
}

/** The chunk ships with the app, so its version is read once per path (review 2572 n8). */
const chunkVersions = new Map<string, string | null>();
export function bundledVersionOf(chunkPath: string): string | null {
	if (!chunkVersions.has(chunkPath)) chunkVersions.set(chunkPath, chunkPiVersion(chunkPath) || null);
	return chunkVersions.get(chunkPath) ?? null;
}

const tellTask = (task: Task) => getPushMessage()?.("taskUpdated", { projectId: task.projectId, task });

/** The bytes of a picture this chat holds, by the same rules that let the chat show it. */
async function readChatImage(ids: { projectId: string; taskId: string }, image: ChatImageRef): Promise<ChatImage | null> {
	if (image.of === "generated") {
		const original = typeof image.imageId === "string" ? readGeneratedOriginal(image.imageId) : null;
		return original && { bytes: original.bytes, from: original.path };
	}
	const { project, task } = await harnessTask(ids);
	const read =
		image.of === "question" ? await conversations.questionPicture(project, task, image.questionId, image.index)
		: image.of === "message" ? await conversations.messageImage(project, task, image.entryId, image.index)
		: image.source && typeof image.source === "object" ? conversations.pendingAttachment(project, task, image.source, "image", image.index)
		: null;
	if (typeof read !== "string") return null;
	const from = image.of === "question" ? conversations.questionPictureFile(project, task, image.questionId, image.index) : undefined;
	return { bytes: Buffer.from(read.slice(read.indexOf(",") + 1), "base64"), from };
}

/** What a finished `image_gen` call made joins the task's Media; a repeated call only names the same picture again. */
function filingImageGenHost(ids: { projectId: string; taskId: string }): ReturnType<typeof imageGenHost> {
	const host = imageGenHost(ids);
	return {
		...host,
		call: async (turn, call, signal) => {
			const reply = await host.call(turn, call, signal);
			if (reply.result.state === "done") keepShownImages(ids, [{ image: { of: "generated", imageId: reply.result.image.id }, alt: call.prompt }], (image) => readChatImage(ids, image), tellTask);
			return reply;
		},
	};
}

const defaultDeps: ConversationDeps = {
	dev3Home: DEV3_HOME,
	harnessAccounts: async () => {
		void import("./harness-accounts").then((m) => m.lookUpHarnessOwners());
		return harnessComposerAccounts();
	},
	contextLimits: (accountId) => readHarnessContextLimits(accountId),
	contextBudget: {
		shared: () => readSharedBudget(),
		change: (change) => changeSharedBudget(change),
		saveChat: saveChatBudget,
		model: (accountId, model) => withContextLimits([model], accountId)[0].context,
		changed: (change) => getPushMessage()?.("harnessContextBudgetChanged", change),
	},
	defaultModel: (accountId) => harnessAccountDefaultModel(harnessAccountDir(defaultHarnessAccountsRoot(), accountId)),
	effortDefaults: (accountId) => harnessAccountEffortDefaults(harnessAccountDir(defaultHarnessAccountsRoot(), accountId)),
	account: (accountId) => harnessAccount(accountId),
	signIns: (accountId) => readHarnessSignIns(defaultHarnessAccountsRoot(), accountId),
	usageSink: (accountId) => usageSink(accountId, {
		tracking: () => settingsInMemory().agentRateLimitTracking !== false,
		changed: () => {
			getPushMessage()?.("harnessUsageChanged", { accountId });
			pushDev3AgentLimits();
		},
	}),
	subscriptions: chatSubscriptions,
	noteLimit: (accountId, provider, untilMs, turnStartedAt) => noteHarnessAccountRefused(accountId, provider, untilMs, { turnStartedAt }),
	modelPicked: (model) => import("./settings-config").then((m) => m.rememberFirstModel(model)).catch((error) => {
		log.warn("Could not remember the first model", { error: String(error) });
		return false;
	}),
	// Lazy: that module reads this one's accounts and models.
	subagentRoutes: {
		chat: (ids, extensionSet, asked) => {
			const routes = import("./harness-subagent-roles").then((m) => m.subagentRoutesOf(ids, extensionSet, asked));
			return {
				named: async (...args) => (await routes).named(...args),
				prepare: async (...args) => (await routes).prepare(...args),
				open: async (...args) => (await routes).open(...args),
				check: async (...args) => (await routes).check(...args),
				failed: (...args) => void routes.then((each) => each.failed(...args)),
				spent: ({ accountId, model }) => !!harnessAccountOut(accountId, model.provider),
			};
		},
		userSpoke: (chatId) => {
			const taskId = harnessOwnerTaskId(chatId);
			noteLastWord(taskId, "user");
			withdrawCompletionRequest(taskId);
			void import("./harness-subagent-roles").then((m) => m.subagentRouting.userSpoke(chatId));
		},
	},
	worker: harnessAccountWorker,
	agentExtensions: async (turn) => (await import("../extensions")).activeAgentExtensions(turn),
	mcpServers: async (turn) => (await import("../harness/mcp-store")).harnessMcpStore().forTurn(turn),
	push: (event) => getPushMessage()?.("harnessConversationEvent", event),
	bundledPiVersion: () => {
		const paths = harnessRuntimePaths();
		return paths ? bundledVersionOf(paths.chunkPath) : null;
	},
	turnStatus: async (ids, change) => (await import("../harness-turn-status")).applyHarnessTurnChange(ids, change),
	readApproval: (project, task, approval) => {
		const { name, kind, gitWorkflow } = project as Project;
		return task.worktreePath && !taskUsesWorktree({ kind, gitWorkflow }, task as Task) ? inPlainWords(approval, { path: task.worktreePath, name }) : approval;
	},
	workBeside: ({ taskId }, work) => noteBackgroundWork(taskId, work, getPushMessage()),
	awsSessionEnded: (ids, { accountId, again, ...target }) => {
		awsSignIns.sessionEnded({ ...ids, ...target }, accountId, again).catch((error) => log.warn("An AWS sign-in could not start by itself", { taskId: ids.taskId.slice(0, 8), error: String(error) }));
	},
	awsJustSignedIn: (accountId) => awsSignIns.justSignedIn(accountId),
	forgetSubagentAwsSignIn: (ids, runId) => awsSignIns.forget({ ...ids, runId, subagent: true }),
	reconcile: async (ids) => (await import("../harness-turn-status")).reconcileHarnessTask(ids),
	turnContext: async (ids) => (await import("../harness-turn-context")).harnessTurnContext(ids),
	// A chat's task keeps its owner's fields but the agent, so a chat speaks for it only as the primary one.
	hasTopics: (task) => topicsAllowed(task as Task, isPrimaryChat(task as Task), settingsInMemory),
	coordinatorChat: (task) => taskWatchAllowed(task as Task, isPrimaryChat(task as Task)),
	autonomy: (projectId) => autonomyOn(readAutonomy(), projectId),
	describeTask: async (ids, details) => (await import("../harness-own-task")).describeOwnTask(ids, details),
	startJob: async (ids, order) => (await import("../coordinator-jobs")).startAskedJob(ids, order),
	boardTask: async ({ projectId, seq }) => {
		// Variants of one task share its number, and its name is theirs.
		const task = (await data.loadTasks(await data.getProject(projectId))).find((each) => each.seq === seq);
		return task ? { seq, title: getTaskTitle(task) } : null;
	},
	awayFacts: async ({ projectId, taskId }, since) => {
		const owner = harnessOwnerTaskId(taskId);
		const own = (await data.loadTasks(await data.getProject(projectId))).filter((task) => task.origin?.kind === "task" && task.origin.taskId === owner);
		return finishedSince(own, since);
	},
	coordinatorFor: async (ids) => (await import("../question-coordinator")).coordinatorFor(ids),
	chatNow: async (ids) => (await import("../question-coordinator")).chatNow(ids),
	chatDeleted: async (ids) => (await import("../question-coordinator")).chatDeleted(ids),
	topicEvents: harnessTopicEvents,
	reloadTask: async (ids) => (await harnessTask(ids)).task,
	liveTask: async (ids) => {
		const { task } = await loadHarnessTask(ids);
		const id = harnessChatId(task.id);
		if (id && chatOf(task, id).handoff?.state === "preparing") return null;
		return harnessTaskTakesMessages(task) ? task : null;
	},
	currentNotices: async (ids, waited) => {
		const { task } = await loadHarnessTask(ids);
		return currentPrStatuses(task, { chatId: harnessChatId(task.id) }, waited);
	},
	replied: (ids, text) => keepFinishedReply(ids, text, tellTask),
	dropped: (ids, drop) => log.warn("Dropped a harness inbox file that can never be sent", { taskId: ids.taskId.slice(0, 8), ...drop }),
	// Lazy, like the board moves: tests mock these modules partially, and a top-level import breaks them.
	saveConfigId: (ids, change, { harnessPayment, ...options } = {}) => changeChoice(ids, (current) => ({ configId: change(current), ...(harnessPayment === undefined ? {} : { harnessPayment }) }), options),
	savePayment,
	saveMode: (ids, change) => changeChoice(ids, change),
	saveThinkingLevel: (ids, level) => saveChoice(ids, { harnessThinkingLevel: level }),
	saveAccount: (ids, account) => saveChoice(ids, account),
	saveChoice: (ids, choice, configId, options) => changeChoice(ids, (current) => ({ ...choice, configId: configId(current) }), options),
	countQuestion,
	countOwnDecision,
	asked: (ids, questionId, options) => keepShownImages(ids, options.map((option, index) => ({ image: { of: "question", questionId, index }, alt: plainRefs(option) })), (image) => readChatImage(ids, image), tellTask),
	imageGen: filingImageGenHost,
	terminal: harnessTerminalHost,
	userIdleSeconds: async () => (await import("../user-activity")).getUserIdleSeconds(),
	headSha: async (worktreePath) => (await import("../git")).getHeadSha(worktreePath),
};

/** The conversation speaks for its task: the task's own dev3 agent, or its primary chat. */
export function isPrimaryChat(task: Task): boolean {
	const chatId = harnessChatId(task.id);
	return chatId ? primaryChat(task) === chatId : speaksForTask(task, { dev3Agent: true });
}

const awsSignIns = new AwsSignIns({
	profile: (accountId) => {
		const root = defaultHarnessAccountsRoot();
		const signIn = readHarnessSignIns(root, accountId).find(({ provider }) => provider === BEDROCK_PROVIDER);
		return signIn ? { name: signIn.awsProfile ?? "default", configFile: bedrockWorkerEnv(harnessAccountDir(root, accountId)).AWS_CONFIG_FILE } : null;
	},
	findCli: () => which("aws"),
	spawn: (command, env) => spawn(command, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }) as unknown as ReturnType<AwsSignInDeps["spawn"]>,
	resume: async ({ runId, subagent, ...ids }, accountId) => {
		const { project, task } = await harnessTask(ids);
		if (!harnessTaskTakesMessages(task)) return false;
		if (subagent === true) return conversations.resumeSubagentAwsSignIn(task, runId, accountId);
		return conversations.retry(project, task, runId);
	},
	changed: () => getPushMessage()?.("awsSignInChanged", {}),
	hasBrowser: () => process.env.DEV3_HEADLESS !== "1",
	userIdleSeconds: getUserIdleSeconds,
});

export function closeAwsSignIns(): void {
	awsSignIns.closeAll();
}

async function awsSignInTarget(params: AwsSignInTarget) {
	const { project, task } = await harnessTask(params);
	if (params.subagent === true) return { task, accountId: null, ...conversations.subagentAwsSignInAccount(project, task, params.runId) };
	return { task, accountId: conversations.awsSignInAccount(project, task, params.runId), endedAt: undefined };
}

let deps: ConversationDeps = defaultDeps;
let conversations = new HarnessConversations(deps);

/** Test-only. */
export function _setHarnessConversationDeps(overrides: Partial<ConversationDeps>): void {
	deps = { ...defaultDeps, ...overrides };
	conversations = new HarnessConversations(deps);
}

/** Subagents and background commands of one conversation, by its key. */
export const chatSubagents = (key: string) => conversations.subagentCount(key);
export const restartCommands = () => conversations.restartCommands();
export const parkCommandsForQuit = () => conversations.parkCommandsForQuit();

export async function requireChatAccount(picked: string) {
	const { accounts } = await deps.harnessAccounts();
	const account = accounts.find((item) => item.id === picked);
	if (!account?.signedIn) throw new Error("Sign in to a dev3 account first.");
	return account;
}

/** The account a dev3 variant is stamped with when it starts. An id dev3 no longer knows is kept, with no label. */
export async function dev3LaunchAccount(id: string): Promise<{ id: string; label: string | null; signIns?: HarnessSignInKind[] }> {
	const account = (await deps.harnessAccounts()).accounts.find((entry) => entry.id === id);
	return { id, label: account?.label ?? null, signIns: account?.signIns };
}

/** The accounts and models subagent roles choose from: the composer's own. */
export const roleAccounts = async () => (await deps.harnessAccounts()).accounts;
export const roleModels = (accountId: string) => conversations.models(accountId);
export const roleWorker = async (accountId: string, extensionSet: string, chat: string) => deps.worker({ ...(await deps.account(accountId)), extensionSet, chat });
/** What a chat's next turn would run on, as its composer shows it. */
export const chatComposer = (project: Project, task: Task) => conversations.composer(project, task);

/** Whether the chat holds its message until the user agrees to an API key. */
export async function harnessPaymentAsked(ids: { projectId: string; taskId: string }): Promise<boolean> {
	const { project, task } = await harnessTask(ids);
	return !!(await conversations.composer(project, task)).payment;
}

/** Changes who does a role in one chat, and leaves its other roles as they are stored now. */
export async function saveChatRoles(ids: { projectId: string; taskId: string }, change: (current: SubagentRoleChoices) => SubagentRoleChoices): Promise<void> {
	const { project } = await loadHarnessTask(ids);
	const next = (holder: { harnessSubagentRoles?: unknown }) => change(parseRoleChoices(holder.harnessSubagentRoles));
	if (harnessChatId(ids.taskId)) {
		await updateChat(project, ids.taskId, (chat) => ({ ...chat, harnessSubagentRoles: next(chat) }));
		return;
	}
	const { task } = await data.updateTaskWith(project, ids.taskId, (current) => ({ updates: { harnessSubagentRoles: next(current) }, result: null }));
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
}

export async function harnessTask(params: { projectId: string; taskId: string }): Promise<{ project: Project; task: Task }> {
	const loaded = await loadHarnessTask(params);
	if (!isDev3Variant(loaded.task)) throw new Error("Only a harness task has a conversation");
	return loaded;
}

/** The user changed their level under an answer: this chat's agent hears of it beside their next message. */
export async function tellAnswerLevel(ids: { projectId: string; taskId: string }, change: Parameters<HarnessConversations["levelSet"]>[2]): Promise<void> {
	const { project, task } = await harnessTask(ids);
	conversations.levelSet(project, task, change);
}

/** The dev3 Agent run that sent this CLI call, when the caller proves it is one: what it records shows under its answer. */
export function callingRun(task: Task, params: Record<string, unknown>): { taskId: string; runId: string } | null {
	const chatId = sendingChatId(task, params);
	if (!chatId && !provenDev3Agent(task, params)) return null;
	const taskId = harnessConversationKey(task.id, chatId);
	const runId = conversations.runningRunOf(taskId);
	return runId ? { taskId, runId } : null;
}

/** False when the chat cannot keep it: the caller notifies the user instead. */
export async function showLevelGuess(ids: { projectId: string; taskId: string }, guess: Parameters<HarnessConversations["levelGuessed"]>[2]): Promise<boolean> {
	try {
		const { project, task } = await harnessTask(ids);
		conversations.levelGuessed(project, task, guess);
		return true;
	} catch (error) {
		log.warn("A recorded level cannot show under its answer", { taskId: ids.taskId.slice(0, 8), error: String(error) });
		return false;
	}
}

/**
 * The `harness` arm of `deliverAgentPrompt`: the text joins the task's inbox: it steers the running turn, or starts one.
 * `first` is the task's description, which goes ahead of anything queued while it started. The user's own words (`origin`)
 * go as their Enter would.
 */
export async function enqueueHarnessPrompt(
	task: Task,
	text: string,
	/** `userLeads`: the text is the user's own words, so its questions go to them and not to its coordinator. */
	options: { first?: boolean; origin?: HarnessInboxOrigin; chatId?: string; id?: string; composed?: true; userLeads?: true; afterTurn?: { about?: string } } = {},
): Promise<{ id: string }> {
	const { chatId, origin, composed, userLeads, ...delivery } = options;
	const { project, task: fresh } = await harnessTask({ projectId: task.projectId, taskId: harnessConversationKey(task.id, chatId) });
	const hold = harnessTaskParked(fresh);
	if (!hold && !harnessTaskTakesMessages(fresh)) throw new Error(refusalOf(fresh));
	const preparing = chatId && chatOf(fresh, chatId).handoff?.state === "preparing";
	const waits = hold || !!preparing;
	if (userLeads) conversations.userLeads(project, fresh);
	if (origin === "user") return conversations.enqueueUser(project, fresh, text, { id: delivery.id, hold: waits, composed, ...(delivery.afterTurn ? { later: true as const } : {}) });
	return conversations.enqueue(project, fresh, text, { ...delivery, origin, hold: waits });
}

/** An inline task button's recipient chat, as it is now. Refuses a chat that takes no messages. */
export async function harnessOfferTarget(ids: { projectId: string; taskId: string }): Promise<ChatOfferTarget> {
	const { project, task } = await harnessTask(ids);
	return conversations.offerTarget(project, task);
}

/** The user's click on an inline task button: their own message to that chat, as the composer sends it. `heldId`: see `deliverOffer`. */
export async function deliverHarnessOffer(ids: { projectId: string; taskId: string }, text: string, expected: ChatOfferContext, answers?: string, heldId?: string): Promise<OfferDelivery> {
	await afterChoices(ids);
	const { project, task } = await harnessTask(ids);
	assertAwake(task);
	if (!harnessTaskTakesMessages(task)) return { sent: false, reason: "changed" };
	conversations.reopen(task.id);
	const delivery = await conversations.deliverOffer(project, task, text, expected, answers, heldId);
	if (delivery.sent && delivery.mode !== "answered") countUserMessage(task, "dev3");
	return delivery;
}

/** Sends what waits in a harness task's inbox, e.g. at boot after dev3 died with messages queued. */
export async function drainHarnessInbox(ids: { projectId: string; taskId: string }, boot = false): Promise<void> {
	if (!isOwnHarnessEnabled()) return;
	const { project, task } = await harnessTask(ids);
	conversations.resumeHeldQuestions(project, task);
	if (boot && harnessTaskTakesMessages(task) && await conversations.recoverAtBoot(project, task)) return;
	// A task that woke goes on waiting where it was.
	if (harnessTaskTakesMessages(task)) conversations.resumeRetryWait(project, task);
	await conversations.drain(project, task, { respectHold: true });
}

/** Stops a harness task's running turn before its worktree goes; bounded, and a no-op when none runs. */
export function stopHarnessTaskTurn(taskId: string): Promise<void> {
	return conversations.stopTask(taskId);
}

/** Whether closing this chat would cut something off, so the user is asked first. */
export async function harnessChatHoldsWork(ids: { projectId: string; taskId: string }): Promise<boolean> {
	const { project, task } = await harnessTask(ids);
	return conversations.holdsWork(project, task);
}

/** Ends all an added chat runs, for good. Throws, with the chat open as before, when something does not stop. */
export async function closeHarnessConversation(ids: { projectId: string; taskId: string }): Promise<void> {
	const { project, task } = await harnessTask(ids);
	await conversations.close(project, task);
}

/** dev3 Agent was turned off: the background commands of every chat stop. */
export function stopHarnessCommands(): void {
	conversations.stopAllCommands();
}

/** The task is activated again: its queue, held since `stopHarnessTaskTurn`, may drain. */
export function reopenHarnessTask(taskId: string): void {
	conversations.reopen(taskId);
}

/** Chats whose user message is waking their task right now; it leads, and what waited follows its turn. */
const wakingSends = new Set<string>();
/** One waking send per task at a time: the first wakes it, the next finds it awake. */
const wakeChains = new Map<string, Promise<unknown>>();

interface UserSend { projectId: string; taskId: string; text: string; images?: HarnessPromptImage[]; pastes?: string[]; later?: true; composed?: true; sendId?: string; draft?: UnsentSend }

/** Wakes `owner` for a message to `task`, refusing first whatever would leave it awake with nothing sent. */
async function wakeForSend(project: Project, owner: Task, task: Task, params: UserSend): Promise<void> {
	// Woken under a terminal agent, the view would start or offer that agent: this stays the wake screen's job.
	if (harnessChatId(task.id) && !primaryChat(owner)) throw new Error("This chat is no longer the task's main one: wake the task first");
	if (!harnessTaskParked(task) || (harnessChatId(task.id) && chatOf(task, harnessChatId(task.id)!).handoff?.state === "preparing")) throw new Error("This chat is not ready to run.");
	await conversations.assertSendable(project, task, params.text, { images: params.images, pastes: params.pastes });
	assertTaskWorkspacePresent(project, owner.worktreePath, owner);
	await wakeIfHibernated(project, owner);
}

/** The user's own Send in a sleeping chat: wakes its task and delivers that message once, ahead of what waited. */
async function wakeAndSend(params: UserSend): Promise<Sent> {
	wakingSends.add(params.taskId);
	try {
		const { project, task } = await harnessTask(params);
		if (task.hibernated) {
			const owner = harnessChatId(task.id) ? await data.getTask(project, harnessOwnerTaskId(task.id)) : task;
			await wakeForSend(project, owner, task, params);
		}
		return await sendAwake(params);
	} catch (error) {
		// What this send held back goes as a plain wake would send it; a task still asleep keeps it.
		void drainHarnessInbox(params).catch((reason) => log.warn("Could not send a woken harness task's queued messages", { taskId: params.taskId.slice(0, 8), error: String(reason) }));
		throw error;
	} finally {
		wakingSends.delete(params.taskId);
	}
}

function inWakeOrder<T>(ids: { projectId: string; taskId: string }, run: () => Promise<T>): Promise<T> {
	const key = `${ids.projectId}:${harnessOwnerTaskId(ids.taskId)}`;
	const next = (wakeChains.get(key) ?? Promise.resolve()).then(run, run);
	const tail = next.then(() => undefined, () => undefined);
	wakeChains.set(key, tail);
	void tail.then(() => {
		if (wakeChains.get(key) === tail) wakeChains.delete(key);
	});
	return next;
}

type Sent = { runId: string } | { queued: string };

async function sendAwake(params: UserSend): Promise<Sent> {
	const { project, task } = await harnessTask(params);
	assertAwake(task);
	// The user's own message: a task they still write to is not being torn down.
	conversations.reopen(task.id);
	const sent = await conversations.sendOrQueue(project, task, params.text, { images: params.images, pastes: params.pastes, ...(params.later === true ? { later: true } : {}), ...(params.composed === true ? { composed: true } : {}) });
	countUserMessage(task, "dev3");
	const id = harnessChatId(task.id);
	if (id && chatOf(task, id).continuationError) {
		await updateChat(project, task.id, (chat) => ({ ...chat, continuationError: undefined }));
	}
	return sent;
}

/**
 * Woken from hibernation: the task takes messages again, and what its teardown left queued goes now
 * (review 2575 W2). A queue the user stopped stays held.
 */
export function wakeHarnessTask(ids: { projectId: string; taskId: string }): void {
	conversations.reopen(ids.taskId);
	// The user's message goes first: draining now could take the turn it is about to start.
	if (wakingSends.has(ids.taskId)) return;
	void drainHarnessInbox(ids).catch((error) => log.warn("Could not send a woken harness task's queued messages", { taskId: ids.taskId.slice(0, 8), error: String(error) }));
}

/** The setting went on: send what waited while it was off. Quiet, so a task that cannot answer stays as it was. */
export function drainAllHarnessInboxes(tasks: readonly Task[]): void {
	for (const task of tasks) {
		for (const chat of task.harnessChats ?? []) {
			const ids = { projectId: task.projectId, taskId: harnessConversationKey(task.id, chat.id) };
			void drainHarnessInbox(ids).catch((error) => log.warn("Could not drain chat", { error: String(error) }));
		}
		if (!harnessTaskTakesMessages(task)) continue;
		void harnessTask({ projectId: task.projectId, taskId: task.id })
			.then(({ project, task: fresh }) => conversations.drain(project, fresh, { quiet: true }))
			.catch((error) => log.warn("Could not send a harness task's queued messages", { taskId: task.id.slice(0, 8), error: String(error) }));
	}
}

const buttonReplies = new ButtonReplies();

/**
 * The user pressed a button an extension drew in this chat. Everything the page says is checked again here: which
 * extension it is, whose code the task holds, the length and how often. The task's last word is the user's from now on,
 * which only takes from the agent: it may not close the task before they saw what came of their pick.
 */
async function buttonReply(params: { projectId: string; taskId: string; itemId: string; text: string }): Promise<ButtonReplyResult> {
	const refused = (reason: Extract<ButtonReplyResult, { sent: false }>["reason"]): ButtonReplyResult => ({ sent: false, reason });
	const text = buttonReplyText(params.text);
	if (!text) return refused("bad-text");
	const extension = await answeringExtension(params.itemId);
	if (!extension) return refused("failed");
	const { project, task } = await harnessTask(params);
	if (task.foreignCode) return refused("foreign-code");
	if (task.hibernated) return refused("asleep");
	const chatId = harnessChatId(task.id);
	if (!harnessTaskTakesMessages(task) || (chatId && chatOf(task, chatId).handoff?.state === "preparing")) return refused("closed");
	let open = true;
	const pressed = await buttonReplies.press(task.id, extension.id, text, async () => {
		open = conversations.buttonMessage(project, task, text, extension);
		if (open) noteLastWord(harnessOwnerTaskId(task.id), "user");
	});
	return !pressed ? refused("too-many") : open ? { sent: true } : refused("closed");
}

/** A page size a caller may ask for, or undefined for none. */
function pageSize(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? Math.min(value, MAX_WINDOW_MESSAGES) : undefined;
}

function historyAnchor(value: unknown): HistoryAnchor | null {
	const { before, after, around, at } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	if (typeof before === "string") return { before };
	if (typeof after === "string") return { after };
	if (typeof around === "string") return { around };
	return typeof at === "number" && Number.isInteger(at) && at >= 0 ? { at } : null;
}

export const harnessConversationHandlers = {
	async getHarnessBackgroundWork() {
		return isOwnHarnessEnabled() ? backgroundWorkNow() : {};
	},
	async getHarnessConversation(params: { projectId: string; taskId: string; limit?: number; from?: string }) {
		const { project, task } = await harnessTask(params);
		const result = await conversations.conversation(project, task, { ...(pageSize(params.limit) ? { limit: pageSize(params.limit) } : {}), ...(typeof params.from === "string" ? { from: params.from } : {}) });
		const handoff = chatHandoff(project, task, task.id);
		return handoff ? { ...result, handoff } : result;
	},
	async getHarnessHistoryPage(params: { projectId: string; taskId: string; sessionId: string; anchor: HistoryAnchor; limit: number }): Promise<HarnessHistoryPage> {
		const { project, task } = await harnessTask(params);
		const anchor = historyAnchor(params.anchor);
		if (!anchor || typeof params.sessionId !== "string") return { status: "gone" };
		return conversations.history(project, task, params.sessionId, anchor, pageSize(params.limit) ?? HISTORY_PAGE_MESSAGES);
	},
	async findHarnessUserMessage(params: { projectId: string; taskId: string; sessionId: string; anchor: HistoryAnchor }): Promise<HarnessUserMessagePlace> {
		const { project, task } = await harnessTask(params);
		const anchor = historyAnchor(params.anchor);
		if (!anchor || "around" in anchor || "at" in anchor || typeof params.sessionId !== "string") return { status: "gone" };
		return conversations.findUserMessage(project, task, params.sessionId, anchor);
	},
	/** The chat's cards of one kind that wait for the user's click, most urgent first. */
	async getWaitingCards(params: { projectId: string; taskId: string; kind: WaitingCardKind }): Promise<WaitingCard[]> {
		const { project, task } = await harnessTask(params);
		const source = { projectId: params.projectId, taskId: params.taskId };
		// Both services deliver through this module.
		const found = params.kind === "permission"
			? await (await import("../permission-requests/service")).waitingPermissions(source)
			: await (await import("../message-offers/service")).waitingOffers(source);
		const places = await conversations.cardPlaces(project, task, found.map(({ card, at }) => ({ cardId: card.cardId, at })));
		return found.flatMap(({ card }) => {
			const entryId = places.get(card.cardId);
			return entryId === undefined ? [] : [{ ...card, entryId }];
		}).sort(byUrgency);
	},
	/** The jobs the user gave this coordinator, oldest first; null: not a coordinator's chat. */
	async getCoordinatorJobs(params: { projectId: string; taskId: string }): Promise<CoordinatorJob[] | null> {
		if (!isOwnHarnessEnabled()) return null;
		return (await import("../coordinator-jobs")).coordinatorJobs({ projectId: params.projectId, taskId: params.taskId });
	},
	async startCoordinatorJob(params: { projectId: string; taskId: string }): Promise<void> {
		await (await import("../coordinator-jobs")).startJob(params);
	},
	async seeCoordinatorJob(params: { projectId: string; taskId: string; unsent: boolean }): Promise<void> {
		await (await import("../coordinator-jobs")).seeJob(params);
	},
	/** Permission questions of the tasks this coordinator started; `decideHarnessApproval` for that task answers one. */
	async getTaskApprovals(params: { projectId: string; taskId: string }): Promise<TaskApproval[] | null> {
		if (!isOwnHarnessEnabled()) return null;
		return (await import("../task-approvals")).taskApprovals({ projectId: params.projectId, taskId: params.taskId });
	},
	async getHarnessReplyMarkdown(params: { projectId: string; taskId: string; sessionId: string; entryId: string }) {
		const { project, task } = await harnessTask(params);
		if (typeof params.sessionId !== "string" || typeof params.entryId !== "string") return null;
		return conversations.replyMarkdown(project, task, params.sessionId, params.entryId);
	},
	async listHarnessModels(params: { accountId: string }) {
		const models = withContextLimits(await conversations.models(params.accountId), params.accountId);
		const defaults = harnessAccountEffortDefaults(harnessAccountDir(defaultHarnessAccountsRoot(), params.accountId));
		return models.map((model) => {
			const defaultEffort = defaultEffortOf(model, defaults);
			return defaultEffort ? { ...model, defaultEffort } : model;
		});
	},
	async getCoordinatorDev3Block(params: { configId: string; accountId?: string }): Promise<CoordinatorDev3Block | null> {
		if (!isOwnHarnessEnabled() || !parseDev3ConfigId(params.configId)) return null;
		return (await import("../coordinator-dev3-readiness")).readCoordinatorDev3Block(params.configId, params.accountId);
	},
	async previewHarnessAutoAccount(params: HarnessAutoRequest): Promise<HarnessAutoPreview> {
		if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF} (Settings → Advanced Experience)`);
		return previewHarnessAutoAccount(params);
	},
	async setHarnessModel(params: { projectId: string; taskId: string; model: HarnessModelRef | null; bySettings?: boolean }) {
		return inChoiceOrder(params, async () => {
			const { project, task } = await harnessTask(params);
			return conversations.setModel(project, task, params.model ?? null, { bySettings: params.bySettings === true });
		});
	},
	async setHarnessMode(params: { projectId: string; taskId: string; mode: Dev3Mode }) {
		const { project, task } = await harnessTask(params);
		return conversations.setMode(project, task, params.mode);
	},
	async setHarnessThinkingLevel(params: { projectId: string; taskId: string; level: HarnessThinkingLevel | null }) {
		return inChoiceOrder(params, async () => {
			const { project, task } = await harnessTask(params);
			return conversations.setThinkingLevel(project, task, params.level ?? null);
		});
	},
	async setHarnessContextBudget(params: { projectId: string; taskId: string; expected: HarnessContextBudgets; next: HarnessContextBudgets }) {
		const sets = (value: HarnessContextBudgets | undefined): HarnessContextBudgets => ({ shared: value?.shared ?? null, chat: value?.chat ?? null });
		return inChoiceOrder(params, async () => {
			const { project, task } = await harnessTask(params);
			return conversations.setContextBudget(project, task, sets(params.expected), sets(params.next));
		});
	},
	async setHarnessAccount(params: { projectId: string; taskId: string; accountId: string; model: HarnessModelRef | null; level: HarnessThinkingLevel | null }) {
		if (typeof params.accountId !== "string" || !params.accountId) throw new Error("Name the account to switch to");
		return inChoiceOrder(params, async () => {
			const { project, task } = await harnessTask(params);
			const composer = await conversations.setAccount(project, task, params.accountId, params.model ?? null, params.level ?? null);
			const provider = composer.choice?.model?.provider;
			if (provider) void import("./harness-subagent-roles").then((m) => m.subagentRouting.chatMoved(task.id, provider)).catch(() => {});
			return composer;
		});
	},
	async answerHarnessPayment(params: { projectId: string; taskId: string; accountId: string; provider: string | null; useKey: boolean }) {
		return inChoiceOrder(params, async () => {
			const { project, task } = await harnessTask(params);
			const { composer, allowed } = await conversations.answerPayment(project, task, { accountId: params.accountId, provider: params.provider ?? null, useKey: params.useKey === true });
			// A sleeping task keeps its queue until it is woken. A planned restart that waited goes on first.
			if (allowed && harnessTaskTakesMessages(task)) void drainHarnessInbox(params, true).catch((error) => log.warn("Could not send what waited for a payment answer", { taskId: params.taskId.slice(0, 8), error: String(error) }));
			return composer;
		});
	},
	/** `wake`: the user sent this from a sleeping chat, so it may wake the task. Without it a hibernated task refuses. */
	async sendHarnessMessage(params: UserSend & { wake?: true }) {
		return trackDelivery(params, () => takingUnsentText(params, async () => {
			// A message sent right after an account, model or effort pick runs on that pick, never the one it replaced.
			await afterChoices(params);
			return params.wake === true ? inWakeOrder(params, () => wakeAndSend(params)) : sendAwake(params);
		}));
	},
	async steerHarnessMessage(params: { projectId: string; taskId: string; text: string; images?: HarnessPromptImage[]; pastes?: string[]; sendId?: string; draft?: UnsentSend }) {
		return trackDelivery(params, () => takingUnsentText(params, async () => {
			const { project, task } = await harnessTask(params);
			assertAwake(task);
			conversations.reopen(task.id);
			const steered = await conversations.steer(project, task, params.text, { images: params.images, pastes: params.pastes });
			countUserMessage(task, "dev3");
			return steered;
		}));
	},
	async queueHarnessMessage(params: { projectId: string; taskId: string; text: string; images?: HarnessPromptImage[]; pastes?: string[]; sendId?: string; draft?: UnsentSend }) {
		return trackDelivery(params, () => takingUnsentText(params, async () => {
			const { project, task } = await harnessTask(params);
			assertAwake(task);
			conversations.reopen(task.id);
			const queued = conversations.queue(project, task, params.text, { images: params.images, pastes: params.pastes });
			countUserMessage(task, "dev3");
			return queued;
		}));
	},
	async sendHarnessButtonReply(params: { projectId: string; taskId: string; itemId: string; text: string; sendId?: string }) {
		return trackDelivery(params, () => buttonReply(params));
	},
	async getHarnessDelivery(params: { projectId: string; taskId: string; sendId: string }) {
		return deliveryOf(params);
	},
	async getQueuedHarnessMessage(params: { projectId: string; taskId: string; id: string }) {
		const { project, task } = await harnessTask(params);
		return typeof params.id === "string" ? conversations.queuedMessage(project, task, params.id) : null;
	},
	async takeQueuedHarnessMessage(params: { projectId: string; taskId: string; id: string; keep?: true }) {
		const { project, task } = await harnessTask(params);
		if (typeof params.id !== "string") throw new Error("Name the queued message");
		return conversations.takeQueued(project, task, params.id, params.keep === true);
	},
	async recallHarnessSteer(params: { projectId: string; taskId: string; id: string }) {
		const { project, task } = await harnessTask(params);
		if (typeof params.id !== "string") throw new Error("Name the steer to take back");
		return conversations.recallSteer(project, task, params.id);
	},
	async listRecalledHarnessSteers(params: { projectId: string; taskId: string }) {
		const { project, task } = await harnessTask(params);
		return conversations.recalledWaiting(project, task);
	},
	async releaseRecalledHarnessSteer(params: { projectId: string; taskId: string; id: string }) {
		const { project, task } = await harnessTask(params);
		if (typeof params.id !== "string") throw new Error("Name the recalled steer to release");
		conversations.releaseRecalled(project, task, params.id);
		return { released: true as const };
	},
	async updateQueuedHarnessMessage(params: { projectId: string; taskId: string; id: string; text: string }) {
		const { project, task } = await harnessTask(params);
		if (typeof params.id !== "string" || typeof params.text !== "string") throw new Error("An edit names a queued message and its new text");
		conversations.updateQueued(project, task, params.id, params.text);
		return { updated: true as const };
	},
	async reorderHarnessQueue(params: { projectId: string; taskId: string; ids: string[] }) {
		const { project, task } = await harnessTask(params);
		conversations.reorderQueue(project, task, params.ids);
		return { ok: true as const };
	},
	async setHarnessQueueTogether(params: { projectId: string; taskId: string; together: boolean }) {
		const { project, task } = await harnessTask(params);
		conversations.setQueueTogether(project, task, params.together === true);
		return { ok: true as const };
	},
	async flushHarnessQueue(params: { projectId: string; taskId: string; id?: string }) {
		const { project, task } = await harnessTask(params);
		assertAwake(task);
		conversations.reopen(task.id);
		return { steered: await conversations.flushQueue(project, task, typeof params.id === "string" ? params.id : undefined) };
	},
	async editHarnessMessage(params: { projectId: string; taskId: string; entryId: string; text: string; images?: HarnessPromptImage[]; pastes?: string[]; sendId?: string; draft?: UnsentSend }) {
		return trackDelivery(params, () => takingUnsentText(params, async () => {
			const { project, task } = await harnessTask(params);
			assertAwake(task);
			if (typeof params.entryId !== "string" || params.entryId === "" || typeof params.text !== "string") throw new Error("An edit names a message and its new text");
			conversations.reopen(task.id);
			return conversations.edit(project, task, params.entryId, params.text, params.images, params.pastes);
		}));
	},
	async answerHarnessQuestion(params: { projectId: string; taskId: string; questionId: string; option?: number; text?: string; earlier?: true; picks?: HarnessQuestionPick[]; sendId?: string; draft?: UnsentSend }) {
		return trackDelivery(params, async () => {
			const { project, task } = await harnessTask(params);
			assertAwake(task);
			const text = typeof params.text === "string" ? { text: params.text } : null;
			const choice = params.earlier === true ? { earlier: true as const, ...text } : Array.isArray(params.picks) ? { picks: params.picks } : Number.isInteger(params.option) ? { option: params.option as number, ...text } : text;
			if (typeof params.questionId !== "string" || !choice) throw new Error("An answer names the question and an option, its text or a pick for each item");
			conversations.reopen(task.id);
			const answer = await conversations.answer(project, task, params.questionId, choice);
			return answer.answered ? takingUnsentText(params, async () => answer) : answer;
		});
	},
	async dismissHarnessQuestion(params: { projectId: string; taskId: string; questionId: string }) {
		const { project, task } = await harnessTask(params);
		assertAwake(task);
		if (typeof params.questionId !== "string" || !params.questionId) throw new Error("A dismissal names the question");
		conversations.reopen(task.id);
		return conversations.dismissQuestion(project, task, params.questionId);
	},
	async getHarnessAway(params: { projectId: string; taskId: string }) {
		const { project, task } = await harnessTask(params);
		return conversations.awayList(project, task);
	},
	async seeHarnessAway(params: { projectId: string; taskId: string; ids: string[] }) {
		// Reading, not running: a hibernated task allows it.
		const { project, task } = await harnessTask(params);
		if (!Array.isArray(params.ids) || !params.ids.every((id) => typeof id === "string")) throw new Error("Seen names the entries that were on screen");
		conversations.seeAway(project, task, params.ids);
		return { ok: true as const };
	},
	async locateHarnessAway(params: { projectId: string; taskId: string; id: string }) {
		const { project, task } = await harnessTask(params);
		if (typeof params.id !== "string") throw new Error("Locating names the entry");
		return conversations.locateAway(project, task, params.id);
	},
	async undoHarnessDecision(params: { projectId: string; taskId: string; decisionId: string; text: string }) {
		const { project, task } = await harnessTask(params);
		assertAwake(task);
		if (typeof params.decisionId !== "string" || typeof params.text !== "string" || !params.text.trim()) throw new Error("An undo names the decision and carries the user's message");
		conversations.reopen(task.id);
		return conversations.undoDecision(project, task, params.decisionId, params.text);
	},
	async discussHarnessReply(params: { projectId: string; taskId: string; anchor: HarnessDiscussionAnchor; text: string; messageId: string; draft?: UnsentSend }) {
		const { project, task } = await harnessTask(params);
		assertAwake(task);
		conversations.reopen(task.id);
		return takingUnsentText(params, async () => {
			const { discussionId, started } = await conversations.discuss(project, task, params);
			countUserMessage(task, "dev3");
			if (started) countPassage("discussion");
			return { discussionId };
		});
	},
	async replyHarnessDiscussion(params: { projectId: string; taskId: string; discussionId: string; text: string; messageId: string; sendId?: string; draft?: UnsentSend }) {
		return trackDelivery(params, () => takingUnsentText(params, async () => {
			const { project, task } = await harnessTask(params);
			assertAwake(task);
			conversations.reopen(task.id);
			await conversations.discussionMessage(project, task, params);
			countUserMessage(task, "dev3");
			return { ok: true as const };
		}));
	},
	async resolveHarnessDiscussion(params: { projectId: string; taskId: string; discussionId: string; resolved: boolean }) {
		const { project, task } = await harnessTask(params);
		// Putting a thread away or back is reading, not running: a hibernated task allows it.
		await conversations.resolveDiscussion(project, task, params.discussionId, params.resolved === true);
		return { ok: true as const };
	},
	async removeHarnessDiscussion(params: { projectId: string; taskId: string; discussionId: string }) {
		const { project, task } = await harnessTask(params);
		await conversations.removeDiscussion(project, task, params.discussionId);
		return { ok: true as const };
	},
	async retryHarnessDiscussion(params: { projectId: string; taskId: string; discussionId: string; messageId: string }) {
		const { project, task } = await harnessTask(params);
		assertAwake(task);
		conversations.reopen(task.id);
		await conversations.retryDiscussion(project, task, params.discussionId, params.messageId);
		return { ok: true as const };
	},
	async readFinishedHarnessTopics(params: { projectId: string; taskId: string; after?: FinishedTopicsCursor }) {
		const { project, task } = await harnessTask(params);
		// Reading only: a hibernated task allows it.
		return conversations.finishedTopics(project, task, params.after);
	},
	async readHarnessDiscussion(params: { projectId: string; taskId: string; discussionId: string; to: string; merges: number }) {
		const { project, task } = await harnessTask(params);
		// Reading only: a hibernated task allows it.
		await conversations.readDiscussion(project, task, params.discussionId, params.to, params.merges);
		return { ok: true as const };
	},
	async locateHarnessDiscussion(params: { projectId: string; taskId: string; discussionId: string }) {
		const { project, task } = await harnessTask(params);
		// Reading only: a hibernated task allows it.
		return conversations.locateDiscussion(project, task, params.discussionId);
	},
	async decideHarnessApproval(params: { projectId: string; taskId: string; parkedAt: string; argsHashes: string[]; run: boolean }) {
		const { project, task } = await harnessTask(params);
		assertAwake(task);
		const argsHashes = Array.isArray(params.argsHashes) ? params.argsHashes.filter((hash): hash is string => typeof hash === "string") : [];
		if (typeof params.parkedAt !== "string" || argsHashes.length === 0) return { decided: false };
		conversations.reopen(task.id);
		// Only a literal true runs anything: a malformed remote call can never mean Run (review 2577 N6).
		return conversations.decide(project, task, { parkedAt: params.parkedAt, argsHashes }, params.run === true);
	},
	async readHarnessImage(params: { projectId: string; taskId: string; src: string }) {
		if (!isOwnHarnessEnabled()) return { dataUrl: null };
		const { task } = await harnessTask(params);
		const dataUrl = task.worktreePath ? await readWorktreeImage(task.worktreePath, params.src) : null;
		return dataUrl ? { dataUrl, version: imageVersion(Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64")) } : { dataUrl };
	},
	async keepHarnessMedia(params: { projectId: string; taskId: string; items: ChatMediaRequest[] }) {
		if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF}`);
		await harnessTask(params);
		return keepReplyMedia(params, params.items, { filed: tellTask, read: (image) => readChatImage(params, image) });
	},
	async getHarnessMediaUrl(params: { projectId: string; taskId: string; src: string }) {
		if (!isOwnHarnessEnabled() || typeof params.src !== "string") return null;
		const { task } = await harnessTask(params);
		const file = task.worktreePath ? await worktreeMediaPath(task.worktreePath, params.src) : null;
		if (!file) return null;
		// Pinned to the path just checked: a symlink swapped in later serves nothing.
		const path = mintFileLink({ kind: "file", path: file }, { resolved: true });
		return { url: ptyHttpUrl(getPtyPort(), path), path, version: await clipVersion(file) };
	},
	/** Reads a folder an agent named, so like every other step of an install it is for the desktop app only (D12). */
	async checkHarnessExtension(params: { projectId: string; taskId: string; path: string }) {
		if (isRemoteRpcCall()) return null;
		return chatExtension((await harnessTask(params)).task, params.path);
	},
	/** Whether a reply's `<media>` names a 3D model in the worktree, and the version its stored copy will carry. */
	async findHarnessModel(params: { projectId: string; taskId: string; src: string }) {
		if (!isOwnHarnessEnabled() || typeof params.src !== "string") return null;
		const { task } = await harnessTask(params);
		const model = task.worktreePath ? await worktreeModel(task.worktreePath, params.src) : null;
		return model && { version: await modelVersion(model) };
	},
	async readHarnessQuestionPicture(params: { projectId: string; taskId: string; questionId: string; index: number }) {
		const { project, task } = await harnessTask(params);
		return pictureAnswer(await conversations.questionPicture(project, task, params.questionId, params.index));
	},
	async readHarnessMessageImage(params: { projectId: string; taskId: string; entryId: string; index: number }) {
		const { project, task } = await harnessTask(params);
		return pictureAnswer(await conversations.messageImage(project, task, params.entryId, params.index));
	},
	async readHarnessPastedText(params: { projectId: string; taskId: string; entryId: string; index: number }) {
		const { project, task } = await harnessTask(params);
		return { text: await conversations.pastedText(project, task, params.entryId, params.index) };
	},
	async readHarnessPendingAttachment(params: { projectId: string; taskId: string; source: HarnessPendingSource; kind: "image" | "pasted"; index: number }) {
		const { project, task } = await harnessTask(params);
		const source = params.source && typeof params.source === "object" ? params.source : null;
		return { value: source ? conversations.pendingAttachment(project, task, source, params.kind, params.index) : null };
	},
	/**
	 * Wakes a hibernated task whose main agent is dev3: its own, or a chat that took over. It takes messages again and
	 * what waited in its inbox goes now; no terminal or external agent starts.
	 */
	async wakeDev3Task(params: { projectId: string; taskId: string }): Promise<Task> {
		if (harnessChatId(params.taskId)) throw new Error("Wake the owning task");
		const { project, task } = await loadHarnessTask(params);
		if (!isDev3Variant(task) && !primaryChat(task)) throw new Error("Only a harness task has a conversation");
		if (!task.hibernated) return task;
		assertTaskWorkspacePresent(project, task.worktreePath, task);
		// The lifecycle's wake clears the flag and drains the inbox (executor `liftHarnessHoldOnWake`).
		await wakeIfHibernated(project, task);
		return data.getTask(project, task.id);
	},
	/** The menu's Restart: a fresh conversation that starts from the task's description; the old one stays on disk. */
	async restartDev3Task(params: { projectId: string; taskId: string }): Promise<Task> {
		if (harnessChatId(params.taskId)) throw new Error("Only a dev3 task can be restarted");
		const { project, task } = await harnessTask(params);
		assertAwake(task);
		if (!harnessTaskTakesMessages(task) || task.draft) throw new Error(`A dev3 task in ${task.status} cannot be restarted`);
		assertTaskWorkspacePresent(project, task.worktreePath, task);
		// A scratch task restarts empty, as it launched (review 2585 W2).
		await conversations.restart(project, task, isScratchPlaceholderDescription(task.description) ? "" : await firstWords(task));
		return data.getTask(project, task.id);
	},
	async compactHarnessConversation(params: { projectId: string; taskId: string; instructions: string; sendId?: string; draft?: UnsentSend }) {
		return trackDelivery(params, () => takingUnsentText(params, async () => {
			const { project, task } = await harnessTask(params);
			assertAwake(task);
			conversations.reopen(task.id);
			return conversations.compact(project, task, typeof params.instructions === "string" ? params.instructions : "");
		}));
	},
	async getHarnessContextChoices(params: { projectId: string; taskId: string }) {
		const { project, task } = await harnessTask(params);
		return conversations.contextChoices(project, task);
	},
	async hideHarnessExtensionFault(params: { projectId: string; taskId: string; extensionId: string }) {
		const { project, task } = await harnessTask(params);
		conversations.hideExtensionFault(project, task, String(params.extensionId));
	},
	async clearHarnessExtensionFaults(params: { projectId: string; taskId: string; extensionId: string }) {
		const { project, task } = await harnessTask(params);
		conversations.clearExtensionFaults(project, task, String(params.extensionId));
	},
	/** This chat only, and only from its next message on: no skill file, server list or other chat changes. */
	async changeHarnessContext(params: { projectId: string; taskId: string; change: HarnessContextChange }) {
		return inChoiceOrder(params, async () => {
			const { project, task } = await harnessTask(params);
			return conversations.changeContext(project, task, params.change);
		});
	},
	/**
	 * One click on an MCP server in the Context tab: it loads in this chat alone, from its next message on. The click is the
	 * consent, so it is the desktop's (D12), and there is none to give on someone else's code.
	 */
	async loadHarnessMcpServer(params: { projectId: string; taskId: string; server: HarnessMcpPick }): Promise<{ name: string }> {
		if (isRemoteRpcCall()) throw new Error("Loading MCP servers is available in the desktop app only");
		return inChoiceOrder(params, async () => {
			const { project, task } = await harnessTask(params);
			if (task.foreignCode) throw new Error("MCP servers never start on someone else's code");
			const loaded = await (await import("../harness/mcp-store")).harnessMcpStore().approveForChat(params.server);
			await conversations.loadServer(project, task, loaded);
			return { name: loaded.name };
		});
	},
	async getHarnessContext(params: { projectId: string; taskId: string }) {
		const { project, task } = await harnessTask(params);
		return conversations.context(project, task);
	},
	async searchHarnessHistory(params: HarnessHistorySearchParams) {
		const { project, task } = await harnessTask(params);
		const whole = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
		if (typeof params.view !== "string" || !params.view || params.view.length > 200 || typeof params.query !== "string") throw new Error("A search names its view and its text");
		return conversations.searchHistory(project, task, { view: params.view, query: params.query.slice(0, MAX_HISTORY_QUERY_CHARS), start: whole(params.start), limit: whole(params.limit) });
	},
	async cancelHarnessHistorySearch(params: { projectId: string; taskId: string; view: string }) {
		const { task } = await harnessTask(params);
		if (typeof params.view === "string") conversations.cancelHistorySearch(task, params.view);
	},
	async getHarnessUsage(params: { projectId: string; taskId: string }) {
		const { project, task } = await harnessTask(params);
		return conversations.usage(project, task);
	},
	async getHarnessSubagentTranscript(params: { projectId: string; taskId: string; subagentId: string; entryId?: string }) {
		const { project, task } = await harnessTask(params);
		const plainId = (value: unknown) => typeof value === "string" && value !== "" && value.length <= 200;
		if (!plainId(params.subagentId) || (params.entryId !== undefined && !plainId(params.entryId))) return null;
		return conversations.subagentTranscript(project, task, params.subagentId, params.entryId);
	},
	/** The renderer names only the task: its folder and trust are read here, from the task as it is now. */
	async listHarnessSkills(params: { projectId: string; taskId: string }): Promise<HarnessSkillList> {
		if (!isOwnHarnessEnabled()) return { scope: "off", skills: [] };
		const { project, task } = await harnessTask(params);
		const home = process.env.HOME || homedir();
		// The same Claude folder a turn reads (`harnessClaudeDir`), so the list and the turn cannot disagree.
		const claudeDir = task.worktreePath ? await harnessClaudeDir(project, task, task.worktreePath, home) : claudeUserDir(home, process.env);
		const policy = { worktree: task.worktreePath ?? null, foreignCode: task.foreignCode === true, claudeDir };
		const catalog = harnessSkillCatalog({ ...policy, home, dev3Dirs: [harnessSkillsDir(DEV3_HOME)] });
		if (catalog.invalid.length) log.warn("Skills left out: their frontmatter is not valid YAML", { taskId: task.id, files: catalog.invalid });
		const scope = skillScope(policy);
		const [failed] = catalog.unreadable;
		return failed ? { scope, skills: null, error: failed.code } : { scope, skills: harnessSkillRows(catalog.skills) };
	},
	async retryHarnessTurn(params: { projectId: string; taskId: string; runId: string; model?: HarnessModelRef }) {
		const { project, task } = await harnessTask(params);
		if (!params.runId || !harnessTaskTakesMessages(task)) return { retried: false };
		return { retried: await conversations.retry(project, task, params.runId, false, undefined, params.model) };
	},
	async getAwsSignIn(params: AwsSignInTarget): Promise<AwsSignInState | null> {
		const { accountId, endedAt } = await awsSignInTarget(params);
		return accountId ? awsSignIns.state(accountId, params.runId, endedAt) : null;
	},
	async startAwsSignIn({ onHost, ...target }: AwsSignInTarget & { onHost: boolean }): Promise<AwsSignInState | null> {
		const { task, accountId, endedAt } = await awsSignInTarget(target);
		if (!accountId || !harnessTaskTakesMessages(task)) return null;
		await awsSignIns.start(target, accountId, onHost === true, endedAt !== undefined);
		return awsSignIns.state(accountId, target.runId, endedAt);
	},
	async cancelAwsSignIn(params: AwsSignInTarget): Promise<null> {
		const { accountId } = await awsSignInTarget(params);
		if (accountId) awsSignIns.cancel(accountId);
		return null;
	},
	async stopHarnessRetry(params: { projectId: string; taskId: string; runId: string }) {
		const { project, task } = await harnessTask(params);
		return { stopped: conversations.stopRetryWait(project, task, params.runId) };
	},
	async abortHarnessTurn(params: { projectId: string; taskId: string; runId?: string }) {
		const { task } = await harnessTask(params);
		return { aborted: conversations.abort(task.id, "user", params.runId) };
	},
	async interruptHarnessForSteer(params: { projectId: string; taskId: string; runId: string; steerIds: string[] }) {
		const { project, task } = await harnessTask(params);
		if (!Array.isArray(params.steerIds) || !params.steerIds.every((id) => typeof id === "string")) throw new Error("Name the pending steers");
		return { outcome: await conversations.interruptForSteer(project, task, params.runId, params.steerIds) };
	},
	async abortHarnessToolCall(params: { projectId: string; taskId: string; runId: string; toolCallId: string; subagentId?: string }) {
		const { task } = await harnessTask(params);
		return { outcome: await conversations.abortToolCall(task.id, params.runId, params.toolCallId, params.subagentId) };
	},
	async stopHarnessSubagent(params: { projectId: string; taskId: string; subagentId?: string }) {
		const { task } = await harnessTask(params);
		if (params.subagentId !== undefined && typeof params.subagentId !== "string") throw new Error("A subagent is named by its id");
		return conversations.stopSubagents(task, params.subagentId);
	},
	async stopHarnessCommand(params: { projectId: string; taskId: string; commandId?: string }) {
		const { task } = await harnessTask(params);
		if (params.commandId !== undefined && typeof params.commandId !== "string") throw new Error("A background command is named by its id");
		return conversations.stopCommands(task, params.commandId);
	},
	async getHarnessCommandOutput(params: { projectId: string; taskId: string; commandId: string }) {
		const { task } = await harnessTask(params);
		return conversations.commandOutput(task, params.commandId);
	},
	async restartHarnessSubagent(params: { projectId: string; taskId: string; subagentId: string }) {
		const { project, task } = await harnessTask(params);
		if (typeof params.subagentId !== "string") throw new Error("A subagent is named by its id");
		if (!harnessTaskTakesMessages(task)) return { restarted: false };
		return conversations.restartSubagent(project, task, params.subagentId);
	},
};
