import { clampEffort, type HarnessModelOption, type HarnessModelRef, type HarnessThinkingLevel } from "./harness-conversation";

/** Per maker: the classes that step down, the class they step down to, and the oldest version of it that will do. */
const STEPS = [
	{ above: ["astra"], to: "sol", floor: [6, 2], read: /^(?<prefix>.*?)gpt-(?<version>\d+(?:\.\d+)*)-(?<named>[a-z]+)(?<rest>.*)$/ },
	{ above: ["fable", "opus"], to: "sonnet", floor: [5, 6], read: /^(?<prefix>.*?)claude-(?<named>[a-z]+)-(?<version>\d+(?:[-.]\d{1,2}(?!\d))?)(?<rest>.*)$/ },
] as const;

/** A snapshot's date and Bedrock's own version say nothing of the model; any other ending is a variant, such as `-healthcare`. */
const PLAIN = /^(?:-(?:\d{8}|\d{4}-\d{2}-\d{2}))?(?:-v\d+(?::\d+)?)?$/;

const newer = (a: readonly number[], b: readonly number[]): number => {
	for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
	return 0;
};

/**
 * The newest Sol or Sonnet for a chat on a class above it, among what its account offers under the same sign-in; null
 * when the chat's own model is the one to use. What stands before the maker's name must match, so a Bedrock model stays
 * in its region.
 */
export function lowerClassModel(chat: HarnessModelRef, offered: readonly HarnessModelOption[]): HarnessModelOption | null {
	for (const { above, to, floor, read } of STEPS) {
		const mine = read.exec(chat.id)?.groups;
		if (!mine || !(above as readonly string[]).includes(mine.named)) continue;
		const found = offered.flatMap((option) => {
			const { prefix, named, version, rest } = read.exec(option.id)?.groups ?? {};
			if (option.provider !== chat.provider || option.unlisted || option.unconfirmed || named !== to || prefix !== mine.prefix || !PLAIN.test(rest)) return [];
			const parts = version.split(/[-.]/).map(Number);
			return newer(parts, floor) < 0 ? [] : [{ option, parts, rest }];
		});
		return found.sort((a, b) => newer(b.parts, a.parts) || a.rest.length - b.rest.length)[0]?.option ?? null;
	}
	return null;
}

/** What a chat's subagent runs on by default: the chat's own model, or the class below, at the chat's effort or the nearest it has. */
export function lighterThan<T extends { model: HarnessModelRef; thinkingLevel: HarnessThinkingLevel | null }>(chat: T, offered: readonly HarnessModelOption[]): T {
	const lower = lowerClassModel(chat.model, offered);
	return lower ? { ...chat, model: { provider: lower.provider, id: lower.id }, thinkingLevel: chat.thinkingLevel && clampEffort(chat.thinkingLevel, lower.thinkingLevels ?? []) } : chat;
}
