/** UI kit classes the sign-in dialogs share; their panel carries `.dev3-ui`. */
export const PRIMARY = "primary px-3.5 text-sm";

/** A small action next to a field or a code: raised like the choices, so it does not read as another field. */
export const SMALL_ACTION = "raised-action inline-flex items-center gap-1.5 px-2.5 py-1 text-xs";

export function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
