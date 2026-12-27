/**
 * Inline task buttons (`decisions/2026/12/22/inline-task-message-button.md`): the agent's tool call stores an exact
 * message bound to one recipient as it is now. The user's click sends it, once, as the user's own message: to a dev3
 * conversation, or typed into the task's terminal once its input is free.
 */
import { randomUUID } from "node:crypto";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { MAX_OFFER_CHARS, MAX_OFFER_LINES, MAX_OFFERS_PER_TURN, type MessageOfferState, type MessageOfferView, OFFER_MAX_AGE_MS, type OfferNotSentReason, type OfferWaitReason } from "../../shared/message-offers";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { formatTaskRefFor } from "../../shared/task-refs";
import type { Project, Task } from "../../shared/types";
import { offerCardKey, type WaitingCard } from "../../shared/waiting-cards";
import { ACTIVE_STATUSES, getTaskTitle } from "../../shared/types";
import { visibleApprovalText } from "../../shared/visible-text";
import { resolveTaskAcrossProjects, resolveTaskFromParams, parseSeqRef, withQualifiedTaskRef } from "../cli-socket/task-resolution";
import { CLAUDE_WITHIN_TURN, type ClaudeInboxState } from "../../shared/claude-inbox";
import { claudeInboxTarget, deliverToClaude, recordClaudeInboxAcks } from "../claude-inbox";
import * as data from "../data";
import type { HarnessOfferCall, HarnessOfferReply } from "../harness/offer-tool";
import { createLogger } from "../logger";
import { DEV3_HOME } from "../paths";
import { liveStorage } from "../project-storage-live";
import { deliverHarnessOffer } from "../rpc-handlers/harness-conversation";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import { restartGate } from "../restart-gate";
import { agentName, bindTarget, checkTarget, type OfferCheck, taskBlock, terminalRoute } from "./recipient";
import { type AttemptResult, claimAttempt, isOfferId, isPutAway, lastAttempt, type OfferTarget, putAway, readOffer, recentOffers, type StoredOffer, writeOffer, writeResult } from "./store";
import { awaitSubmission } from "./submissions";
import { canTypeIntoTerminals, typeIntoTerminal } from "./terminal";

const log = createLogger("message-offers");

const QUESTION_CHARS = 300;

/** How long a clicked message waits for a free input, and how often it looks. */
export const OFFER_WAIT_MS = 10 * 60_000;
export const OFFER_RETRY_MS = 2_000;
const WAITS: ReadonlySet<OfferNotSentReason> = new Set<OfferWaitReason>(["busy", "prompt", "draft", "scrolled"]);

/** Clicked offers nothing was typed of yet. In memory: a wait that a restart cut reads as unknown and never goes twice. */
const waiting = new Map<string, OfferWaitReason>();

/** The conversation whose transcript shows the card. */
export interface OfferSource {
	projectId: string;
	/** The conversation key, as the harness RPCs name it. */
	taskId: string;
}

async function offersDir(source: OfferSource): Promise<string> {
	return harnessTaskDataDir(DEV3_HOME, liveStorage(await data.getProject(source.projectId)), source.taskId);
}

/** One turn's `offer_task_message` calls: they share the turn's limit. */
export function offerHost(source: OfferSource): { call: (call: HarnessOfferCall) => Promise<HarnessOfferReply> } {
	let made = 0;
	return {
		async call(call) {
			if (made >= MAX_OFFERS_PER_TURN) return { ok: false, error: `At most ${MAX_OFFERS_PER_TURN} offers a turn` };
			made++;
			try {
				return await createOffer(source, call);
			} catch (error) {
				made--;
				return { ok: false, error: error instanceof Error ? error.message : String(error) };
			}
		},
	};
}

