/**
 * dev3's `ask_user` and `withdraw_question`, worker side. The host owns every question: it stores it, shows it, times a
 * blocking wait and decides which of an answer and the timeout came first (`questions.ts`, `conversation.ts`). This file
 * validates the call, asks the host and writes what the model reads.
 * decisions/2026/12/22/ask-user-async-by-default.md
 */
import { keepActive } from "./active-tools";
import type { HarnessAnswerBy, HarnessQuestionItem } from "../../shared/harness-conversation";
import { ALL_PRIORITIES, DEFAULT_PRIORITY, normalizePriority, priorityRank, type TaskPriority } from "../../shared/types/task-priority";
import { answeredBy, heldText } from "./coordinated-questions";
import type { ExtensionFactory } from "./turn";

export const ASK_USER_TOOL = "ask_user";
/** A `topicId` that asks for a topic of its own. */
export const NEW_TOPIC = "new";
export const WITHDRAW_QUESTION_TOOL = "withdraw_question";
export const MAX_ASK_USER_OPTIONS = 6;
export const MIN_SHEET_ITEMS = 2;
export const MAX_SHEET_ITEMS = 8;
const MAX_CONTEXT_CHARS = 1_500;
const MAX_ITEM_CHARS = 500;
const MAX_QUESTION_CHARS = 2_000;
export const MAX_OPTION_CHARS = 200;
const MAX_WAITS_CHARS = 160;
/** From here up the agent names what waits for the answer, so a level is a fact and not a mood. */
const LEAST_WITH_WAITS: TaskPriority = "P2";
const MAX_WITHDRAW_REASON_CHARS = 200;
/** How long `async: false` holds the turn, from the moment the question is shown. */
export const ASK_USER_WAIT_MS = 5 * 60_000;

/** What an older dev3 answered `ask_user` with, and gave its siblings: only to read sessions it stored. */
export const LEGACY_ASK_USER_SHOWN = "The question is shown to the user. Their answer arrives as their next message: end your turn now.";
export const LEGACY_ASK_USER_BATCH_REASON =
	"Not run: this message asks the user a question, and nothing else runs until they answer. Call it again after the answer if it is still needed.";

export type HarnessAskCall =
	| {
			action: "ask"; toolCallId: string; question: string; options: string[]; wait: boolean; items?: HarnessQuestionItem[]; pictures?: string[]; priority?: TaskPriority; waits?: string;
			/** Reserved to the user, whoever leads the task. */
			onlyUser?: true;
			/** A coordinator's: the question of a task under it that this one is about. */
			taskQuestionId?: string;
			/** A coordinator's question: its topic, what to know first, what each option leads to and the advised one's index. */
			topicId?: string; task?: number; context?: string; consequences?: string[]; recommended?: number;
	  }
	| { action: "withdraw"; questionId: string; reason: string };

/** `notice` names the record the reply carries: once pi stored it in the tool's result, dev3 never sends it again. */
export type HarnessAskReply =
	/** `joined`: the open topic of its task the question went to, which the call did not name. */
	| ((
		/** `repeated`: the same question was already open, so nothing new was asked and nothing waits. */
		| { ok: true; status: "pending"; questionId: string; repeated?: true; /** The coordinator that has it before the user. */ coordinator?: number }
		| { ok: true; status: "answered"; questionId: string; notice: string; answer: string; by?: HarnessAnswerBy; /** The task's question it answers, while that task has not got it. */ heldFor?: string }
		| { ok: true; status: "dismissed"; questionId: string; notice: string }
		| { ok: true; status: "timeout"; questionId: string; notice: string; idleSeconds?: number }
		| { ok: true; status: "withdrawn"; questionId: string }
	  ) & { joined?: string })
	| { ok: false; error: string };

const NOT_CONSENT = "That is not an answer, and never permission or a refusal";

/** What dev3 measured, named as what it is: no input on this computer says nothing about a user on another device. */
export function idleText(idleSeconds: number | null | undefined): string {
	if (typeof idleSeconds !== "number" || !Number.isFinite(idleSeconds) || idleSeconds < 0) return "";
	const amount = idleSeconds < 60 ? `${Math.round(idleSeconds)} s` : `${Math.floor(idleSeconds / 60)} min`;
	return ` The computer dev3 runs on has had no keyboard or mouse input for ${amount}.`;
}

