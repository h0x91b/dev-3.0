import { type HarnessModelOption, type HarnessModelRef, type HarnessThinkingLevel, isHarnessThinkingLevel } from "../../shared/harness-conversation";
import type { AgentSkillInfo } from "../../shared/types";
import type { TranslationKey } from "../i18n";
import { filterSkills } from "../hooks/useSkillAutocomplete";

/** The composer's own commands: each runs here, none reaches the model as text. */
export const COMPOSER_COMMANDS = [
	{ name: "compact", takesArgs: true, description: "harness.cmdCompact" },
	{ name: "usage", takesArgs: false, description: "harness.cmdUsage" },
	{ name: "model", takesArgs: true, description: "harness.cmdModel" },
	{ name: "thinking", takesArgs: true, description: "harness.cmdThinking" },
] as const satisfies readonly { name: string; takesArgs: boolean; description: TranslationKey }[];

export type ComposerCommandName = (typeof COMPOSER_COMMANDS)[number]["name"];

export interface ComposerSuggestion {
	key: string;
	label: string;
	/** Replaces the typed token. */
	insert: string;
	description: string | { key: TranslationKey };
}

const MAX_SUGGESTIONS = 8;
/** pi expands `/skill:name` only at the very start of a message, so suggestions open only there. */
const TOKEN = /^\/([\w:-]*)$/;
const SKILL_PREFIX = "skill:";

/** The `/…` being typed at the start of the message, up to the caret; null anywhere else. */
export function suggestionQuery(text: string, caret: number): string | null {
	return TOKEN.exec(text.slice(0, caret))?.[1] ?? null;
}

/** Commands first, then the skills a turn loads; `skill:` narrows to skills. */
export function composerSuggestions(query: string, skills: readonly AgentSkillInfo[]): ComposerSuggestion[] {
	const skillQuery = query.toLowerCase().startsWith(SKILL_PREFIX) ? query.slice(SKILL_PREFIX.length) : query;
	const commands = query.includes(":")
		? []
		: filterSkills(COMPOSER_COMMANDS, query).map((command) => ({
				key: `command:${command.name}`,
				label: `/${command.name}`,
				insert: command.takesArgs ? `/${command.name} ` : `/${command.name}`,
				description: { key: command.description },
			}));
	const skillItems = filterSkills(skills, skillQuery).map((skill) => ({
		key: `skill:${skill.name}`,
		label: `/${SKILL_PREFIX}${skill.name}`,
		insert: `/${SKILL_PREFIX}${skill.name} `,
		description: skill.description,
	}));
	return [...commands, ...skillItems].slice(0, MAX_SUGGESTIONS);
}

/** A message that is one of the composer's commands, with what follows it. */
export function parseComposerCommand(text: string): { name: ComposerCommandName; args: string } | null {
	const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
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
