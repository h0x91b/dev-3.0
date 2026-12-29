/**
 * The agent's `ask_user` questions, read from the ledger. Every question, answer, timeout and dismissal is one appended
 * record, and the first record that settles a question wins: that one rule decides an answer against a timeout, a second
 * click and another dev3 process. What the agent must hear is a notice with an id of its own. It is told once: by the
 * waiting call's result, by an inbox message, or by the note at a run's start.
 * decisions/2026/12/22/ask-user-async-by-default.md
 */
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import type { HarnessAnswerBy, HarnessQuestion, HarnessQuestionPick, HarnessSettledQuestion } from "../../shared/harness-conversation";
import { timeoutText } from "./ask-user";
import { answeredBy, heldText } from "./coordinated-questions";
import { topicResolver } from "./discussions";
import { inboxLedgerState } from "./inbox";
import { appendLedger, currentConversation, latestRun, type LedgerRecord, legacyQuestion, legacySettledQuestions, readLedger } from "./ledger";
import { ledgerCursor } from "./ledger-cursor";

/** Open at once in one conversation: past it the agent is told to work with what it has. */
export const MAX_OPEN_QUESTIONS = 8;
/** Room for the notice's own words inside the inbox's traffic limit. */
export const MAX_ANSWER_CHARS = 90_000;
const QUOTED_QUESTION_CHARS = 300;

/** The task that asked still has to get this held answer. */
export const handOverOwed = ({ held, handedOver }: Pick<HarnessSettledQuestion, "held" | "handedOver">): boolean => !!held && !handedOver;

export type QuestionNoticeKind = "answered" | "timeout" | "dismissed";

export interface QuestionNotice {
	/** Its id: the inbox message's when it goes as one. */
	notice: string;
	kind: QuestionNoticeKind;
	id: string;
	toolCallId: string;
	question: string;
	answer?: string;
	by?: HarnessAnswerBy;
	/** The task's question whose answer this is, which that task has not got yet. */
	heldFor?: string;
	/** The question held a turn: its call's stored result may have carried this already. */
	waited: boolean;
}

export interface OpenQuestion extends HarnessQuestion {
	/** When a blocking wait gives up; absent once it did, or for a question nothing waits on. */
	deadline?: string;
}

/** Shared between callers: read only. */
export interface QuestionState {
	/** Oldest first. */
	readonly open: readonly OpenQuestion[];
	readonly settled: readonly HarnessSettledQuestion[];
	/** What the agent has not been told. */
	readonly notices: readonly QuestionNotice[];
}

interface Entry extends OpenQuestion {
	/** From a `question-asked` record; a second one for the same id changes nothing. */
	recorded?: true;
	/** Of a coordinator's question: the task's question it is about. */
	askedFor?: string;
	waited: boolean;
	timeout?: { notice: string };
	settled?: { outcome: HarnessSettledQuestion["outcome"]; at: string; answer?: string; reason?: string; notice?: string; picks?: HarnessQuestionPick[]; option?: number; terminalOf?: number; beside?: string[]; held?: true; handedOver?: true; fromChat?: true; by?: HarnessAnswerBy };
}

/** What the records say, before it is shown. */
interface QuestionFold {
	entries: Map<string, Readonly<Entry>>;
	told: Set<string>;
	dropped: Set<string>;
}

const questionCursor = ledgerCursor(foldQuestions);

/** The last state of each records array: a reader hands out the same one until the ledger changes. */
const states = new WeakMap<readonly LedgerRecord[], QuestionState>();

export function questionState(records: readonly LedgerRecord[]): QuestionState {
	let state = states.get(records);
	if (!state) states.set(records, (state = buildState(records)));
	return state;
}