export function timeoutText(questionId: string, idleSeconds?: number | null): string {
	return `Unanswered timeout: nobody answered question ${questionId} within 5 minutes, and dev3 no longer waits. ${NOT_CONSENT}.${idleText(idleSeconds)} The question stays open: if an answer comes later, a message naming ${questionId} brings it. Do not ask it again. Go on with what does not depend on it, or end your turn.`;
}

function replyText(reply: Extract<HarnessAskReply, { ok: true }>, topics: boolean): string {
	const id = reply.questionId;
	if (reply.status === "answered") return `${reply.by && reply.by.words !== "asked" ? "Your coordinator" : "The user"} answered question ${id}:\n\n${reply.by ? answeredBy(reply.by, reply.answer) : reply.answer}`;
	if (reply.status === "dismissed") return `The user dismissed question ${id} without answering it. No answer is coming. ${NOT_CONSENT}.`;
	if (reply.status === "timeout") return timeoutText(id, reply.idleSeconds);
	if (reply.status === "withdrawn") return `Withdrawn: question ${id} is closed and the user sees your reason. No answer is coming; go on without one.`;
	if (reply.coordinator) return `Asked: question ${id} went to your coordinator (seq:${reply.coordinator}), who answers it or asks the user; the user sees it on this task too. No answer yet, and silence is never permission or a refusal. Go on with everything that does not depend on it. The answer comes by itself as a message naming ${id}: do not write to the coordinator about it. When nothing independent is left, end your turn: the answer starts a new one.`;
	const state = reply.repeated ? `Already asked: this question is open as ${id}` : `Asked: question ${id} is pending, shown to the user${reply.joined ? ` in ${reply.joined}, the task's open topic` : ""}`;
	return `${state}. No answer yet, and silence is never permission or a refusal. Go on with everything that does not depend on it. The answer comes as a message naming ${id}; ${topics ? "the user's words elsewhere count only once you record them with settle_question" : "any other message is not the answer"}. When nothing independent is left, end your turn: the answer starts a new one.`;
}

/** The user's answer inside an `ask_user` result that waited for it, as `replyText` wrote it; null for any other result. */
export function storedAnswer(result: { toolName?: string; content?: unknown; details?: unknown }): string | null {
	if (result.toolName !== ASK_USER_TOOL || (result.details as { status?: unknown } | undefined)?.status !== "answered" || !Array.isArray(result.content)) return null;
	const text: unknown = result.content[0]?.text;
	const opening = typeof text === "string" ? text.indexOf(":\n\n") : -1;
	return opening < 0 ? null : (text as string).slice(opening + 3);
}

interface AskUserParams {
	question: string;
	options?: string[];
	pictures?: string[];
	items?: { question?: string; options?: string[]; multiple?: boolean; recommended?: string }[];
	async?: boolean;
	priority?: string;
	waits?: string;
	topicId?: string;
	task?: number;
	context?: string;
	consequences?: string[];
	recommended?: string;
	onlyUser?: boolean;
	taskQuestionId?: string;
}

const cleanOptions = (options: readonly unknown[] | undefined): string[] =>
	(options ?? [])
		.map((option) => String(option ?? "").trim().slice(0, MAX_OPTION_CHARS))
		.filter(Boolean)
		.slice(0, MAX_ASK_USER_OPTIONS);

/** The sheet's items; a count or a blank the user could not answer is refused, so the model asks again whole. */
function sheetItems(params: AskUserParams): HarnessQuestionItem[] | undefined {
	if (!params.items?.length) return undefined;
	if (params.options?.length || params.pictures?.length) throw new Error("Not asked: items go alone. Put each item's options inside it, and ask about pictures in a question of its own");
	if (params.items.length < MIN_SHEET_ITEMS) throw new Error("Not asked: a single decision needs no items. Use question and options");
	if (params.items.length > MAX_SHEET_ITEMS) throw new Error(`Not asked: ${params.items.length} items is more than the ${MAX_SHEET_ITEMS} one question holds. Keep the ones only the user can decide`);
	return params.items.map((item, index) => {
		const question = (item.question ?? "").trim().slice(0, MAX_ITEM_CHARS);
		if (!question) throw new Error(`Not asked: item ${index + 1} has no question`);
		if ((item.options?.length ?? 0) > MAX_ASK_USER_OPTIONS) throw new Error(`Not asked: item ${index + 1} has more than ${MAX_ASK_USER_OPTIONS} options`);
		const options = cleanOptions(item.options);
		const recommended = item.recommended?.trim().slice(0, MAX_OPTION_CHARS);
		return { question, options, ...(item.multiple && options.length > 1 ? { multiple: true as const } : {}), ...(recommended && options.includes(recommended) ? { recommended } : {}) };
	});
}

