import type { HarnessModelOption } from "../../shared/harness-conversation";

/** The GPT classes the settings panel offers one model of each, in the order it lists them. */
export const GPT_CLASSES = ["astra", "sol", "terra", "luna"] as const;
export type GptClass = (typeof GPT_CLASSES)[number];

// "gpt-6.3-astra", "GPT-6.2 Astra", "GPT 6 Luna": a version, then the class as the last word. A suffixed variant
// ("gpt-5.6-sol-xhigh") is not the class's model and stays in the full list only.
const GPT_CLASS_MODEL = /^gpt[-\s]?(\d+(?:\.\d+)*)[-\s]+(astra|sol|terra|luna)$/i;
// Bedrock's `global.openai.gpt-6.2-astra`: only its bare `openai.` twin carries the plain display name.
const BEDROCK_OPENAI_PREFIX = /^(?:[a-z]+\.)?openai\./;

export interface GptClassModel {
	gptClass: GptClass;
	version: number[];
}

/** The class and version a listed model names, from its id, else its display name; null for any other model. */
export function gptClassOf(option: Pick<HarnessModelOption, "id" | "name">): GptClassModel | null {
	for (const text of [option.id.replace(BEDROCK_OPENAI_PREFIX, ""), option.name]) {
		const match = text?.trim().match(GPT_CLASS_MODEL);
		if (match) return { gptClass: match[2].toLowerCase() as GptClass, version: match[1].split(".").map(Number) };
	}
	return null;
}

// `claude-opus-5-6`, Bedrock's `global.anthropic.claude-opus-5-5`; a dated snapshot's date is no version part.
const CLAUDE_MODEL = /(?:^|[./])claude-([a-z]+)-(\d+(?:[-.]\d{1,2}(?!\d))?)/;

/** The models in their order, a Claude family (Opus, Sonnet, …) only by its newest version; `keep` stays whatever its age. */
export function newestPerClaudeFamily<T extends Pick<HarnessModelOption, "id">>(models: readonly T[], keep: (model: T) => boolean): T[] {
	const parsed = models.map((model) => {
		const match = model.id.match(CLAUDE_MODEL);
		return match && { family: match[1], version: match[2].split(/[-.]/).map(Number) };
	});
	return models.filter((model, at) => {
		const mine = parsed[at];
		return !mine || keep(model) || !parsed.some((other, i) => {
			if (other?.family !== mine.family) return false;
			const diff = compareVersions(other.version, mine.version);
			return diff > 0 || (diff === 0 && i < at);
		});
	});
}

/** Numeric, part by part: 6.10 is newer than 6.9, and an unversioned minor counts as .0. */
export function compareVersions(a: readonly number[], b: readonly number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * The newest model of each GPT class the account lists, Astra, Sol, Terra, Luna; a class it lacks is skipped.
 * A version tie keeps the account's order. Empty when the account lists no class model at all.
 */
export function newestPerGptClass<T extends Pick<HarnessModelOption, "id" | "name">>(models: readonly T[]): T[] {
	const newest = new Map<GptClass, { option: T; version: number[] }>();
	for (const option of models) {
		const parsed = gptClassOf(option);
		if (!parsed) continue;
		const best = newest.get(parsed.gptClass);
		if (!best || compareVersions(parsed.version, best.version) > 0) newest.set(parsed.gptClass, { option, version: parsed.version });
	}
	return GPT_CLASSES.flatMap((gptClass) => {
		const best = newest.get(gptClass);
		return best ? [best.option] : [];
	});
}
