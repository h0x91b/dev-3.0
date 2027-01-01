/**
 * The host's side of the agent's questions: records them, times the blocking waits and decides what the agent still has
 * to hear. The ledger's order is the only judge: whoever writes re-reads, and won only if the state holds their record.
 * `HarnessConversations` shows the questions, moves the card and delivers the notices.
 * decisions/2026/12/22/ask-user-async-by-default.md
 */
import { randomUUID } from "node:crypto";
import { ASK_USER_WAIT_MS, type HarnessAskCall, type HarnessAskReply } from "./ask-user";
import type { HarnessAnswerBy } from "../../shared/harness-conversation";
import type { HarnessEarlierAnswer } from "../../shared/harness-conversation";
import { aboutAnother, type PassReason, type QuestionHolder, type QuestionSource, sourceOfQuestion } from "./coordinated-questions";
import { threadOf } from "./discussions";
import { appendLedger, type LedgerRecord, readLedger } from "./ledger";
import { type AnswerChoice, composeAnswer, type EarlierChoice } from "./question-answer";
import { besideAnswer, confirmedAnswer } from "./passed-answer";
import { type LoadedPicture, pictureChanged, samePictures, storePictures } from "./question-pictures";
import { adoptLegacyQuestion, lostAnswers, MAX_ANSWER_CHARS, MAX_OPEN_QUESTIONS, newQuestionId, type QuestionNotice, type QuestionState, questionState, sessionHolds } from "./questions";
import { clearQueuedAnswer, readQueuedAnswer } from "./queued-answer";

/** Reading the computer's idle time never holds a wait's release for longer. */
const IDLE_READ_MS = 2_000;

export interface QuestionClock {
	now: () => number;
	/** Calls `run` in `ms`; returns the cancel. */
	schedule: (run: () => void, ms: number) => () => void;
}

export const realQuestionClock: QuestionClock = {
	now: () => Date.now(),
	schedule: (run, ms) => {
		const timer = setTimeout(run, ms);
		return () => clearTimeout(timer);
	},
};

export interface QuestionDeskDeps {
	clock: QuestionClock;
	/** Seconds since the last keyboard or mouse input, or null when unknown. */
	idleSeconds?: () => Promise<number | null>;
}

/** One conversation: `key` is its id, `dir` its folder. `expired`: a wait nothing here held gave up. */
export interface QuestionChat {
	key: string;
	dir: string;
	expired: () => void;
	/** A live wait gave up, and its call was told. */
	changed: () => void;
}

interface Wait {
	runId: string;
	resolve: (reply: HarnessAskReply) => void;
}

const sameItems = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const keyOf = (chat: string, id: string) => `${chat}\u0000${id}`;

export class QuestionDesk {
	private waits = new Map<string, Wait>();
	private timers = new Map<string, () => void>();
	/** Notices a call's reply carries, by conversation, until pi stored that reply or its run ended. */
	private replied = new Map<string, Map<string, string>>();

	constructor(private readonly deps: QuestionDeskDeps) {}

	private at(): string {
		return new Date(this.deps.clock.now()).toISOString();
	}

