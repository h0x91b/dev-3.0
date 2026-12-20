import { LOCALE_DICTIONARIES } from "../dictionaries";
import en from "../translations/en";
import { REAL_LOCALES_PRAGMA, englishOnlyDictionaries } from "../test-dictionaries";

describe("English-only dictionaries in renderer tests", () => {
	it("hands this file, which has no pragma, the real English dictionary", () => {
		expect(LOCALE_DICTIONARIES.en).toBe(en);
	});

	// A test that needs Russian must fail naming the fix, never pass on English text.
	it("throws on any other locale, naming the pragma", () => {
		expect(() => LOCALE_DICTIONARIES.ru).toThrow(REAL_LOCALES_PRAGMA);
		expect(() => englishOnlyDictionaries(en)["pt-BR"]).toThrow(/"pt-BR"/);
	});

	it("lists every locale, so iterating them is loud too", () => {
		expect(Object.keys(englishOnlyDictionaries(en))).toEqual(Object.keys(LOCALE_DICTIONARIES));
		expect(() => Object.values(LOCALE_DICTIONARIES)).toThrow(REAL_LOCALES_PRAGMA);
	});
});
