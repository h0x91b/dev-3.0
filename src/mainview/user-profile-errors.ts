import type { TFunction } from "./i18n";

const EDIT_ERRORS = {
	"bad-name": "userProfile.error.badName",
	duplicate: "userProfile.error.duplicate",
	full: "userProfile.error.full",
	gone: "userProfile.error.gone",
	stale: "userProfile.error.stale",
	changed: "userProfile.error.changed",
} as const;

/** What a refused or failed profile change says, wherever it was made. */
export function profileEditError(t: TFunction, err: unknown): string {
	const code = /user-profile:([a-z-]+)/.exec(String(err))?.[1];
	return code && code in EDIT_ERRORS ? t(EDIT_ERRORS[code as keyof typeof EDIT_ERRORS]) : t("userProfile.saveFailed", { error: String(err) });
}