	/**
	 * The question is stored before the reply, so the id the agent gets is always one the user can answer. `topic`, in a
	 * coordinator's chat: the topic and task the call names, the topic the stored question goes into, `joined` when it took one itself, `refusal` when it cannot tell which.
	 */
	ask(chat: QuestionChat, runId: string, call: Extract<HarnessAskCall, { action: "ask" }>, pictures: LoadedPicture[] = [], topic?: { id?: string; task?: number; projectId: string; open: (questionId: string) => string; joined?: string; refusal?: string }, route: { coordinator?: Omit<QuestionHolder, "asked">; from?: QuestionSource } = {}): { reply: Promise<HarnessAskReply>; asked?: string; id?: string } {
		const records = readLedger(chat.dir);
		const { open } = questionState(records);
		// The same words about another task, or in another named topic, are another question.
		const sameSubject = (topicId = "") => !topic || ((!topic.id || topicId === topic.id) && threadOf(records, topicId)?.taskSeq === topic.task);
		// One passed on repeats only the same source; an ordinary one never one passed on about another task or board.
		const sameSource = (id: string) => {
			const from = sourceOfQuestion(records, id);
			return route.from ? from?.questionId === route.from.questionId : !from || !topic || !aboutAnother(from, topic.projectId, topic.task);
		};
		const same = open.find((each) => each.question === call.question && sameItems(each.items, call.items) && samePictures(records, each.id, pictures) && sameSubject(each.topicId) && sameSource(each.id));
		if (same) return { reply: Promise.resolve({ ok: true, status: "pending", questionId: same.id, repeated: true }) };
		if (topic?.refusal) return { reply: Promise.resolve({ ok: false, error: topic.refusal }) };
		if (open.length >= MAX_OPEN_QUESTIONS) {
			return { reply: Promise.resolve({ ok: false, error: `Not asked: ${open.length} of your questions already wait for the user (${open.map((each) => each.id).join(", ")}). Go on with what does not depend on them, or withdraw one that is no longer needed.` }) };
		}
		const id = newQuestionId(records, randomUUID);
		// Before the record: a question is never open without what it shows.
		const stored = storePictures(chat.dir, id, pictures);
		const deadline = call.wait ? new Date(this.deps.clock.now() + ASK_USER_WAIT_MS).toISOString() : undefined;
		// Only for a question that is really asked: a repeated or refused one opens no topic.
		const about = topic ? { topicId: topic.open(id), ...(call.context ? { context: call.context } : {}), ...(call.consequences ? { consequences: call.consequences } : {}), ...(call.recommended !== undefined ? { recommended: call.recommended } : {}) } : {};
		appendLedger(chat.dir, { type: "question-asked", runId, at: this.at(), id, toolCallId: call.toolCallId, question: call.question, options: call.options, ...(deadline ? { deadline } : {}), ...(call.items ? { items: call.items } : {}), ...(stored.length ? { pictures: stored } : {}), ...(call.priority ? { priority: call.priority } : {}), ...(call.waits ? { waits: call.waits } : {}), ...(!topic && call.recommended !== undefined ? { recommended: call.recommended } : {}), ...route, ...about });
		if (!deadline) return { reply: Promise.resolve({ ok: true, status: "pending", questionId: id, ...(route.coordinator ? { coordinator: route.coordinator.seq } : {}), ...(topic?.joined ? { joined: topic.joined } : {}) }), asked: call.question, id };
		const joined = topic?.joined;
		// However the wait ends, its reply names the topic the call did not.
		const reply = new Promise<HarnessAskReply>((resolve) => this.waits.set(keyOf(chat.key, id), { runId, resolve: joined ? (outcome) => resolve(outcome.ok ? { ...outcome, joined } : outcome) : resolve }));
		this.arm(chat, id, deadline);
		return { reply, asked: call.question, id };
	}

	/** The question's text once this closed it; null when it was settled already or never existed. */
	withdraw(chat: QuestionChat, id: string, reason: string): { reply: HarnessAskReply; closed?: string } {
		const before = questionState(this.read(chat));
		const open = before.open.find((each) => each.id === id);
		const settled = before.settled.find((each) => each.id === id);
		if (settled) return { reply: { ok: false, error: `Question ${id} no longer waits: it was already ${settled.outcome}.` } };
		if (!open) return { reply: { ok: false, error: `There is no open question ${id}. ${before.open.length ? `Open: ${before.open.map((each) => each.id).join(", ")}.` : "None is open."}` } };
		appendLedger(chat.dir, { type: "question-closed", at: this.at(), id, by: "agent", reason });
		const now = questionState(readLedger(chat.dir)).settled.find((each) => each.id === id);
		if (now?.outcome !== "withdrawn") {
			this.release(chat, id);
			return { reply: { ok: false, error: `Question ${id} no longer waits: it was already ${now?.outcome ?? "settled"}.` } };
		}
		this.disarm(chat.key, id);
		this.take(chat.key, id)?.resolve({ ok: true, status: "withdrawn", questionId: id });
		return { reply: { ok: true, status: "withdrawn", questionId: id }, closed: open.question };
	}

