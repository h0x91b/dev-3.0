/**
 * What a harness turn takes from the account's agent dir (`~/.dev3.0/harness-accounts/<id>/`), which any agent of
 * that account can write. pi would run code named there on every turn; the turn reads none of it (review 2591).
 * Worker-side, no pi import.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** pi's `SettingsStorage`: one scope's file, read and optionally rewritten under its lock. */
export interface SettingsStorageLike {
	withLock(scope: "global" | "project", fn: (current: string | undefined) => string | undefined): void;
}

/**
 * Settings that make pi load or run code: packages (resolving an `npm:` one spawns `npmCommand`, offline or not),
 * extensions, skills, prompt templates, themes, and the command itself.
 */
export const CODE_SETTINGS: readonly string[] = ["packages", "extensions", "skills", "prompts", "themes", "npmCommand"];

function settingsObject(text: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/**
 * The settings files as pi reads them, without `CODE_SETTINGS`, in both scopes. pi resolves packages from the raw
 * global and project settings, so a merged override cannot stop it; this is the one seam before it parses them. A
 * write pi makes keeps the stripped keys in the file: the user's terminal pi still has them.
 */
export function withoutCodeSettings(inner: SettingsStorageLike): SettingsStorageLike {
	return {
		withLock(scope, fn) {
			inner.withLock(scope, (current) => {
				const parsed = current === undefined ? null : settingsObject(current);
				if (!parsed) return fn(current);
				const held = Object.fromEntries(CODE_SETTINGS.filter((key) => key in parsed).map((key) => [key, parsed[key]]));
				const shown = Object.fromEntries(Object.entries(parsed).filter(([key]) => !CODE_SETTINGS.includes(key)));
				const next = fn(JSON.stringify(shown, null, 2));
				if (next === undefined || Object.keys(held).length === 0) return next;
				const written = settingsObject(next);
				return written ? JSON.stringify({ ...written, ...held }, null, 2) : next;
			});
		},
	};
}

/** The JSON path of the first string a pi config value would run as a shell command (`"!…"`), or null. */
export function findConfigCommand(value: unknown, path = ""): string | null {
	if (typeof value === "string") return value.startsWith("!") ? path || "(root)" : null;
	if (Array.isArray(value)) {
		for (const [index, item] of value.entries()) {
			const found = findConfigCommand(item, `${path}[${index}]`);
			if (found) return found;
		}
		return null;
	}
	if (value && typeof value === "object") {
		for (const [key, item] of Object.entries(value)) {
			const found = findConfigCommand(item, path ? `${path}.${key}` : key);
			if (found) return found;
		}
	}
	return null;
}

/**
 * Why a turn must not start on this account: its `auth.json` or `models.json` holds a `"!command"` value, which pi
 * runs to resolve a key or header. dev3's own sign-in never writes one; an agent that did would run it on every
 * later turn. A file that does not parse is pi's to report.
 */
export function configCommandRefusal(agentDir: string): string | null {
	for (const name of ["auth.json", "models.json"]) {
		const file = join(agentDir, name);
		if (!existsSync(file)) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
		} catch {
			continue;
		}
		const found = findConfigCommand(parsed);
		if (found) {
			return `This account's ${name} runs a shell command to resolve "${found}" (a value starting with "!"). dev3 turns do not run commands from account files: replace it with the value itself, or sign in again.`;
		}
	}
	return null;
}
