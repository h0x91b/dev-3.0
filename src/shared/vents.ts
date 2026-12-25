/** Which kind of agent wrote a vent: dev3's own harness, or any agent in a terminal. */
export type VentAgentFamily = "dev3 Agent" | "terminal";

export const isVentAgentFamily = (value: unknown): value is VentAgentFamily => value === "dev3 Agent" || value === "terminal";

export interface SimilarVents {
	/** Distinct titles, the closest first, at most {@link MAX_TITLES}. */
	titles: string[];
	/** Every similar vent, repeats of one title included. */
	count: number;
}

const MAX_TITLES = 5;
/** Words that say nothing about which problem it is. */
const NOISE = new Set(["dev3", "a", "an", "the", "to", "of", "in", "on", "for", "by", "with", "and", "or", "is", "are", "its", "it", "that", "when", "while", "after", "not", "no", "can", "t", "s", "cannot"]);

const words = (title: string): Set<string> => new Set((title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !NOISE.has(word)));

/** Titles sharing at least two telling words, and at least half of the shorter one's. `titles` come newest first. */
export function similarVents(name: string, titles: readonly string[]): SimilarVents {
	const own = words(name);
	const matches = titles.flatMap((title) => {
		const other = words(title);
		const shared = [...other].filter((word) => own.has(word)).length;
		const score = shared / Math.max(1, Math.min(own.size, other.size));
		const same = own.size > 0 && own.size === other.size && shared === own.size;
		return same || (shared >= 2 && score >= 0.5) ? [{ title, score }] : [];
	});
	const distinct = new Map<string, string>();
	for (const { title } of [...matches].sort((a, b) => b.score - a.score)) {
		const key = title.toLowerCase();
		if (!distinct.has(key)) distinct.set(key, title);
	}
	return { titles: [...distinct.values()].slice(0, MAX_TITLES), count: matches.length };
}