/** The question's own priority; refused rather than lowered, so the order never rests on a level nobody explained. */
function priorityFields(params: AskUserParams, sheet: boolean): { priority: TaskPriority; waits?: string } {
	const priority = params.priority === undefined ? DEFAULT_PRIORITY : normalizePriority(params.priority);
	if (!priority) throw new Error("Not asked: priority is one of P0, P1, P2, P3 and P4");
	if (sheet && priority === "P0") throw new Error("Not asked: a P0 is one question on its own card. Ask it alone, and the other items separately");
	if (priorityRank(priority) > priorityRank(LEAST_WITH_WAITS)) return { priority };
	const waits = (params.waits ?? "").replace(/\s+/g, " ").trim();
	if (!waits) throw new Error(`Not asked: a ${priority} names in waits what waits for the answer or is expensive to undo. Nothing is? Then it is a ${DEFAULT_PRIORITY}`);
	if (waits.length > MAX_WAITS_CHARS) throw new Error(`Not asked: waits is one line of at most ${MAX_WAITS_CHARS} characters`);
	return { priority, waits };
}

/** The picture of each option, by position: a mismatch would show the user the wrong one. */
function optionPictures(params: AskUserParams, options: string[]): string[] | undefined {
	if (!params.pictures?.length) return undefined;
	const pictures = params.pictures.map((path) => path.trim());
	if (options.length < 2 || options.length !== params.options?.length || pictures.length !== options.length || pictures.some((path) => !path)) {
		throw new Error(`Not asked: pictures needs 2 to ${MAX_ASK_USER_OPTIONS} options and one image file for each, in the same order`);
	}
	return pictures;
}

/** What a coordinator adds to a question; refused rather than cut, so the user never reads half a consequence. */
function topicFields(params: AskUserParams, options: string[]): Pick<Extract<HarnessAskCall, { action: "ask" }>, "topicId" | "task" | "context" | "consequences"> {
	const context = (params.context ?? "").trim();
	if (!context) throw new Error("Not asked: context is required. Say what the task is about, what was done and why a decision is needed now");
	if (context.length > MAX_CONTEXT_CHARS) throw new Error(`Not asked: context is limited to ${MAX_CONTEXT_CHARS} characters`);
	const { task } = params;
	if (task === undefined || !Number.isInteger(task) || task < 0) throw new Error("Not asked: task is required. Give the number of the task on this board, or 0 when it is about none");
	const consequences = params.consequences?.map((each) => String(each ?? "").trim());
	if (consequences?.length && (consequences.length !== options.length || options.length !== params.options?.length || consequences.some((each) => !each || each.length > MAX_OPTION_CHARS))) {
		throw new Error(`Not asked: consequences needs one line of at most ${MAX_OPTION_CHARS} characters for each option, in the same order`);
	}
	const topicId = params.topicId?.trim();
	return { context, ...(topicId ? { topicId } : {}), ...(task ? { task } : {}), ...(consequences?.length ? { consequences } : {})};
}

/** The advised option's index; the reader is told of it, and nothing is picked for them. */
function advisedOption(params: AskUserParams, options: string[]): { recommended?: number } {
	const advised = params.recommended?.trim();
	if (!advised) return {};
	const recommended = options.indexOf(advised.slice(0, MAX_OPTION_CHARS));
	if (recommended < 0) throw new Error("Not asked: recommended is one of the options, word for word");
	return { recommended };
}