	/** The user's answer; the question's text when this one counts, null when the question no longer waits. `fromTask`: given on the task's own card, so that task has it. */
	answer(chat: QuestionChat, id: string, choice: AnswerChoice | EarlierChoice, fromTask = false): string | null {
		const records = this.read(chat);
		const open = questionState(records).open.find((each) => each.id === id);
		if (!open) return null;
		const earlier = open.passed?.earlier;
		if ("earlier" in choice && !earlier) throw new Error("There is no earlier answer to this question");
		const { text, ...picked }: ReturnType<typeof composeAnswer> = "earlier" in choice ? { text: confirmedAnswer(earlier!, choice.text?.trim() ?? "") } : composeAnswer(open, choice, (index) => pictureChanged(chat.dir, records, id, index));
		if (text.length > MAX_ANSWER_CHARS) throw new Error(`An answer is limited to ${MAX_ANSWER_CHARS} characters`);
		const at = this.at();
		const beside = fromTask ? {} : besideAnswer(records, { id, at, answer: text, topicId: open.topicId });
		return this.settle(chat, id, (notice) => ({ type: "question-answered", at, id, text, notice, ...picked, ...beside })) ? open.question : null;
	}

	/** An answer that came through the task's coordinator; the question's text when this one counts. */
	answerThrough(chat: QuestionChat, id: string, text: string, by: HarnessAnswerBy): string | null {
		const open = questionState(this.read(chat)).open.find((each) => each.id === id);
		if (!open) return null;
		return this.settle(chat, id, (notice) => ({ type: "question-answered", at: this.at(), id, text: text.slice(0, MAX_ANSWER_CHARS), notice, by })) ? open.question : null;
	}

	/** The coordinator put the question to the user as its own question `asked`. */
	front(chat: QuestionChat, id: string, asked: string): void {
		appendLedger(chat.dir, { type: "question-fronted", at: this.at(), id, asked });
	}

	/** The user is asked from here on; the question's text, or null when the coordinator did not have it. */
	pass(chat: QuestionChat, id: string, why: PassReason, earlier?: HarnessEarlierAnswer): string | null {
		const open = questionState(this.read(chat)).open.find((each) => each.id === id);
		if (!open?.coordinator) return null;
		appendLedger(chat.dir, { type: "question-passed", at: this.at(), id, why, ...(earlier ? { earlier } : {}) });
		return open.question;
	}

	/**
	 * The agent records what the user decided in their own words; the question's text when this counts. No notice reaches
	 * the agent: a waiting call gets it as its result, otherwise it is marked told.
	 */
	settleFromChat(chat: QuestionChat, id: string, text: string, quotedFrom?: string): string | null {
		const records = this.read(chat);
		const open = questionState(records).open.find((each) => each.id === id);
		if (!open) return null;
		const at = this.at();
		const beside = besideAnswer(records, { id, at, answer: text, topicId: open.topicId, quotedFrom });
		const waited = this.waits.has(keyOf(chat.key, id));
		let told = "";
		const settled = this.settle(chat, id, (notice) => ({ type: "question-answered", at, id, text, notice: (told = notice), fromChat: true, ...beside, ...(quotedFrom ? { quotedFrom } : {}) }));
		if (!settled) return null;
		if (!waited) appendLedger(chat.dir, { type: "question-told", at: this.at(), notice: told });
		return open.question;
	}

	/** The user closes the question unanswered; its text when this did it. */
	dismiss(chat: QuestionChat, id: string): string | null {
		const open = questionState(this.read(chat)).open.find((each) => each.id === id);
		if (!open) return null;
		return this.settle(chat, id, (notice) => ({ type: "question-closed", at: this.at(), id, by: "user", notice })) ? open.question : null;
	}

	private settle(chat: QuestionChat, id: string, record: (notice: string) => LedgerRecord): boolean {
		const notice = randomUUID();
		appendLedger(chat.dir, record(notice));
		this.disarm(chat.key, id);
		const won = questionState(readLedger(chat.dir)).notices.some((each) => each.notice === notice);
		// Lost to another dev3's record or to the timeout's: the wait hears what the ledger says, whichever it is.
		this.release(chat, id);
		return won;
	}

