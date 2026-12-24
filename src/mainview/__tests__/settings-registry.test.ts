// dev3-test: real-locales (reads non-English dictionaries; see src/mainview/i18n/test-dictionaries.ts)
import { describe, expect, it } from "vitest";
import { ALL_LOCALES } from "../i18n";
import { LOCALE_DICTIONARIES } from "../i18n/dictionaries";
import es from "../i18n/translations/es";
import ru from "../i18n/translations/ru";
import {
	GLOBAL_SETTINGS_FIELDS,
	LEGACY_SETTINGS_CATEGORY_MAP,
	SETTINGS_CATEGORIES,
	SETTINGS_ENTRIES,
	SETTINGS_GLOBAL_FIELD_EXCLUSIONS,
	filterSettingsEntries,
	groupSettingsEntriesByCategory,
	normalizeSettingsCategoryId,
} from "../settings-registry";

describe("settings registry", () => {
	it("keeps category order and entry ids unique", () => {
		expect(SETTINGS_CATEGORIES.map((category) => category.id)).toEqual([
			"appearance",
			"profile",
			"tasks",
			"notifications",
			"keyboard",
			"terminal",
			"agents",
			"accounts",
			"models",
			"extensions",
			"workspace",
			"system",
		]);
		const ids = SETTINGS_ENTRIES.map((entry) => entry.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("keeps notification delivery and attention controls in one destination", () => {
		const notificationEntryIds = [
			"task-complete-sound",
			"focus-mode",
			"agent-message-toasts",
			"watch-by-default",
			"browser-notifications",
			"push-notifications",
		];

		for (const id of notificationEntryIds) {
			expect(SETTINGS_ENTRIES.find((entry) => entry.id === id)?.category).toBe(
				"notifications",
			);
		}
		expect(SETTINGS_ENTRIES.find((entry) => entry.id === "auto-open-images")?.category).toBe(
			"tasks",
		);
	});

	// Buried in System it was undiscoverable: the catalog is a destination of its
	// own, sitting next to the Agents and Accounts it exists to feed.
	it("gives the model catalog its own destination, not a corner of System", () => {
		const entry = SETTINGS_ENTRIES.find((e) => e.id === "model-catalog");
		expect(entry?.category).toBe("models");
	});

	it("has translated metadata for every entry in every locale", () => {
		for (const entry of SETTINGS_ENTRIES) {
			for (const name of ALL_LOCALES) {
				const locale = LOCALE_DICTIONARIES[name];
				expect(locale[entry.titleKey], `missing ${name} title for ${entry.id}`).toBeTruthy();
				expect(locale[entry.descriptionKey], `missing ${name} description for ${entry.id}`).toBeTruthy();
			}
			expect(SETTINGS_CATEGORIES.map((category) => category.id)).toContain(entry.category);
		}
	});

	it("accounts for every GlobalSettings field", () => {
		const registered = new Set<string>(
			SETTINGS_ENTRIES.flatMap((entry) =>
				"globalField" in entry ? [entry.globalField] : [],
			),
		);
		for (const field of GLOBAL_SETTINGS_FIELDS) {
			expect(
				registered.has(field) || SETTINGS_GLOBAL_FIELD_EXCLUSIONS.includes(field as never),
				`${field} needs a registry entry or explicit exclusion`,
			).toBe(true);
		}
	});

	it("maps legacy deep-link vocabulary to current categories", () => {
		expect(LEGACY_SETTINGS_CATEGORY_MAP).toEqual({
			appearance: "appearance",
			behavior: "tasks",
			workspace: "workspace",
			agents: "agents",
			proxy: "system",
			developer: "system",
		});
		expect(normalizeSettingsCategoryId("proxy")).toBe("system");
		expect(normalizeSettingsCategoryId("developer")).toBe("system");
		expect(normalizeSettingsCategoryId()).toBe("appearance");
	});

	it("filters and groups localized entry copy", () => {
		const localized = (dictionary: typeof ru) => (key: keyof typeof ru) => dictionary[key];
		const russianMatches = filterSettingsEntries("скорость", localized(ru));
		expect(russianMatches.map((entry) => entry.id)).toEqual(["terminal-scroll-speed"]);

		const SpanishMatches = filterSettingsEntries("repositorios", localized(es));
		const groups = groupSettingsEntriesByCategory(SpanishMatches);
		expect(groups).toHaveLength(1);
		expect(groups[0].category.id).toBe("workspace");
		expect(groups[0].entries.map((entry) => entry.id)).toContain("clone-directory");
 	});

	// Review 2691 N1: the per-account panel has no row of its own, so its words have to find the accounts section.
	it.each(["context", "compact", "limit"])("finds the dev3 Agent context limits by “%s”", (query) => {
		const localized = (key: keyof typeof ru) => LOCALE_DICTIONARIES.en[key];
		const match = filterSettingsEntries(query, localized).find((entry) => entry.id === "harness-context-limits");
		expect(match?.anchor).toBe("agent-accounts");
	});

	it.each(["en", "ru"] as const)("finds Response style by “dev3 Agent” in %s, in the dev3 Agent section of Agents", (locale) => {
		const localized = (key: keyof typeof ru) => LOCALE_DICTIONARIES[locale][key];
		const match = filterSettingsEntries("dev3 Agent", localized).find((entry) => entry.id === "harness-response-style");
		expect(match).toMatchObject({ category: "agents", section: "dev3-agent", anchor: "harness-response-style", requiresFlag: "experimentalOwnHarness" });
	});
});
