/**
 * A count next to a noun needs plural forms, and nothing enforced that.
 *
 * `TranslationRecord` checks that a key exists, never that it agrees with the
 * number it renders. So `"{count} commits ahead"` shipped as a flat key and the
 * git row said "1 commits ahead" in English and "1 коммитов позади" in Russian
 * for as long as the string existed. This guard makes the flat case a deliberate,
 * reviewed decision instead of the default.
 */
import { ALL_LOCALES, type Locale } from "../types";
import en from "../translations/en";
import ru from "../translations/ru";
import es from "../translations/es";
import ptBR from "../translations/pt-BR";

const SETS: Record<Locale, Record<string, string>> = { en, ru, es, "pt-BR": ptBR };

describe("plural keys", () => {
	it("keeps the same plural bases in every locale", () => {
		const basesOf = (dict: Record<string, string>) =>
			new Set(
				Object.keys(dict)
					.map((key) => key.match(/^(.*)_(zero|one|two|few|many|other)$/)?.[1])
					.filter((base): base is string => base !== undefined),
			);

		const source = basesOf(en);
		for (const locale of ALL_LOCALES) {
			const own = basesOf(SETS[locale]);
			expect([...source].filter((base) => !own.has(base)), `${locale} is missing plural bases`).toEqual([]);
			expect([...own].filter((base) => !source.has(base)), `${locale} has plural bases en does not`).toEqual([]);
		}
	});
});
