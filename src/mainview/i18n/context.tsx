import {
	createContext,
	useContext,
	useState,
	useCallback,
	useMemo,
	type ReactNode,
} from "react";
import { ALL_LOCALES, type Locale } from "./types";
import type { TranslationKey } from "./translations/en";
import en from "./translations/en";
import ru from "./translations/ru";
import es from "./translations/es";
import ptBR from "./translations/pt-BR";
import { interpolate, getPluralForm } from "./interpolate";
import { markMissingKey, warnMissingKey } from "./missing-key";

const STORAGE_KEY = "dev3-locale";

const translationSets: Record<Locale, Record<string, string>> = { en, ru, es, "pt-BR": ptBR };

export type TFunction = {
	(key: TranslationKey, vars?: Record<string, string | number>): string;
	plural(
		baseKey: string,
		count: number,
		vars?: Record<string, string | number>,
	): string;
};

interface I18nContextValue {
	locale: Locale;
	setLocale: (locale: Locale) => void;
	t: TFunction;
}

const I18nContext = createContext<I18nContextValue | null>(null);

/** Live snapshot of the provider's `t`, kept for pure non-React modules that
 *  cannot call a hook (see `translate` below). */
let activeT: TFunction | null = null;
let activeLocale: Locale = "en";

/** The provider's locale, for pure modules that hold only a `t` (a slot item's `title(t)`). */
export function currentLocale(): Locale {
	return activeLocale;
}

/** Locale-aware lookup for pure modules (e.g. `utils/agentPicker.ts`) that
 *  produce user-facing labels but hold no React context. Components must keep
 *  using `useT()`; this falls back to English before the provider mounts. */
export function translate(
	key: TranslationKey,
	vars?: Record<string, string | number>,
): string {
	if (activeT) return activeT(key, vars);
	const template = (en as Record<string, string>)[key];
	if (template === undefined) {
		warnMissingKey(key, "en", "missing");
		return markMissingKey(key);
	}
	return vars ? interpolate(template, vars) : template;
}

/** A lookup in one named locale, whatever the UI shows now: for text stored once in every language (a palette title). */
export function translateIn(locale: Locale, key: TranslationKey, vars?: Record<string, string | number>): string {
	const template = translationSets[locale][key] ?? (en as Record<string, string>)[key];
	if (template === undefined) return markMissingKey(key);
	return vars ? interpolate(template, vars) : template;
}

/**
 * The language the environment asks for, if we speak it.
 *
 * Matches on the primary subtag only, so `ru-RU`, `ru`, and `es-419` all land on
 * the right set; region variants we do not distinguish. `navigator.languages` is
 * ordered by the user's own preference, so the first hit wins — a machine set to
 * Spanish-then-English gets Spanish, and the reverse gets English.
 */
function primarySubtag(tag: string): string {
	return tag.toLowerCase().split("-")[0];
}

function detectLocale(): Locale | null {
	const nav = typeof navigator === "undefined" ? undefined : navigator;
	const requested = nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : [];
	for (const tag of requested) {
		const primary = primarySubtag(String(tag));
		const match = ALL_LOCALES.find((locale) => primarySubtag(locale) === primary);
		if (match) return match;
	}
	return null;
}

/**
 * An explicit choice always wins; otherwise follow the OS/browser. Detection is
 * deliberately NOT written back to storage: the app is fully translated, so a
 * Russian- or Spanish-speaking newcomer used to land on English and had to know
 * that Settings → Appearance → Language existed before they could find out
 * otherwise. Persisting the guess would then pin them to it after they changed
 * the system language.
 */
export function resolveInitialLocale(): Locale {
	const saved = localStorage.getItem(STORAGE_KEY);
	if (saved && (ALL_LOCALES as string[]).includes(saved)) return saved as Locale;
	return detectLocale() ?? "en";
}

export function I18nProvider({ children }: { children: ReactNode }) {
	const [locale, setLocaleState] = useState<Locale>(resolveInitialLocale);

	const setLocale = useCallback((next: Locale) => {
		setLocaleState(next);
		localStorage.setItem(STORAGE_KEY, next);
		document.documentElement.lang = next;
	}, []);

	const t = useCallback(
		(key: TranslationKey, vars?: Record<string, string | number>) => {
			const own = translationSets[locale][key];
			if (own !== undefined) return vars ? interpolate(own, vars) : own;

			const fallback = (en as Record<string, string>)[key];
			if (fallback !== undefined) {
				warnMissingKey(key, locale, "fallback-to-en");
				return vars ? interpolate(fallback, vars) : fallback;
			}

			warnMissingKey(key, locale, "missing");
			return markMissingKey(key);
		},
		[locale],
	) as TFunction;

	t.plural = (
		baseKey: string,
		count: number,
		vars?: Record<string, string | number>,
	) => {
		const dict = translationSets[locale];
		const enDict = en as Record<string, string>;
		const form = getPluralForm(count, locale);
		const suffixedKey = `${baseKey}_${form}`;

		const exact = dict[suffixedKey];
		if (exact !== undefined) return interpolate(exact, { count, ...vars });

		// The exact plural form is absent — every remaining branch renders a
		// grammatically wrong or wrong-language string, so say so in dev.
		const sameLocaleOther = dict[`${baseKey}_other`];
		if (sameLocaleOther !== undefined) {
			warnMissingKey(suffixedKey, locale, "wrong-plural-form");
			return interpolate(sameLocaleOther, { count, ...vars });
		}

		const english = enDict[suffixedKey] ?? enDict[`${baseKey}_other`];
		if (english !== undefined) {
			warnMissingKey(suffixedKey, locale, "fallback-to-en");
			return interpolate(english, { count, ...vars });
		}

		warnMissingKey(suffixedKey, locale, "missing");
		return markMissingKey(suffixedKey);
	};

	activeT = t;
	activeLocale = locale;
	// A fresh object per render would re-render every translated component whenever the provider does.
	const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

	return (
		<I18nContext.Provider value={value}>
			{children}
		</I18nContext.Provider>
	);
}

export function useT(): TFunction {
	const ctx = useContext(I18nContext);
	if (!ctx) throw new Error("useT() must be used within <I18nProvider>");
	return ctx.t;
}

export function useLocale(): [Locale, (locale: Locale) => void] {
	const ctx = useContext(I18nContext);
	if (!ctx) throw new Error("useLocale() must be used within <I18nProvider>");
	return [ctx.locale, ctx.setLocale];
}