/** `records` after `base`, which stays as it is: an entry of it is copied before it changes. */
function foldQuestions(base: QuestionFold | null, records: readonly LedgerRecord[]): QuestionFold {
	const unreached = new Set(records.flatMap((record) => (record.type === "run-end" && (record.promptSent === false || record.outcome === "refused") ? [record.runId] : [])));
	const entries = new Map<string, Readonly<Entry>>(base?.entries);
	const writable = (entry: Readonly<Entry>): Entry => {
		if (base?.entries.get(entry.id) !== entry) return entry;
		const copy = { ...entry };
		entries.set(copy.id, copy);
		return copy;
	};
	const told = new Set(base?.told);
	for (const notice of inboxLedgerState(records).taken) told.add(notice);
	const dropped = new Set(base?.dropped);
	for (const legacy of legacySettledQuestions(records)) {
		entries.set(legacy.toolCallId, {
			id: legacy.toolCallId, toolCallId: legacy.toolCallId, question: legacy.question, options: [], waited: false,
			settled: { outcome: legacy.outcome, at: legacy.at, reason: legacy.reason, notice: legacy.notice },
		});
	}
	const pending = legacyQuestion(records);
	if (pending && !entries.has(pending.toolCallId)) entries.set(pending.toolCallId, { ...pending, id: pending.toolCallId, waited: false });
	for (const record of records) {
		if (record.type === "question-told") told.add(record.notice);
		else if (record.type === "run-start" && !unreached.has(record.runId)) {
			for (const notice of record.told ?? []) told.add(notice);
			for (const id of record.droppedQuestions ?? []) dropped.add(id);
		} else if (record.type === "question-asked") {
			if (entries.get(record.id)?.recorded) continue;
			entries.set(record.id, { recorded: true, ...(record.from ? { askedFor: record.from.questionId } : {}), id: record.id, toolCallId: record.toolCallId, question: record.question, options: record.options, at: record.at, waited: !!record.deadline, ...(record.deadline ? { deadline: record.deadline } : {}), ...(record.items ? { items: record.items } : {}), ...(record.pictures ? { pictures: record.pictures.length } : {}), ...(record.topicId ? { topicId: record.topicId } : {}), ...(record.context ? { context: record.context } : {}), ...(record.consequences ? { consequences: record.consequences } : {}), ...(record.recommended !== undefined ? { recommended: record.recommended } : {}), ...(record.priority ? { priority: record.priority } : {}), ...(record.waits ? { waits: record.waits } : {}), ...(record.coordinator ? { coordinator: record.coordinator } : {}) });
		} else if (record.type === "question-fronted") {
			const entry = entries.get(record.id);
			if (entry?.coordinator) writable(entry).coordinator = { ...entry.coordinator, asked: record.asked };
		} else if (record.type === "question-passed") {
			const found = entries.get(record.id);
			if (!found?.coordinator) continue;
			const { projectId, seq } = found.coordinator;
			const entry = writable(found);
			entry.passed = { why: record.why, projectId, seq, ...(record.earlier ? { earlier: record.earlier } : {}) };
			delete entry.coordinator;
		} else if (record.type === "question-notice") {
			const entry = entries.get(record.id);
			if (entry?.settled?.notice) writable(entry).settled = { ...entry.settled, notice: record.notice };
		} else if (record.type === "answer-handed-over") {
			const entry = entries.get(record.id);
			// `held` stays: the bare answer is never passed on by itself.
			if (entry?.settled?.held) writable(entry).settled = { ...entry.settled, handedOver: true };
		} else if (record.type === "question-answered" || record.type === "question-timeout" || record.type === "question-closed" || record.type === "question-wait-over") {
			const found = entries.get(record.id);
			if (!found || found.settled || (record.type === "question-timeout" && !found.deadline)) continue;
			const entry = writable(found);
			if (record.type === "question-timeout") {
				entry.timeout = { notice: record.notice };
				entry.timedOut = true;
			} else if (record.type === "question-answered") entry.settled = { outcome: "answered", at: record.at, answer: record.text, notice: record.notice, ...(record.picks ? { picks: record.picks } : {}), ...(record.option === undefined ? {} : { option: record.option }), ...(record.beside ? { beside: record.beside } : {}), ...(record.held ? { held: true as const } : {}), ...(record.fromChat ? { fromChat: true as const } : {}), ...(record.terminalOf ? { terminalOf: record.terminalOf } : {}), ...(record.by ? { by: record.by } : {}) };
			else if (record.type === "question-closed") entry.settled = { outcome: record.by === "user" ? "dismissed" : "withdrawn", at: record.at, reason: record.reason, notice: record.notice };
			delete entry.deadline;
		}
	}
	return { entries, told, dropped };
}

