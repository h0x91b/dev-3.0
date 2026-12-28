/** What the attention counters need of a question: how it went, never a word of it. */
import type { QuestionChoice, QuestionEvent } from "../../shared/attention-report";
import type { HarnessQuestionPick } from "../../shared/harness-conversation";
import type { LedgerRecord } from "./ledger";
import { questionState } from "./questions";

function choiceOf(options: readonly string[], recommended: number, pick: HarnessQuestionPick | undefined, text: string | undefined): QuestionChoice {
	if (recommended < 0) return "no_recommendation";
	const picked = pick ? pick.options : options.flatMap((option, index) => (option === text ? [index] : []));
	if (!picked.length) return "own_words";
	return picked.length === 1 && picked[0] === recommended ? "recommended" : "other_option";
}

/** Question `id` as the ledger has it now; null when this conversation has no record of asking it. */
export function questionEvent(records: readonly LedgerRecord[], id: string): QuestionEvent | null {
	const asked = records.find((record) => record.type === "question-asked" && record.id === id);
	if (asked?.type !== "question-asked") return null;
	const level = asked.priority ? { priority: asked.priority } : {};
	const settled = questionState(records).settled.find((each) => each.id === id);
	if (!settled) return { kind: "asked", decisions: asked.items?.length ?? 1, ...level };
	if (settled.outcome === "withdrawn") return { kind: "ended", outcome: "withdrawn", ...level };
	const waitMs = Math.max(0, Date.parse(settled.at) - Date.parse(asked.at));
	if (settled.outcome === "dismissed") return { kind: "ended", outcome: "dismissed", waitMs, ...level };
	const { picks, option, answer } = settled;
	const choices = asked.items
		? asked.items.map((item, index) => choiceOf(item.options, item.recommended === undefined ? -1 : item.options.indexOf(item.recommended), picks?.[index], undefined))
		: [choiceOf(asked.options, asked.recommended ?? -1, picks?.[0] ?? (option === undefined ? undefined : { options: [option] }), answer)];
	return { kind: "ended", outcome: "answered", waitMs, choices, ...level };
}