	/** Hands a live wait what the ledger says became of its question; the reply carries the notice. */
	private release(chat: QuestionChat, id: string, idleSeconds?: number | null): boolean {
		const wait = this.waits.get(keyOf(chat.key, id));
		if (!wait) return false;
		const state = questionState(readLedger(chat.dir));
		const notice = state.notices.find((each) => each.id === id);
		if (!notice) {
			const settled = state.settled.find((each) => each.id === id);
			if (settled?.outcome !== "withdrawn") return false;
			this.take(chat.key, id)?.resolve({ ok: true, status: "withdrawn", questionId: id });
			return true;
		}
		this.take(chat.key, id);
		this.carry(chat.key, notice.notice, wait.runId);
		const about = { ok: true as const, questionId: id, notice: notice.notice };
		if (notice.kind === "answered") wait.resolve({ ...about, status: "answered", answer: notice.answer ?? "", ...(notice.by ? { by: notice.by } : {}), ...(notice.heldFor ? { heldFor: notice.heldFor } : {}) });
		else if (notice.kind === "dismissed") wait.resolve({ ...about, status: "dismissed" });
		else wait.resolve({ ...about, status: "timeout", ...(typeof idleSeconds === "number" ? { idleSeconds } : {}) });
		return true;
	}

	private take(chat: string, id: string): Wait | undefined {
		const key = keyOf(chat, id);
		const wait = this.waits.get(key);
		this.waits.delete(key);
		return wait;
	}

	private carry(chat: string, notice: string, runId: string): void {
		const carried = this.replied.get(chat) ?? new Map<string, string>();
		carried.set(notice, runId);
		this.replied.set(chat, carried);
	}

	private arm(chat: QuestionChat, id: string, deadline: string): void {
		const key = keyOf(chat.key, id);
		if (this.timers.has(key)) return;
		const left = Math.max(0, Date.parse(deadline) - this.deps.clock.now());
		this.timers.set(key, this.deps.clock.schedule(() => {
			this.timers.delete(key);
			// A timer may fire a little early: never a timeout before its time.
			if (this.deps.clock.now() < Date.parse(deadline)) this.arm(chat, id, deadline);
			else void this.expire(chat, id);
		}, left));
	}

	private disarm(chat: string, id: string): void {
		const key = keyOf(chat, id);
		this.timers.get(key)?.();
		this.timers.delete(key);
	}

	/** Writes the one timeout record and returns its notice; null when the question no longer waits, or something settled it first. */
	private recordTimeout(chat: QuestionChat, id: string): string | null {
		if (!questionState(readLedger(chat.dir)).open.find((each) => each.id === id)?.deadline) return null;
		const notice = randomUUID();
		appendLedger(chat.dir, { type: "question-timeout", at: this.at(), id, notice });
		return questionState(readLedger(chat.dir)).notices.some((each) => each.notice === notice) ? notice : null;
	}

	private async expire(chat: QuestionChat, id: string): Promise<void> {
		// Read before the record: an answer that comes meanwhile, from any dev3, still ends the wait as an answer.
		const idleSeconds = this.deps.idleSeconds && this.waits.has(keyOf(chat.key, id)) ? await this.idleSeconds() : null;
		const live = this.waits.get(keyOf(chat.key, id));
		let notice: string | null;
		try {
			notice = this.recordTimeout(chat, id);
		} catch {
			// A full disk must not hold the turn: it is told anyway, and the question stays open.
			this.take(chat.key, id)?.resolve({ ok: true, status: "timeout", questionId: id, notice: randomUUID() });
			return;
		}
		if (!live) {
			if (notice) chat.expired();
			return;
		}
		if (!notice) {
			this.release(chat, id, idleSeconds);
			return;
		}
		// By this record's own notice, never looked up again: an answer from here on goes as a message of its own.
		this.take(chat.key, id);
		this.carry(chat.key, notice, live.runId);
		chat.changed();
		live.resolve({ ok: true, status: "timeout", questionId: id, notice, ...(idleSeconds !== null ? { idleSeconds } : {}) });
	}