function buildState(records: readonly LedgerRecord[]): QuestionState {
	const { entries, told, dropped } = questionCursor(currentConversation(records));
	const state = { open: [] as OpenQuestion[], settled: [] as HarnessSettledQuestion[], notices: [] as QuestionNotice[] };
	const topicOf = topicResolver(records);
	for (const entry of entries.values()) {
		if (dropped.has(entry.id)) continue;
		const topicId = entry.topicId && topicOf(entry.topicId);
		const { recorded: _recorded, askedFor, waited, timeout, settled, ...question } = entry;
		const about = { id: entry.id, toolCallId: entry.toolCallId, question: entry.question, waited };
		if (!settled) {
			state.open.push(topicId ? { ...question, topicId } : question);
			if (timeout && !told.has(timeout.notice)) state.notices.push({ ...about, notice: timeout.notice, kind: "timeout" });
			continue;
		}
		const untold = !!settled.notice && !told.has(settled.notice);
		state.settled.push({
			id: entry.id, toolCallId: entry.toolCallId, outcome: settled.outcome, at: settled.at,
			...(settled.answer !== undefined ? { answer: settled.answer } : {}),
			...(settled.reason ? { reason: settled.reason } : {}),
			...(entry.items ? { items: entry.items } : {}),
			...(entry.pictures ? { pictures: entry.pictures, options: entry.options } : {}),
			...(settled.picks ? { picks: settled.picks } : {}),
			...(settled.option === undefined ? {} : { option: settled.option }),
			...(settled.beside ? { beside: settled.beside } : {}),
			...(settled.held ? { held: true as const } : {}),
			...(settled.handedOver ? { handedOver: true as const } : {}),
			...(topicId ? { topicId, question: entry.question } : {}),
			...(settled.fromChat ? { fromChat: true as const } : {}),
			...(settled.terminalOf ? { terminalOf: settled.terminalOf } : {}),
			...(settled.by ? { by: settled.by } : {}),
			...(untold && settled.outcome === "answered" ? { undelivered: true as const } : {}),
		});
		if (untold && settled.notice) state.notices.push({ ...about, notice: settled.notice, kind: settled.outcome === "answered" ? "answered" : "dismissed", ...(settled.answer !== undefined ? { answer: settled.answer } : {}), ...(settled.by ? { by: settled.by } : {}), ...(handOverOwed(settled) ? { heldFor: askedFor } : {}) });
	}
	return state;
}

/** The open questions that wait for the user here: not those the coordinator has. */
export const forUser = (state: QuestionState): readonly OpenQuestion[] => state.open.filter((question) => !question.coordinator);

/** The question an older dev3 left waiting gets a record of its own, so any later run may go beside it. */
export function adoptLegacyQuestion(dir: string, records: readonly LedgerRecord[]): readonly LedgerRecord[] {
	const waiting = legacyQuestion(records);
	if (!waiting) return records;
	const current = currentConversation(records);
	if (current.some((record) => record.type === "question-asked" && record.id === waiting.toolCallId)) return records;
	if (legacySettledQuestions(records).some((closed) => closed.toolCallId === waiting.toolCallId)) return records;
	appendLedger(dir, { type: "question-asked", at: waiting.at, id: waiting.toolCallId, toolCallId: waiting.toolCallId, question: waiting.question, options: waiting.options });
	return readLedger(dir);
}

/** The questions asked after `at`: an edit of the message sent then leaves them on the old branch. */
export function questionsAskedAfter(records: readonly LedgerRecord[], at: string): string[] {
	const since = Date.parse(at);
	return records.flatMap((record) => (record.type === "question-asked" && Date.parse(record.at) > since ? [record.id] : []));
}

