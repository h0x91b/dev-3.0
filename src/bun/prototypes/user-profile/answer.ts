/**
 * A stand-in for the answering agent: one fixed set of facts, arranged by hand-written rules. It shows what a profile
 * may change, not how well a real model would follow it.
 */
import { type DigestLine, parseDigest } from "./profile";

export interface AnswerFacts {
	question: string;
	domain: string;
	recommendation: string;
	why: string;
	whyBrief: string;
	background: string;
	options: [string, string];
	rows: { aspect: string; cells: [string, string]; decisive: boolean }[];
	terms: { term: string; meaning: string }[];
	warning: string;
	switchIf: string;
	next: string;
	recap: string;
}
export type Block =
	| { type: "lead" | "text" | "warning"; text: string }
	| { type: "list"; title: string; items: string[] }
	| { type: "table"; head: string[]; rows: string[][] };
export interface Answer { blocks: Block[]; changes: { what: string; because: string }[] }

export function composeAnswer(facts: AnswerFacts, digestText: string): Answer {
	const digest = parseDigest(digestText);
	const find = (key: string): Omit<DigestLine, "slot"> | undefined => digest.find((line) => line.key === key);
	const level = find("knowledge.level");
	const goal = find("goal.mode")?.value;
	const length = find("preference.length")?.value;
	const comparison = find("preference.comparison")?.value;
	const feedback = find("feedback.explanation");
	const changes: Answer["changes"] = [];

	const expert = level?.value === "expert";
	const needsContext = feedback?.value === "missing-context";
	// A weak claim may reorder an answer but never remove something from it.
	const skipTerms = !needsContext && [level?.value === "expert" ? level : undefined, feedback?.value === "too-basic" ? feedback : undefined].some((l) => l && l.confidence !== "low");
	const background = needsContext || level?.value === "newcomer" || goal === "understand" || length === "detailed";
	const brief = length === "short" || (length === undefined && !background && (feedback?.value === "too-dense" || (expert && goal === "decide")));

	const rows = facts.rows.filter((row) => !brief || row.decisive);
	const table: Block = comparison === "prose"
		? { type: "list", title: "How they differ", items: rows.map((r) => `${r.aspect}: with ${facts.options[0]}, ${r.cells[0]}; with ${facts.options[1]}, ${r.cells[1]}.`) }
		: { type: "table", head: ["", ...facts.options], rows: rows.map((r) => [r.aspect, ...r.cells]) };
	const terms: Block = { type: "list", title: "Terms", items: facts.terms.map((t) => `${t.term}: ${t.meaning}`) };
	const termsFirst = background && !skipTerms;

	const blocks: Block[] = [
		{ type: "lead", text: facts.recommendation },
		{ type: "text", text: skipTerms ? facts.whyBrief : facts.why },
		...(background ? [{ type: "text", text: facts.background } as Block] : []),
		...(termsFirst ? [terms] : []),
		table,
		...(!termsFirst && !skipTerms ? [terms] : []),
		// These three never depend on the profile: a wrong record must not hide a risk or the way out.
		{ type: "warning", text: facts.warning },
		{ type: "text", text: facts.switchIf },
		{ type: "text", text: facts.next },
		...(goal === "remember" ? [{ type: "text", text: `To remember: ${facts.recap}` } as Block] : []),
	];

	const levelReason = level && `your ${facts.domain} level is ${level.value}`;
	const feedbackReason = feedback && `you called earlier ${facts.domain} explanations ${feedback.value.replace("-", " ")}`;
	if (skipTerms) changes.push({ what: "Left out definitions", because: expert && levelReason ? levelReason : feedbackReason ?? "" });
	if (termsFirst) changes.push({ what: "Put definitions first", because: (needsContext ? feedbackReason : level?.value === "newcomer" ? levelReason : undefined) ?? "you want the fuller explanation" });
	if (background) changes.push({ what: "Added background", because: (needsContext ? feedbackReason : level?.value === "newcomer" ? levelReason : undefined) ?? (goal === "understand" ? "your goal is to understand" : "you prefer detailed answers") });
	if (brief) changes.push({ what: "Kept only the rows that decide it", because: length === "short" ? "you prefer short answers" : feedback?.value === "too-dense" ? feedbackReason ?? "" : "your goal is a decision" });
	if (comparison === "prose") changes.push({ what: "Compared in sentences", because: "you prefer prose comparisons" });
	if (goal === "remember") changes.push({ what: "Added a recap", because: "your goal is to remember" });
	return { blocks, changes };
}

export function answerToMarkdown(answer: Answer): string {
	return answer.blocks.map((block) => {
		if (block.type === "lead") return `**${block.text}**`;
		if (block.type === "warning") return `> Watch out: ${block.text}`;
		if (block.type === "list") return `${block.title}\n${block.items.map((item) => `- ${item}`).join("\n")}`;
		if (block.type === "table") return [block.head, block.head.map(() => "---"), ...block.rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
		return block.text;
	}).join("\n\n");
}

export function countWords(answer: Answer): number {
	return (answerToMarkdown(answer).match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;
}