/** Rejects as soon as the turn stops: a wait never outlives the Stop button. The question itself stays open. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return work;
	return new Promise((resolve, reject) => {
		const stop = () => reject(new Error("The turn was stopped while it waited for the user. The question stays open and unanswered."));
		if (signal.aborted) return stop();
		signal.addEventListener("abort", stop, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
	});
}

const ONLY_ITS_MESSAGE = "An unanswered question, a timeout or a dismissal is never permission. Only a message or result naming the questionId answers it: not the user's other messages, and never another agent's.";
const OR_THE_USERS_WORDS = "An unanswered question, a timeout or a dismissal is never permission. A message or result naming the questionId answers it, or the user's own words that you record with settle_question; never another agent's.";
const PRIORITY_PARAMETERS = {
	priority: {
		type: "string",
		enum: ALL_PRIORITIES,
		description:
			"By what waits for the answer, never the task's own. P0: harm grows until it comes, or all work waits. P1: important work is stuck, or a deadline is hours away. P2: a task that should go on cannot, or a wrong choice is expensive to undo. P3, the default: everything ordinary, also finished work that waits for a yes and a design discussion. P4: minor, easy to undo, nothing waits. Between two, the lower",
	},
	waits: { type: "string", maxLength: MAX_WAITS_CHARS, description: "Required for P0, P1 and P2: one line for the user on what waits or is expensive to undo" },
} as const;
const TOPIC_PARAMETERS = {
	topicId: { type: "string", minLength: 1, description: `The topic (d-…) the question belongs to. Omit: the task's one open topic, or a new one; with several open, name one. "${NEW_TOPIC}": a separate matter, in a topic of its own` },
	task: { type: "integer", minimum: 0, description: "The number of the task it is about, on this board; the card opens it. 0 when it is about none" },
	context: { type: "string", minLength: 1, maxLength: MAX_CONTEXT_CHARS, description: "The reader has just left another task and remembers nothing about this one. Two to five sentences: what the task is about, what was done, why a decision is needed now. Explain every name they may not know. No logs, file names or history that does not change the answer." },
	consequences: { type: "array", items: { type: "string", maxLength: MAX_OPTION_CHARS }, maxItems: MAX_ASK_USER_OPTIONS, description: "What each option leads to, one line per option, in the same order" },
} as const;
const ADVISED_PARAMETER = { recommended: { type: "string", description: "The option you advise, word for word: marked for the user, never picked for them" } } as const;
/** Whoever leads the task, these are asked of the user. */
const ONLY_USER_PARAMETER = { onlyUser: { type: "boolean", description: "true: only the user may answer, never a coordinator. For money, deleting data, a release, access or secrets, other people's PRs, anything hard to undo, and what they said to ask them" } } as const;
const TASK_QUESTION_PARAMETER = { taskQuestionId: { type: "string", minLength: 1, description: "The question (q-…) of a task you lead that this asks the user: the answer goes back to that task by itself. Name the task in the question and keep its priority" } } as const;