/** How an answer's message starts: what tells whether pi stored it. */
function answerOpening(id: string, by?: HarnessAnswerBy): string {
	return `[dev3] ${by && by.words !== "asked" ? "Your coordinator" : "The user"} answered your question ${id} `;
}

/**
 * Answers the newest run took and died with, while pi's session never got them: they must go again, under a new notice
 * id. Any other message is delivered at most once; the user's answer is not theirs to lose.
 */
export function lostAnswers(records: readonly LedgerRecord[], sessionFile: string | null): string[] {
	const run = latestRun(records);
	if (!run || run.planned || (run.end && run.end.outcome !== "interrupted" && run.end.outcome !== "error")) return [];
	const taken = new Set([...(run.start.inbox ?? []), ...run.steers]);
	const notices = new Map<string, string>();
	for (const record of currentConversation(records)) if (record.type === "question-answered" || record.type === "question-notice") notices.set(record.id, record.notice);
	const { settled } = questionState(records);
	return settled.flatMap((each) => {
		const notice = notices.get(each.id);
		return each.outcome === "answered" && !each.undelivered && notice && taken.has(notice) && !sessionHolds(sessionFile, answerOpening(each.id, each.by)) ? [each.id] : [];
	});
}

/** A notice whose last run never reached the model: sending it again by itself would end the same way. */
export function noticeRefused(records: readonly LedgerRecord[], notice: string): boolean {
	const run = latestRun(records);
	return !!run?.end && (run.end.promptSent === false || run.end.outcome === "refused") && !!run.start.inbox?.includes(notice);
}

/** A short id the model can copy, unlike any this conversation used. */
export function newQuestionId(records: readonly LedgerRecord[], random: () => string): string {
	const used = new Set(records.flatMap((record) => (record.type === "question-asked" ? [record.id] : [])));
	for (;;) {
		const id = `q-${random().replaceAll("-", "").slice(0, 8)}`;
		if (!used.has(id)) return id;
	}
}

export function quotedQuestion(question: string): string {
	const flat = question.replace(/\s+/g, " ").trim();
	return `"${flat.length > QUOTED_QUESTION_CHARS ? `${flat.slice(0, QUOTED_QUESTION_CHARS - 1)}…` : flat}"`;
}

/** The message that brings a notice to the agent when no call waits for it. */
export function noticeText(notice: QuestionNotice, idleSeconds?: number | null): string {
	const about = `question ${notice.id} ${quotedQuestion(notice.question)}`;
	if (notice.kind === "answered") return `${answerOpening(notice.id, notice.by)}${quotedQuestion(notice.question)}:\n\n${notice.by ? answeredBy(notice.by, notice.answer ?? "") : notice.answer ?? ""}`.trim() + (notice.heldFor ? heldText(notice.heldFor) : "");
	if (notice.kind === "dismissed") return `[dev3] The user dismissed your ${about} without answering it. No answer is coming: do not treat it as answered or as their consent. Ask again only if you still cannot go on without it.`;
	return `[dev3] About your ${about}: ${timeoutText(notice.id, idleSeconds)}`;
}

/** Whether pi's session file holds `text`, read in chunks: the file can run to hundreds of megabytes. */
export function sessionHolds(file: string | null, text: string): boolean {
	if (!file) return false;
	try {
		if (statSync(file).size < 1_048_576) return readFileSync(file, "utf8").includes(text);
		const fd = openSync(file, "r");
		try {
			const chunk = Buffer.alloc(1_048_576);
			let tail = "";
			for (let read = readSync(fd, chunk, 0, chunk.length, null); read > 0; read = readSync(fd, chunk, 0, chunk.length, null)) {
				const seen = tail + chunk.toString("latin1", 0, read);
				if (seen.includes(text)) return true;
				tail = seen.slice(-text.length);
			}
			return false;
		} finally {
			closeSync(fd);
		}
	} catch {
		return false;
	}
}
