import { useRef, useState } from "react";
import type { HarnessQuestionPick } from "../../shared/harness-conversation";
import { useT } from "../i18n";

/** What a question card sends: indexes into the host's record of the question, never the options' text. */
export type HarnessAnswerChoice = { option: number; text?: string } | { text: string } | { picks: HarnessQuestionPick[] };

/** What the user picked and typed so far, per question: it waits through task switches and turns. */
const drafts = new Map<string, readonly HarnessQuestionPick[]>();
/** Test-only: forget every draft between tests. */
export const _resetPickDrafts = () => drafts.clear();

export const NO_PICK: HarnessQuestionPick = { options: [] };
export const hasAnswer = (pick: HarnessQuestionPick): boolean => pick.options.length > 0 || !!pick.text?.trim();

export function usePickDraft(taskId: string, questionId: string, count: number): [readonly HarnessQuestionPick[], (index: number, change: Partial<HarnessQuestionPick>) => void, () => void] {
	const key = `${taskId}\u0000${questionId}`;
	const [picks, setPicks] = useState<readonly HarnessQuestionPick[]>(() => drafts.get(key) ?? Array.from({ length: count }, () => NO_PICK));
	const change = (index: number, patch: Partial<HarnessQuestionPick>) =>
		setPicks((current) => {
			const next = current.map((pick, at) => (at === index ? { ...pick, ...patch } : pick));
			drafts.set(key, next);
			return next;
		});
	return [picks, change, () => drafts.delete(key)];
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
			setError(t(failed, { error: String((err as Error)?.message ?? err) }));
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
