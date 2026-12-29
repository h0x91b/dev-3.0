import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { HarnessQuestion, HarnessQuestionPick } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { DeliveryUnknownError } from "./send-delivery";
import { type UnsentSend, unsentKey } from "../../shared/unsent-text";
import { sendingUnsent } from "../unsent-text";
import { unsentBox } from "./unsent-box";

/** What a question card sends: indexes into the host's record of the question, never the options' text. */
export type HarnessAnswerChoice = { option: number; text?: string } | { text: string } | { picks: HarnessQuestionPick[] } | { earlier: true; text?: string };

export const hasAnswer = (pick: HarnessQuestionPick): boolean => pick.options.length > 0 || !!pick.text?.trim();
/** A sheet's answer: each item's picks, its words trimmed and left out when empty. */
export const sheetChoice = (picks: readonly HarnessQuestionPick[]): HarnessAnswerChoice => ({ picks: picks.map(({ options, text }) => ({ options, ...(text?.trim() ? { text: text.trim() } : {}) })) });

const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
	version++;
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

/** What the user picked and typed so far, per question: it waits through task switches, turns and restarts. */
const drafts = unsentBox<{ picks: readonly HarnessQuestionPick[] }>("picks", ({ picks }) => picks.map((pick) => pick.text?.trim()).filter(Boolean).join("\n"), changed, ({ picks }) => picks.some(hasAnswer));
/** The user's own words on a plain question. */
export const answerWords = unsentBox<{ text: string }>("answer", ({ text }) => text, changed);
/** Those words as they are now, whichever copy of the question changed them. */
export const useAnswerWords = (key: ReturnType<typeof answerKey>): string => useSyncExternalStore(subscribe, () => answerWords.get(key)?.text ?? "");
export const picksKey = (taskId: string, questionId: string) => unsentKey(taskId, "picks", questionId);
export const answerKey = (taskId: string, questionId: string) => unsentKey(taskId, "answer", questionId);

/** What an answer to this question takes off the disk. */
export function answering<T>(taskId: string, questionId: string, send: (draft: UnsentSend) => Promise<T>): Promise<T> {
	const picks = picksKey(taskId, questionId);
	const words = answerKey(taskId, questionId);
	return drafts.get(picks) ? sendingUnsent(picks, "", send) : sendingUnsent(words, answerWords.get(words)?.text ?? "", send);
}

/** Closed here, in another window or by the agent: what was typed for them has nowhere to go. */
export function forgetClosedQuestions(taskId: string, questionIds: readonly string[]): void {
	for (const id of questionIds) {
		if (drafts.get(picksKey(taskId, id))) drafts.delete(picksKey(taskId, id));
		if (answerWords.get(answerKey(taskId, id))) answerWords.delete(answerKey(taskId, id));
	}
}

/** Test-only: forget every draft between tests. */
export const _resetPickDrafts = () => {
	drafts.clear();
	changed();
};

export const NO_PICK: HarnessQuestionPick = { options: [] };

/** One draft per question: a card drawn twice (above the composer and in Topics) shows and sends the same. */
export function usePickDraft(taskId: string, questionId: string, count: number): [readonly HarnessQuestionPick[], (index: number, change: Partial<HarnessQuestionPick>) => void, () => void] {
	const key = picksKey(taskId, questionId);
	const empty = useMemo(() => Array.from({ length: count }, () => NO_PICK), [count]);
	const picks = useSyncExternalStore(subscribe, () => drafts.get(key))?.picks ?? empty;
	const change = (index: number, patch: Partial<HarnessQuestionPick>) => {
		drafts.set(key, { picks: (drafts.get(key)?.picks ?? empty).map((pick, at) => (at === index ? { ...pick, ...patch } : pick)) });
	};
	const forget = () => forgetPicks(taskId, questionId);
	return [picks, change, forget];
}

/** A sheet's or picture question's answer went: every copy of it drops the draft. */
export function forgetPicks(taskId: string, questionId: string): void {
	drafts.delete(picksKey(taskId, questionId));
}

/** The drafts of these sheets and picture questions, for the reply that sends them; it redraws the caller as any answer draft changes. */
export function usePickDrafts(taskId: string, questions: readonly HarnessQuestion[]): ReadonlyMap<string, readonly HarnessQuestionPick[]> {
	useSyncExternalStore(subscribe, () => version);
	// A sheet has a pick per item, a picture question one.
	return new Map(questions.map(({ id, items }) => [id, Array.from({ length: items?.length ?? 1 }, (_, at) => drafts.get(picksKey(taskId, id))?.picks[at] ?? NO_PICK)]));
}

/** What the user typed on this question's card so far, whichever kind it is. */
export function useTypedWords(taskId: string, question: HarnessQuestion): string {
	const own = useAnswerWords(answerKey(taskId, question.id));
	const picks = usePickDrafts(taskId, [question]).get(question.id) ?? [];
	return [own, ...picks.map(({ text }) => text ?? "")].map((words) => words.trim()).filter(Boolean).join("\n");
}

/** Sends or closes a question once: two clicks in one render count as one (review 2576 W1). `onDone` runs when it went. */
export function useQuestionActions(questionId: string, onAnswer: (questionId: string, choice: HarnessAnswerChoice) => Promise<boolean>, onDismiss: ((questionId: string) => Promise<boolean>) | undefined, onDone: () => void) {
	const t = useT();
	const [sending, setSending] = useState(false);
	const inFlight = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const once = async (run: () => Promise<boolean>, failed: "harness.sendFailed" | "harness.questionDismissFailed") => {
		if (inFlight.current) return;
		inFlight.current = true;
		setSending(true);
		setError(null);
		try {
			if (await run()) onDone();
		} catch (err) {
			setError(t(err instanceof DeliveryUnknownError ? "harness.sendUnknown" : failed, { error: String((err as Error)?.message ?? err) }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	};
	return {
		sending,
		error,
		send: (choice: HarnessAnswerChoice) => once(() => onAnswer(questionId, choice), "harness.sendFailed"),
		dismiss: onDismiss && (() => once(() => onDismiss(questionId), "harness.questionDismissFailed")),
	};
}