	async idleSeconds(): Promise<number | null> {
		if (!this.deps.idleSeconds) return null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), IDLE_READ_MS)));
		return Promise.race([this.deps.idleSeconds().catch(() => null), late]).finally(() => clearTimeout(timer));
	}

	/** pi stored the result that carried `notice`: it is never sent again. False when none of ours did. */
	stored(chat: QuestionChat, notice: string): boolean {
		if (!this.replied.get(chat.key)?.has(notice)) return false;
		appendLedger(chat.dir, { type: "question-told", at: this.at(), notice });
		this.replied.get(chat.key)?.delete(notice);
		return true;
	}

	/** Whether a blocking question of `runId` waits now. */
	waiting(chat: string, runId: string): boolean {
		for (const [key, wait] of this.waits) if (key.startsWith(`${chat}\u0000`) && wait.runId === runId) return true;
		return false;
	}

	/** The run ended. `over`: it was stopped, so no timeout is due; a crash keeps the deadline for whatever runs next. */
	endRun(chat: QuestionChat, runId: string, over: boolean): void {
		for (const [key, wait] of [...this.waits]) {
			if (!key.startsWith(`${chat.key}\u0000`) || wait.runId !== runId) continue;
			this.waits.delete(key);
			const id = key.slice(chat.key.length + 1);
			wait.resolve({ ok: false, error: "The turn ended" });
			if (!over) continue;
			this.disarm(chat.key, id);
			appendLedger(chat.dir, { type: "question-wait-over", at: this.at(), id });
		}
		const carried = this.replied.get(chat.key);
		for (const [notice, owner] of carried ?? []) if (owner === runId) carried?.delete(notice);
	}

	/** The conversation starts over: nothing of the old one waits or fires. */
	forget(chat: string): void {
		for (const [key, cancel] of [...this.timers]) {
			if (!key.startsWith(`${chat}\u0000`)) continue;
			cancel();
			this.timers.delete(key);
		}
		this.replied.delete(chat);
	}

	/**
	 * Puts right what a dead or older dev3 left behind; only with no turn running anywhere. An answer kept in a file
	 * becomes a record, one a crashed run lost goes again, and a deadline either has time left or is over, once.
	 */
	reconcile(chat: QuestionChat, sessionFile: string | null): void {
		let records = this.read(chat);
		const kept = readQueuedAnswer(chat.dir);
		if (kept) {
			const open = questionState(records).open.find((each) => each.toolCallId === kept.toolCallId);
			if (open) appendLedger(chat.dir, { type: "question-answered", at: this.at(), id: open.id, text: kept.text.slice(0, MAX_ANSWER_CHARS), notice: randomUUID() });
			clearQueuedAnswer(chat.dir);
			records = readLedger(chat.dir);
		}
		for (const id of lostAnswers(records, sessionFile)) appendLedger(chat.dir, { type: "question-notice", at: this.at(), id, notice: randomUUID() });
		for (const open of questionState(records).open) {
			if (!open.deadline) continue;
			if (this.deps.clock.now() < Date.parse(open.deadline)) this.arm(chat, open.id, open.deadline);
			else {
				this.disarm(chat.key, open.id);
				this.recordTimeout(chat, open.id);
			}
		}
	}

	/** What the agent has not heard and no reply carries now, oldest first. */
	outstanding(chat: QuestionChat, sessionFile: () => string | null): QuestionNotice[] {
		const carried = this.replied.get(chat.key);
		return questionState(readLedger(chat.dir)).notices.filter((notice) => {
			if (carried?.has(notice.notice)) return false;
			if (!notice.waited || !sessionHolds(sessionFile(), notice.notice)) return true;
			// dev3 died between pi storing the waiting call's result and noting it.
			appendLedger(chat.dir, { type: "question-told", at: this.at(), notice: notice.notice });
			return false;
		});
	}

	state(dir: string): QuestionState {
		return questionState(readLedger(dir));
	}

	private read(chat: QuestionChat): readonly LedgerRecord[] {
		return adoptLegacyQuestion(chat.dir, readLedger(chat.dir));
	}
}
