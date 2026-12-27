import { isRestartHeld } from "../../shared/restart-wait";
import type { TFunction } from "../i18n";

/** A failed call's reason for the user: a pending restart in their language, anything else as the host said it. */
export function errorText(t: TFunction, error: unknown): string {
	return isRestartHeld(error) ? t("harness.restartHeld") : String((error as Error | null)?.message ?? error);
}
