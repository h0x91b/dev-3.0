export type Locale = "en" | "ru" | "es" | "pt-BR";

export const ALL_LOCALES: Locale[] = ["en", "ru", "es", "pt-BR"];

export const LOCALE_LABELS: Record<Locale, string> = {
	en: "English",
	ru: "Русский",
	es: "Español",
	"pt-BR": "Português (Brasil)",
};
