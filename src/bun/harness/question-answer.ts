/**
 * What the user's answer to a question becomes: the text the agent reads, and for a decision sheet or a picture question
 * the picks the chat shows. Built from the host's own record of the question; the view sends indexes only.
 */
import { changedPictureNote, type HarnessQuestion, type HarnessQuestionPick } from "../../shared/harness-conversation";

export type AnswerChoice = { option: number; text?: string } | { text: string } | { picks: HarnessQuestionPick[] };
/** The answer the coordinator never handed over (`passed.earlier`), sent on as the host holds it. */
export type EarlierChoice = { earlier: true; text?: string };

const words = (text: unknown): string => (typeof text === "string" ? text.trim() : "");

function checkedPick(options: readonly string[], multiple: boolean, pick: unknown): HarnessQuestionPick | null {
	const { options: picked, text } = (pick ?? {}) as { options?: unknown; text?: unknown };
	const indexes = Array.isArray(picked) ? [...new Set(picked)].sort((a, b) => Number(a) - Number(b)) : [];
	if (indexes.some((index) => !Number.isInteger(index) || options[index as number] === undefined)) throw new Error("The question has no such option");
	if (!multiple && indexes.length > 1) throw new Error("This item takes one option");
	const own = words(text);
	return indexes.length || own ? { options: indexes as number[], ...(own ? { text: own } : {}) } : null;
}

/** An option with the user's words beside it, quoted as in a sheet so the two never run together. */
const optionWith = (option: string, own: string) => `${option} · “${own}”`;
/** Those words again. */
export const besideOption = (option: string, answer: string): string => answer.slice(optionWith(option, "").length - 1, -1);

/** `changed` names a picture's file and where dev3 keeps what the user saw, when the file is no longer that picture. */
export function composeAnswer(question: HarnessQuestion, choice: AnswerChoice, picture: (index: number) => { path: string; changed?: string } | null): { text: string; picks?: HarnessQuestionPick[]; option?: number } {
	if ("picks" in choice) {
		const items = question.items ?? [];
		if (!items.length || choice.picks.length !== items.length) throw new Error("The answer does not fit the question's items");
		const picks = items.map((item, index) => {
			const pick = checkedPick(item.options, item.multiple === true, choice.picks[index]);
			if (!pick) throw new Error(`Item ${index + 1} has no answer`);
			return pick;
		});
		const text = items.map((item, index) => {
			const { options, text: own } = picks[index];
			const said = [options.map((option) => item.options[option]).join("; "), own ? `“${own}”` : ""].filter(Boolean).join(" · ");
			return `${index + 1}. ${item.question}\n   → ${said}`;
		}).join("\n");
		return { text, picks };
	}
	if (!("option" in choice)) {
		const text = words(choice.text);
		if (!text) throw new Error("An empty answer is not sent");
		return { text };
	}
	const option = question.options[choice.option];
	if (option === undefined) throw new Error(`The question has no option ${choice.option}`);
	const own = words(choice.text);
	const shown = question.pictures ? picture(choice.option) : null;
	if (!shown) return own ? { text: optionWith(option, own), option: choice.option } : { text: option };
	return {
		text: [`${option} (${shown.path})`, own, shown.changed ? changedPictureNote(shown.path, shown.changed) : ""].filter(Boolean).join("\n\n"),
		picks: [{ options: [choice.option], ...(own ? { text: own } : {}) }],
	};
}
