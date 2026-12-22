import { type HarnessModelOption, type HarnessModelRef, type HarnessThinkingLevel, isHarnessThinkingLevel } from "../../shared/harness-conversation";
import type { HarnessSkillInfo, HarnessSkillSource } from "../../shared/types";
import type { TranslationKey } from "../i18n";
import { filterSkills } from "../hooks/useSkillAutocomplete";

/** The composer's own commands: each runs here, none reaches the model as text. */
export const COMPOSER_COMMANDS = [
	{ name: "compact", takesArgs: true, description: "harness.cmdCompact" },
	{ name: "usage", takesArgs: false, description: "harness.cmdUsage" },
	{ name: "model", takesArgs: true, description: "harness.cmdModel" },
	{ name: "thinking", takesArgs: true, description: "harness.cmdThinking" },
	{ name: "reload-skills", takesArgs: false, description: "harness.cmdReloadSkills" },
	{ name: "find", takesArgs: true, description: "chatSearch.command" },
] as const satisfies readonly { name: string; takesArgs: boolean; description: TranslationKey }[];

export type ComposerCommandName = (typeof COMPOSER_COMMANDS)[number]["name"];

export interface ComposerSuggestion {
	key: string;
	label: string;
	/** Replaces the typed token. */
	insert: string;
	description: string | { key: TranslationKey };
	/** A skill's origin, shown at the end of its row. */
	source?: HarnessSkillSource;
}

const MAX_SUGGESTIONS = 8;
const SKILL_PREFIX = "skill:";
/** A typed `project:` or `global:` narrows the list to that source, and alone brings up a skill the project replaces. */
const SOURCE_PREFIX = /^(project|global):/i;
/** A `/` that starts the message or follows whitespace, then the name typed up to the caret. */
const TOKEN_BEFORE_CARET = /(?:^|\s)\/([\w:-]*)$/;

/** The `/…` token at the caret: where it starts, where its name ends, and what has been typed of it. */
export interface SuggestionToken {
	start: number;
	end: number;
	query: string;
}

/** The token under the caret, anywhere in the message; null inside a URL or a path such as `/usr/bin`. */
export function suggestionToken(text: string, caret: number): SuggestionToken | null {
	const before = TOKEN_BEFORE_CARET.exec(text.slice(0, caret));
	if (!before) return null;
	const wordAfter = /^\S*/.exec(text.slice(caret))![0];
	if (wordAfter.includes("/")) return null;
	const nameAfter = /^[\w:-]*/.exec(wordAfter)![0];
	return { start: caret - before[1].length - 1, end: caret + nameAfter.length, query: before[1] };
}

/**
 * Replaces only the token. A space already after it is reused instead of doubled; either way the caret lands past
 * that space, where the list stays closed and typing goes on.
 */
export function completeSuggestion(text: string, token: SuggestionToken, insert: string): { text: string; caret: number } {
	const rest = text.slice(token.end);
	const reuse = insert.endsWith(" ") && /^[ \t]/.test(rest);
	const placed = reuse ? insert.slice(0, -1) : insert;
	return { text: text.slice(0, token.start) + placed + rest, caret: token.start + placed.length + (reuse ? 1 : 0) };
}

/**
 * Commands first, then the skills a turn loads; `skill:` narrows to skills. Commands run only as a whole message,
 * so a token inside one offers skills alone: pi expands that `/skill:` only at the start, elsewhere the model reads it.
 */
export function composerSuggestions(query: string, skills: readonly HarnessSkillInfo[], { commands: withCommands = true } = {}): ComposerSuggestion[] {
	const skillQuery = query.toLowerCase().startsWith(SKILL_PREFIX) ? query.slice(SKILL_PREFIX.length) : query;
	const commands = !withCommands || query.includes(":")
		? []
		: filterSkills(COMPOSER_COMMANDS, query).map((command) => ({
				key: `command:${command.name}`,
				label: `/${command.name}`,
				insert: command.takesArgs ? `/${command.name} ` : `/${command.name}`,
				description: { key: command.description },
			}));
	const source = SOURCE_PREFIX.exec(skillQuery)?.[1].toLowerCase();
	const offered = source ? skills.filter((skill) => skill.source === source) : skills.filter((skill) => !skill.shadowed);
	const skillItems = filterSkills(offered, source ? skillQuery.slice(source.length + 1) : skillQuery).map((skill) => {
		const command = source ? `${source}:${skill.name}` : skill.name;
		return {
			key: `skill:${skill.source}:${skill.name}`,
			label: `/${SKILL_PREFIX}${command}`,
			insert: `/${SKILL_PREFIX}${command} `,
			description: skill.description,
			source: skill.source,
		};
	});
	return [...commands, ...skillItems].slice(0, MAX_SUGGESTIONS);
}

/** A message that is one of the composer's commands, with what follows it. */
export function parseComposerCommand(text: string): { name: ComposerCommandName; args: string } | null {
	const match = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
	const command = match && COMPOSER_COMMANDS.find((entry) => entry.name === match[1]);
	return command ? { name: command.name, args: (match[2] ?? "").trim() } : null;
}

/**
 * The model `/model <query>` names: an exact `provider/id`, id or name first, else the only one containing it.
 * `many` when the query is ambiguous, `none` when nothing matches.
 */
export function matchModel(models: readonly HarnessModelOption[], query: string): HarnessModelRef | "many" | "none" {
	const q = query.trim().toLowerCase();
	const ref = (model: HarnessModelOption): HarnessModelRef => ({ provider: model.provider, id: model.id });
	const names = (model: HarnessModelOption) => [`${model.provider}/${model.id}`, model.id, model.name].map((value) => value.toLowerCase());
	const exact = models.filter((model) => names(model).includes(q));
	if (exact.length === 1) return ref(exact[0]);
	if (exact.length > 1) return "many";
	const partial = models.filter((model) => names(model).some((value) => value.includes(q)));
	return partial.length === 1 ? ref(partial[0]) : partial.length > 1 ? "many" : "none";
}

export function formatTokens(count: number): string {
	return count >= 999_500 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1_000 ? `${(count / 1_000).toFixed(count >= 10_000 ? 0 : 1)}k` : String(count);
}

/** `formatTokens` rounded down to the digits it shows, for a limit that must never read higher than it is. */
export function formatTokensDown(count: number): string {
	const step = count >= 1_000_000 ? 100_000 : count >= 10_000 ? 1_000 : count >= 1_000 ? 100 : 1;
	return formatTokens(Math.floor(count / step) * step);
}

export function formatUsd(cost: number): string {
	return cost > 0 && cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2);
}

/** `/thinking <level>`: a pi level, or `default` for the account's own; "none" for anything else. */
export function matchThinkingLevel(query: string): HarnessThinkingLevel | null | "none" {
	const level = query.trim().toLowerCase();
	if (level === "default") return null;
	return isHarnessThinkingLevel(level) ? level : "none";
}
