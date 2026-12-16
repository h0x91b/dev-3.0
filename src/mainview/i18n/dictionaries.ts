import type { Locale } from "./types";
import en from "./translations/en";
import ru from "./translations/ru";
import es from "./translations/es";
import ptBR from "./translations/pt-BR";

/** Every locale's dictionary. Typed by `Locale`, so a new locale cannot be left out. */
export const LOCALE_DICTIONARIES: Record<Locale, Record<string, string>> = { en, ru, es, "pt-BR": ptBR };
