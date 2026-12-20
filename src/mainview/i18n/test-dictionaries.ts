import { ALL_LOCALES, type Locale } from "./types";

/** A renderer test file that renders or checks a non-English locale carries this comment. */
export const REAL_LOCALES_PRAGMA = "dev3-test: real-locales";

/**
 * The dictionaries renderer tests get by default: English, and a loud error for any other
 * locale, so a test that needs one fails naming the fix instead of passing on English text.
 */
export function englishOnlyDictionaries(en: Record<string, string>): Record<Locale, Record<string, string>> {
	const dictionaries = { en } as Record<Locale, Record<string, string>>;
	for (const locale of ALL_LOCALES) {
		if (locale === "en") continue;
		Object.defineProperty(dictionaries, locale, {
			enumerable: true,
			get() {
				throw new Error(
					`This test reads the "${locale}" dictionary, which renderer tests do not load by default. ` +
						`Add the comment "// ${REAL_LOCALES_PRAGMA}" to the test file.`,
				);
			},
		});
	}
	return dictionaries;
}
