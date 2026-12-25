// dev3-test: real-locales (reads non-English dictionaries; see src/mainview/i18n/test-dictionaries.ts)
import { describe, expect, it } from "vitest";
import { GLOBAL_SETTINGS_FIELDS, LEGACY_SETTINGS_CATEGORY_MAP, SETTINGS_ENTRIES, SETTINGS_GLOBAL_FIELD_EXCLUSIONS, normalizeSettingsCategoryId } from "../settings-registry";

describe("settings registry", () => {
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
});
