import { GIT_MISSING_ERROR } from "../../shared/types";
import type { TFunction } from "../i18n";

/** A host error in the user's language when Git is what is missing, else the error as it came. */
export function gitErrorText(t: TFunction, error: unknown): string {
	const text = String(error);
	return text.includes(GIT_MISSING_ERROR) ? t("git.missing") : text;
}