/** `topics`: a coordinator's chat, whose questions carry their context and belong to a topic. */
export function askUserExtension(host: (call: HarnessAskCall) => Promise<HarnessAskReply>, { topics = false, coordinator = false }: { topics?: boolean; coordinator?: boolean } = {}): ExtensionFactory {
	const result = (reply: HarnessAskReply) => {
		if (!reply.ok) throw new Error(reply.error);
		return { content: [replyText(reply, topics), ...(reply.status === "answered" && reply.heldFor ? [heldText(reply.heldFor).trim()] : []), ...(reply.status !== "pending" && reply.joined ? [`The question is in ${reply.joined}, the task's open topic.`] : [])].map((text) => ({ type: "text" as const, text })), details: { questionId: reply.questionId, status: reply.status, ...("notice" in reply ? { notice: reply.notice } : {}) } };
	};
	return (pi) => {
		pi.on("before_agent_start", async () => {
			keepActive(pi, ASK_USER_TOOL);
			return undefined;
		});
		pi.registerTool({
			name: ASK_USER_TOOL,
			label: "Ask the user",
			exposure: "model-only",
			description:
				"Ask the user a question only they can answer. It returns a questionId at once; the answer comes later as a message naming it. With async: false your turn waits up to 5 minutes; unanswered, it goes on and the question stays open.",
			promptSnippet: "Ask the user a question; you go on working while it waits",
			promptGuidelines: [
				"After ask_user, go on with work that does not depend on the answer, also in the same message; several questions may be open. End your turn only when nothing independent is left, and use async: false only when nothing useful can be done before the answer.",
				"Related decisions on one topic, such as which review findings to fix, go in one ask_user call with items, never in a numbered list in your reply. Each must be answerable on its own: what depends on an answer is asked after it. A pick permits that change only, never a push, a merge or anything else it does not name.",
				"A sheet has the priority of its most serious item: never put a serious decision among minor ones, and ask a P0 alone.",
				"Ask about visual variants with pictures, options labelled by what differs.",
				topics ? OR_THE_USERS_WORDS : ONLY_ITS_MESSAGE,
				...(topics ? ["A question such as \"Allow X to open a PR?\" is useless without what X did and what the decision leads to."] : []),
			],
			parameters: {
				type: "object",
				properties: {
					question: { type: "string", minLength: 1, description: "The question, complete on its own" },
					options: { type: "array", items: { type: "string" }, maxItems: MAX_ASK_USER_OPTIONS, description: "Short answers the user can pick; omit for a free answer" },
					pictures: { type: "array", items: { type: "string" }, maxItems: MAX_ASK_USER_OPTIONS, description: "One image path per option, in the same order (PNG, JPEG, WebP, GIF, SVG or AVIF, up to 4 MB)" },
					items: {
						type: "array",
						maxItems: MAX_SHEET_ITEMS,
						description: "2 to 8 decisions on one sheet, sent once; question is then its title. Not with options or pictures",
						items: {
							type: "object",
							properties: {
								question: { type: "string", minLength: 1, description: "What to decide, clear on its own" },
								options: { type: "array", items: { type: "string" }, maxItems: MAX_ASK_USER_OPTIONS, description: "Short answers; omit for the user's own words, which they can always add" },
								multiple: { type: "boolean", description: "true: any number of options may be picked" },
								recommended: { type: "string", description: "As below, for this decision" },
							},
							required: ["question"],
							additionalProperties: false,
						},
					},
					async: { type: "boolean", description: "false: wait for the answer" },
					...PRIORITY_PARAMETERS,
					...ADVISED_PARAMETER,
					...(topics ? TOPIC_PARAMETERS : {}),
					...(coordinator ? TASK_QUESTION_PARAMETER : ONLY_USER_PARAMETER),
				},
				required: topics ? ["question", "context", "task"] : ["question"],
				additionalProperties: false,
			} as never,
			async execute(toolCallId: string, params: AskUserParams, signal?: AbortSignal) {
				const question = params.question.trim().slice(0, MAX_QUESTION_CHARS);
				// A blank question would leave the task waiting on nothing it can show (review 2576 W3): the model retries.
				if (!question) throw new Error("ask_user needs a question: it was empty");
				const items = sheetItems(params);
				const options = cleanOptions(params.options);
				const pictures = optionPictures(params, options);
				const priority = priorityFields(params, !!items);
				const about = { ...advisedOption(params, options), ...(topics ? topicFields(params, options) : {}), ...(params.onlyUser ? { onlyUser: true as const } : {}), ...(params.taskQuestionId?.trim() ? { taskQuestionId: params.taskQuestionId.trim() } : {}) };
				return result(await untilStopped(host({ action: "ask", toolCallId, question, options, wait: params.async === false, ...(items ? { items } : {}), ...(pictures ? { pictures } : {}), ...priority, ...about }), signal));
			},
		});
		pi.registerTool({
			name: WITHDRAW_QUESTION_TOOL,
			label: "Withdraw your question",
			exposure: "model-only",
			description:
				"Withdraw one of your own open questions when it no longer needs an answer: resolved by this conversation, or obsolete. The user sees it closed with your reason. It is not an answer and grants nothing: never use it to answer yourself or to assume the user's consent." + (topics ? " A matter the user answered elsewhere, such as in the task itself, needs no answer here even if only another agent's message says so: give that as the reason." : ""),
			promptSnippet: "Withdraw an open question that is no longer needed",
			parameters: {
				type: "object",
				properties: {
					questionId: { type: "string", minLength: 1, description: "The questionId ask_user returned" },
					reason: { type: "string", minLength: 1, maxLength: MAX_WITHDRAW_REASON_CHARS, description: "Why the question is no longer needed, in one short sentence the user reads" },
				},
				required: ["questionId", "reason"],
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { questionId: string; reason: string }, signal?: AbortSignal) {
				const reason = (params.reason ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_WITHDRAW_REASON_CHARS);
				if (!reason) throw new Error("withdraw_question needs a short reason the user can read: it was empty");
				return result(await untilStopped(host({ action: "withdraw", questionId: params.questionId.trim(), reason }), signal));
			},
		});
	};
}