/** The text exactly as it is sent, or a sentence for the model. Nothing in it may hide from the reader or run as a command. */
function offerText(value: unknown): string {
	const text = typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
	if (!text) throw new Error("`message` is empty");
	if (text.length > MAX_OFFER_CHARS || text.split("\n").length > MAX_OFFER_LINES) throw new Error(`\`message\` must fit the card: at most ${MAX_OFFER_CHARS} characters and ${MAX_OFFER_LINES} lines`);
	if (visibleApprovalText(text) !== text) throw new Error("`message` has invisible characters, long blank gaps or text-direction marks: the user must see all of it");
	if (/^[/!#]/.test(text)) throw new Error("`message` may not start with /, ! or #: the recipient could run it as a command");
	return text;
}

/** `seq:N` is this board's; another board needs `seq:<project>/N` or a task id. More than one match throws. */
async function findRecipient(source: OfferSource, ref: unknown): Promise<{ project: Project; task: Task }> {
	if (typeof ref !== "string" || !ref.trim()) throw new Error("`task` names no task");
	const taskId = ref.trim();
	const seq = parseSeqRef(taskId);
	if (seq) return resolveTaskFromParams(await withQualifiedTaskRef({ taskId, projectId: source.projectId }));
	const found = await resolveTaskAcrossProjects(taskId);
	if (!found) throw new Error(`No task ${taskId}`);
	return found;
}

const BLOCKED: Record<NonNullable<ReturnType<typeof taskBlock>>, string> = {
	gone: "no longer exists", closed: "is closed", "not-started": "has not started", hibernated: "is hibernated: it must be woken first", stopping: "is stopping",
	"harness-off": "takes no messages while dev3 Agent is off", "chat-gone": "no longer has that conversation", "approval-open": "waits for the user's Run or Don't run, which only its own card can decide",
	"source-closed": "is closed",
};

async function createOffer(source: OfferSource, call: HarnessOfferCall): Promise<HarnessOfferReply> {
	const text = offerText(call.message);
	const { project, task } = await findRecipient(source, call.task);
	const name = formatTaskRefFor(task.seq, project.id, source.projectId);
	if (task.id === harnessOwnerTaskId(source.taskId)) throw new Error("That is this very task: ask the user here instead");
	const block = taskBlock(task);
	if (block) throw new Error(`${name} ${BLOCKED[block]}`);
	const target = await bindTarget(project.id, task, typeof call.agent === "string" && call.agent.trim() ? call.agent.trim() : undefined);
	const check = await checkTarget(task, target);
	if (target.kind === "terminal" && check.verdict.kind === "blocked" && check.verdict.reason === "approval-open") throw new Error(`${name} shows a prompt in its terminal, and a message cannot answer it: call show_permission_requests, or ask the user to open that task`);
	if (check.verdict.kind === "blocked") throw new Error(`${name} ${BLOCKED[check.verdict.reason]}`);
	if (check.verdict.kind === "changed") throw new Error(`${name} moved on just now: look at it again`);
	const answers = typeof call.answers === "string" && call.answers ? call.answers : undefined;
	const asked = check.questions.map((question) => `${question.id} (${JSON.stringify(clip(question.text))})`).join(", ");
	if (answers && !check.questions.some((question) => question.id === answers)) throw new Error(`${name} has no waiting question ${answers}${asked ? `; it waits on ${asked}` : ""}`);
	const offer: StoredOffer = {
		version: 1, id: randomUUID(), at: new Date().toISOString(),
		source: { projectId: source.projectId, conversationId: source.taskId },
		text, ...(answers ? { answers } : {}), target,
	};
	writeOffer(await offersDir(source), offer);
	announce(source, offer.id);
	const route = target.kind === "terminal" ? terminalRoute(task) : null;
	if (route === "manual") {
		return { ok: true, offerId: offer.id, text: `${name} runs its agent in a terminal dev3 cannot send to on this system. The user now sees this text with a button that only copies it: they open that task, paste and send it themselves. You will not hear whether they do.` };
	}
	if (route === "typed") {
		return { ok: true, offerId: offer.id, text: `The user now sees a button that sends this text to ${name}, whose agent runs in a terminal: on their click dev3 types it there as their own words, once the input is empty, and presses Enter. Nothing is sent yet, and you will not hear whether they click it or whether the agent took it.` };
	}
	const open = asked && !answers ? ` It waits on question ${asked}: this message leaves that open. To answer it, make a new offer with \`answers\`.` : "";
	return { ok: true, offerId: offer.id, text: `The user now sees a button that sends this text to ${name}. Nothing is sent yet, and you will not hear whether they click it.${open}` };
}

const clip = (text: string) => (text.length > QUESTION_CHARS ? `${text.slice(0, QUESTION_CHARS)}…` : text);

interface Loaded {
	dir: string;
	offer: StoredOffer;
	project: Project | null;
	task: Task | null;
}

async function load(source: OfferSource, offerId: string): Promise<Loaded> {
	const dir = await offersDir(source);
	const offer = isOfferId(offerId) ? readOffer(dir, offerId) : null;
	if (!offer || offer.source.projectId !== source.projectId || offer.source.conversationId !== source.taskId) throw new Error("This offer does not belong to this conversation");
	try {
		const project = await data.getProject(offer.target.projectId);
		return { dir, offer, project, task: await data.getTask(project, offer.target.taskId) };
	} catch {
		return { dir, offer, project: null, task: null };
	}
}

/** Whether the offer may be sent right now, from the recipient and the source as they are. */
async function check(source: OfferSource, { offer, task }: Loaded): Promise<OfferCheck> {
	const none = { questions: [], working: false };
	if (!task) return { ...none, verdict: { kind: "blocked", reason: "gone" } };
	if (Date.now() - Date.parse(offer.at) > OFFER_MAX_AGE_MS) return { ...none, verdict: { kind: "changed", reason: "old" } };
	const own = await data.getProject(source.projectId).then((project) => data.getTask(project, harnessOwnerTaskId(source.taskId))).catch(() => null);
	if (!own || !ACTIVE_STATUSES.includes(own.status)) return { ...none, verdict: { kind: "blocked", reason: "source-closed" } };
	return checkTarget(task, offer.target);
}

export async function viewOffer(source: OfferSource, offerId: string): Promise<MessageOfferView> {
	const loaded = await load(source, offerId);
	const { dir, offer, project, task } = loaded;
	const last = lastAttempt(dir, offer.id)?.result;
	const wait = last?.kind === "sending" ? waiting.get(offer.id) : undefined;
	const settled: MessageOfferState | null = wait ? { kind: "waiting", reason: wait } : !last || last.kind === "not-sent" ? null : last.kind === "queued" && !stillQueued(loaded) ? { kind: "unknown" } : last;
	const now = settled ? null : await check(source, loaded);
	const question = now?.questions.find((entry) => entry.id === offer.answers) ?? now?.questions[0];
	const agent = task ? agentName(task, offer.target) : null;
	const state = settled ?? now!.verdict;
	return {
		id: offer.id,
		text: offer.text,
		at: offer.at,
		recipient: {
			projectId: offer.target.projectId,
			projectName: visibleApprovalText(project?.name ?? ""),
			taskId: offer.target.taskId,
			conversationId: offer.target.kind === "chat" ? offer.target.conversationId : offer.target.taskId,
			seq: task?.seq ?? 0,
			variantIndex: task?.variantIndex ?? null,
			title: visibleApprovalText(task ? getTaskTitle(task) : "").replace(/\s+/g, " "),
			agent: agent && visibleApprovalText(agent),
			...(offer.target.kind === "terminal" ? { terminal: task ? terminalRoute(task) : ("manual" as const) } : {}),
		},
		state,
		...(question ? { question: { text: clip(visibleApprovalText(question.text)), answers: question.id === offer.answers } } : {}),
		...(now?.working && now.verdict.kind === "ready" ? { working: true as const } : {}),
		...(last?.kind === "not-sent" ? { notSent: { reason: last.reason === "restart" && !(state.kind === "ready" && restartGate.refusesTurns()) ? "restarted" : last.reason, ...(last.detail ? { detail: visibleApprovalText(last.detail) } : {}) } } : {}),
	};
}

/** The offers the user could still send and did not put away, with when each was made. */
export async function waitingOffers(source: OfferSource): Promise<{ card: WaitingCard; at: string }[]> {
	const dir = await offersDir(source);
	const open = recentOffers(dir, Date.now() - OFFER_MAX_AGE_MS).filter(({ id }) => !isPutAway(dir, id));
	const found = await Promise.all(open.map(async ({ id, at }) => {
		const { state, recipient } = await viewOffer(source, id);
		if (state.kind !== "ready") return [];
		const { projectId, taskId, seq, variantIndex, title } = recipient;
		return [{ at, card: { kind: "offer" as const, key: offerCardKey(id), entryId: null, cardId: id, since: at, task: { projectId, taskId, seq, variantIndex, title } } }];
	}));
	return found.flat();
}

export async function putAwayOffer(source: OfferSource, offerId: string): Promise<void> {
	const { dir, offer } = await load(source, offerId);
	putAway(dir, offer.id);
	announce(source, offer.id);
}

/**
 * The user's click. The exclusive claim is what makes it go once: a double click, a second window or a reload finds
 * the claim and only reads the outcome. A new attempt exists only after one that provably sent nothing. An offer for a
 * terminal dev3 may not type into is never claimed or sent, whoever asks. Returns early when the text has to wait.
 */
export async function sendOffer(source: OfferSource, offerId: string): Promise<MessageOfferView> {
	const loaded = await load(source, offerId);
	const { dir, offer } = loaded;
	const { target } = offer;
	if (target.kind === "terminal" && loaded.task && terminalRoute(loaded.task) === "manual") return viewOffer(source, offerId);
	const last = lastAttempt(dir, offer.id);
	if (last && last.result.kind !== "not-sent") return viewOffer(source, offerId);
	if ((await check(source, loaded)).verdict.kind !== "ready") return viewOffer(source, offerId);
	const n = (last?.n ?? 0) + 1;
	if (!claimAttempt(dir, offer.id, n)) return viewOffer(source, offerId);
	announce(source, offer.id);
	await new Promise<void>((resolve, reject) => {
		const outcome = target.kind === "chat" ? toChat(offer, target) : toTerminal(source, offer, target, n, resolve);
		void settle(source, offer.id, dir, n, outcome).then(resolve, reject);
	});
	return viewOffer(source, offerId);
}

async function settle(source: OfferSource, offerId: string, dir: string, n: number, outcome: Promise<AttemptResult | null>): Promise<void> {
	let result: AttemptResult | null;
	try {
		result = await outcome;
	} catch (error) {
		log.warn("Could not tell whether an inline task button's message went", { offerId, error: String(error) });
		result = { kind: "unknown" };
	}
	// A report the session made meanwhile knows better than a wait that ran out.
	if (result && lastAttempt(dir, offerId)?.result.kind === "sending") await writeResult(dir, offerId, n, result);
	waiting.delete(offerId);
	announce(source, offerId);
}

/** Kept on disk while a message is on its way to a Claude session, so its outcome finds this attempt. */
interface OfferReceipt {
	kind: "offer";
	source: OfferSource;
	offerId: string;
	n: number;
}

/**
 * Typed, for a Claude with dev3's mod too: its auto mode takes typed text as the user's word and the mod's as nobody's.
 * `parked` is called once the text has to wait. Only a look that provably typed nothing is ever repeated.
 */
async function toTerminal(source: OfferSource, offer: StoredOffer, target: Extract<OfferTarget, { kind: "terminal" }>, n: number, parked: () => void): Promise<AttemptResult | null> {
	const until = Date.now() + OFFER_WAIT_MS;
	for (;;) {
		const { task } = await load(source, offer.id);
		if (!task) return { kind: "not-sent", reason: "changed" };
		if (!canTypeIntoTerminals()) {
			const direct = claudeInboxTarget(task);
			return direct ? toClaude(source, offer, direct, n) : { kind: "not-sent", reason: "terminal" };
		}
		const working = task.status === "in-progress";
		const stopListening = awaitSubmission({
			taskId: task.id, sessionId: target.context.sessionId ?? null, text: offer.text,
			submitted: () => void recordTyped(source, offer.id, n, working).catch((error) => log.warn("Could not record a confirmed message", { offerId: offer.id, error: String(error) })),
		});
		const typed = await typeIntoTerminal({ task, text: offer.text, bound: target.context.agent ?? null, refusal: () => refusal(source, offer) });
		if (typed.kind === "typed") return { kind: "typed", at: new Date().toISOString() };
		if (typed.kind === "unsubmitted") return { kind: "unknown", unsubmitted: true };
		if (typed.kind === "unknown") return { kind: "unknown" };
		stopListening();
		if (!WAITS.has(typed.reason) || Date.now() >= until) return typed;
		const reason = typed.reason as OfferWaitReason;
		if (waiting.get(offer.id) !== reason) {
			waiting.set(offer.id, reason);
			announce(source, offer.id);
		}
		parked();
		await new Promise((resolve) => setTimeout(resolve, OFFER_RETRY_MS));
	}
}

/**
 * Why the text may not leave now, or null. One that already waits outlives the end of the agent's turn, which is no news
 * to the user who clicked; another agent or conversation still ends it.
 */
async function refusal(source: OfferSource, offer: StoredOffer): Promise<OfferNotSentReason | null> {
	const { verdict } = await check(source, await load(source, offer.id));
	if (verdict.kind === "ready") return null;
	if (verdict.kind === "blocked" && verdict.reason === "approval-open") return "prompt";
	return verdict.kind === "changed" && verdict.reason === "status" && waiting.has(offer.id) ? null : "changed";
}

/**
 * The agent's prompt-submit hook reported the text. It fires at the Enter: a working agent has it in its queue then and
 * reads it later, so this never says "read".
 */
async function recordTyped(source: OfferSource, offerId: string, n: number, working: boolean): Promise<void> {
	const dir = await offersDir(source);
	const last = lastAttempt(dir, offerId);
	if (last?.n !== n || last.result.kind === "sent" || last.result.kind === "not-sent") return;
	await writeResult(dir, offerId, n, { kind: "sent", mode: working ? "steered" : "started", at: new Date().toISOString() });
	announce(source, offerId);
}

/** Null when the session itself reported the outcome (`recordOfferAck`). */
async function toClaude(source: OfferSource, offer: StoredOffer, target: NonNullable<ReturnType<typeof claudeInboxTarget>>, n: number): Promise<AttemptResult | null> {
	const owner: OfferReceipt = { kind: "offer", source, offerId: offer.id, n };
	switch (await deliverToClaude({ target, origin: "user", text: offer.text, owner, stillWanted: async () => (await refusal(source, offer)) === null })) {
		case "acked": return null;
		case "missed": return { kind: "not-sent", reason: "unreached" };
		case "withdrawn": return { kind: "not-sent", reason: "changed" };
		case "silent": return { kind: "unknown" };
	}
}

recordClaudeInboxAcks("offer", (owner, state, detail) => recordOfferAck(owner as OfferReceipt, state, detail));

/** What the terminal's agent says became of an offer's text. A settled outcome never changes. */
async function recordOfferAck(receipt: OfferReceipt, state: ClaudeInboxState, detail?: string): Promise<void> {
	if (receipt.kind !== "offer" || !isOfferId(receipt.offerId)) return;
	const { source, offerId, n } = receipt;
	const dir = await offersDir(source);
	const last = lastAttempt(dir, offerId);
	if (last?.n !== n || last.result.kind === "sent" || last.result.kind === "not-sent") return;
	const at = new Date().toISOString();
	const results: Record<ClaudeInboxState, AttemptResult> = {
		queued: { kind: "queued", at, ...(detail === CLAUDE_WITHIN_TURN ? { after: "step" as const } : {}) },
		started: { kind: "sent", mode: "started", at, ...(last.result.kind === "queued" || detail === CLAUDE_WITHIN_TURN ? { read: true as const } : {}) },
		dropped: { kind: "not-sent", reason: "dropped" },
		refused: { kind: "not-sent", reason: "changed" },
		altered: { kind: "unknown" },
		failed: { kind: "unknown" },
	};
	if (detail) log.info("A Claude session reported on a sent message", { offerId, state, detail });
	await writeResult(dir, offerId, n, results[state]);
	announce(source, offerId);
}

/** Whether the session that queued the text still runs. Once it is gone, nobody will say what became of it. */
function stillQueued({ offer, task }: Loaded): boolean {
	if (!task || offer.target.kind !== "terminal") return false;
	return !taskBlock(task) && claudeInboxTarget(task)?.sessionId === offer.target.context.sessionId;
}

function announce(source: OfferSource, offerId: string): void {
	getPushMessage()?.("messageOfferChanged", { projectId: source.projectId, taskId: source.taskId, offerId });
}

async function toChat(offer: StoredOffer, { projectId, conversationId, context }: Extract<OfferTarget, { kind: "chat" }>): Promise<AttemptResult> {
	const outcome = await deliverHarnessOffer({ projectId, taskId: conversationId }, offer.text, context, offer.answers);
	if (outcome.sent) return { kind: "sent", mode: outcome.mode, at: new Date().toISOString() };
	return { kind: "not-sent", reason: outcome.reason === "approval" ? "blocked" : outcome.reason, ...(outcome.detail ? { detail: outcome.detail } : {}) };
}
