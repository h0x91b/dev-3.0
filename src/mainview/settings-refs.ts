import type { TFunction } from "./i18n";
import { DEV3_AGENT, DEV3_AGENT_ID } from "../shared/dev3-agent";
import type { OpenSettingsSectionDetail } from "./state";
import {
	SETTINGS_CATEGORIES,
	SETTINGS_ENTRIES,
	settingsEntryPageName,
	type SettingsCategoryId,
	type SettingsEntry,
	type SettingsEntryAnchor,
} from "./settings-registry";

/**
 * `<settings:NAME>` in an agent's text: a button that opens that place in Settings and changes nothing. A name is a
 * category id, a row id of `SETTINGS_ENTRIES`, or `dev3-agent` for that agent's own page.
 * See decisions/2026/12/29/settings-refs-in-agent-replies.md.
 */
const SETTINGS_REF_URI = /^settings:([a-z0-9][a-z0-9-]{0,63})$/i;

const DEV3_AGENT_PAGE = "dev3-agent";

/** The name in a well-formed `settings:NAME`, known or not. */
export function parseSettingsRefUri(uri: string): string | null {
	return SETTINGS_REF_URI.exec(uri.trim())?.[1].toLowerCase() ?? null;
}

export interface SettingsPlace {
	category: SettingsCategoryId;
	/** Where it leads, in the user's language: dev3 writes this, never the agent. */
	path: (t: TFunction) => string;
	target: Exclude<OpenSettingsSectionDetail, string>;
}

const pathOf = (...parts: string[]) => parts.join(" → ");

/** The place a name opens, or null for a name Settings does not have. */
export function settingsPlace(name: string): SettingsPlace | null {
	const category = SETTINGS_CATEGORIES.find(({ id }) => id === name);
	if (category) return { category: category.id, path: (t) => pathOf(t("settings.screenTitle"), t(category.labelKey)), target: { section: category.id } };
	if (name === DEV3_AGENT_PAGE) return { category: "agents", path: (t) => pathOf(t("settings.screenTitle"), DEV3_AGENT.name), target: { section: "agents", agent: DEV3_AGENT_ID } };
	const entry = (SETTINGS_ENTRIES as readonly SettingsEntry[]).find(({ id }) => id === name);
	if (!entry) return null;
	const home = SETTINGS_CATEGORIES.find(({ id }) => id === entry.category)!;
	return {
		category: entry.category,
		path: (t) => pathOf(t("settings.screenTitle"), settingsEntryPageName(entry) ?? t(home.labelKey), t(entry.titleKey)),
		target: { section: entry.category, anchor: entry.anchor as SettingsEntryAnchor | undefined },
	};
}

/** Every name, one line per category, for the skill that teaches agents (`ask-dev3`). */
export function settingsRefCatalog(): string {
	const names = (category: SettingsCategoryId) => [
		...(category === "agents" ? [DEV3_AGENT_PAGE] : []),
		...SETTINGS_ENTRIES.filter((entry) => entry.category === category).map(({ id }) => id),
	];
	return SETTINGS_CATEGORIES.map(({ id }) => `- \`${id}\`: ${names(id).map((name) => `\`${name}\``).join(", ")}`).join("\n");
}
