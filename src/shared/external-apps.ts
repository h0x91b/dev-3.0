import { DEFAULT_EXTERNAL_APPS, type ExternalApp } from "./types/global-settings";

export const MAX_EXTERNAL_APPS = 50;
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 128;

const DEFAULT_APP_IDS = new Set(DEFAULT_EXTERNAL_APPS.map((app) => app.id));
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

/**
 * Why `app` cannot be a user-added "Open in…" app, or null when it can. `macAppName` is handed to
 * `open -a` as one argument, so it must be a bare app name: no path, no leading dash that could read
 * as an option. An id must not shadow a built-in one.
 */
export function externalAppProblem(app: unknown): string | null {
	if (typeof app !== "object" || app === null || Array.isArray(app)) return "not an object";
	const { id, name, macAppName } = app as Record<string, unknown>;
	if (typeof id !== "string" || !id || id.length > MAX_ID_LENGTH || CONTROL_CHARS.test(id)) return "invalid id";
	if (DEFAULT_APP_IDS.has(id)) return `id "${id}" belongs to a built-in app`;
	if (typeof name !== "string" || !name.trim() || name.length > MAX_NAME_LENGTH || CONTROL_CHARS.test(name)) return "invalid name";
	if (typeof macAppName !== "string" || !macAppName.trim() || macAppName.length > MAX_NAME_LENGTH) return "invalid app name";
	if (!isPlainAppName(macAppName)) return "the app name must be a plain application name, not a path or an option";
	return null;
}

/**
 * Whether `open -a` receives `macAppName` as a bare app name: no path (an arbitrary `.app` anywhere,
 * a worktree included, would launch), no leading dash that could read as an option, no control characters.
 */
export function isPlainAppName(macAppName: string): boolean {
	return !CONTROL_CHARS.test(macAppName) && !macAppName.includes("/") && !macAppName.trim().startsWith("-");
}

/**
 * The entries of `apps` that can be launched: well-formed, the first of each id, at most
 * `MAX_EXTERNAL_APPS`. Anything that is not a list yields none.
 */
export function launchableExternalApps(apps: unknown): ExternalApp[] {
	if (!Array.isArray(apps)) return [];
	const seen = new Set<string>();
	const result: ExternalApp[] = [];
	for (const app of apps) {
		if (result.length >= MAX_EXTERNAL_APPS) break;
		if (externalAppProblem(app) !== null) continue;
		const { id, name, macAppName } = app as ExternalApp;
		if (seen.has(id)) continue;
		seen.add(id);
		result.push({ id, name, macAppName });
	}
	return result;
}
