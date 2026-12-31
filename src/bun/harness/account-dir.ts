/**
 * What a harness turn takes from the account's agent dir (`~/.dev3.0/harness-accounts/<id>/`), which any agent of
 * that account can write. pi would run code named there on every turn; the turn reads none of it (review 2591).
 * Worker-side, no pi import.
 */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withBorrowed } from "./borrowed-codex";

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
 * Why the worker must not build a model runtime for this account: its `auth.json` or `models.json` holds a
 * `"!command"` value, which pi runs to resolve a key or header, or does not parse as strict JSON. pi reads
 * `models.json` with comments and trailing commas, so a file dev3 cannot check is refused, never skipped. dev3's own
 * sign-in writes strict JSON and never a command.
 */
export function configCommandRefusal(agentDir: string): string | null {
	for (const name of ["auth.json", "models.json"]) {
		const file = join(agentDir, name);
		if (!existsSync(file)) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return `This account's ${name} is not plain JSON (${reason}), so dev3 cannot check it for commands. Fix or remove ${name}.`;
		}
		const found = findConfigCommand(parsed);
		if (found) {
			return `This account's ${name} runs a shell command to resolve "${found}" (a value starting with "!"). dev3 does not run commands from account files: replace it with the value itself, or remove ${name} and sign in again.`;
		}
	}
	return null;
}

/** An account whose files `configCommandRefusal` refuses; the message says what to fix. */
export class AccountFilesRefused extends Error {}

type ModelRuntimeFactory<R> = { create(options: { authPath: string; modelsPath: string; refreshOnCreate?: boolean }): Promise<R> };

/**
 * The only way the worker builds pi's `ModelRuntime` for an account: a turn, the model list and a sign-in alike.
 * Creating one may resolve every key in `auth.json`, so the files are checked first, each time.
 * `ownOnly`: without a sign-in the account borrows, for writing one of its own.
 */
export async function createAccountRuntime<R>(runtime: ModelRuntimeFactory<R>, agentDir: string, { ownOnly, ...options }: { refreshOnCreate?: boolean; ownOnly?: boolean } = {}): Promise<R> {
	const refusal = configCommandRefusal(agentDir);
	if (refusal) throw new AccountFilesRefused(refusal);
	const created = await runtime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"), ...options });
	const { credentials } = created as { credentials?: { store: Parameters<typeof withBorrowed>[0] } };
	if (credentials && !ownOnly) credentials.store = withBorrowed(credentials.store, agentDir);
	return created;
}

/** pi's own model lists from the network, kept beside `models.json`; pi writes `{}` when it has none. */
function hasStoredCatalogs(agentDir: string): boolean {
	return (statSync(join(agentDir, "models-store.json"), { throwIfNoEntry: false })?.size ?? 0) > "{}".length;
}

/**
 * `createAccountRuntime` plus the models dev3 adds (`addModels`), without pi's pass over every provider's sign-in: pi
 * makes one at creation and one more in the background for each `registerProvider`. Nobody is signed in on the result
 * until the caller's one `getAvailable()`. Never shared or kept: a turn changes its runtime, and the files may change.
 * Decision: `decisions/2026/12/24/one-sign-in-pass-per-turn.md`.
 */
export async function createExtendedRuntime<R extends { refresh(...args: never[]): Promise<{ aborted: boolean; errors: ReadonlyMap<string, Error> }> }>(
	runtime: ModelRuntimeFactory<R>,
	agentDir: string,
	addModels: (runtime: R) => Promise<void> | void,
): Promise<R> {
	const created = await createAccountRuntime(runtime, agentDir, { refreshOnCreate: hasStoredCatalogs(agentDir) });
	const { refresh } = created;
	created.refresh = async () => ({ aborted: false, errors: new Map() });
	try {
		await addModels(created);
	} finally {
		created.refresh = refresh;
	}
	return created;
}

/** Where pi found a provider's credential, as `ModelRuntime.getProviderAuthStatus` reports it. */
export type ProviderAuthSource = "stored" | "runtime" | "environment" | "fallback" | "models_json_key" | "models_json_command";

/** Sources that are the account's own: its auth.json, its models.json, or a key set on its runtime. */
const ACCOUNT_AUTH_SOURCES: ReadonlySet<string> = new Set(["stored", "runtime", "models_json_key", "models_json_command"]);

/**
 * The account's models: only those of providers it holds a credential for itself. pi also counts an env key
 * (`environment`) and an extension-registered key (`fallback`), and neither is this account's.
 */
export function signedInModels<M extends { provider: string }>(
	available: readonly M[],
	authStatus: (providerId: string) => { configured: boolean; source?: ProviderAuthSource },
): M[] {
	return available.filter((model) => {
		const status = authStatus(model.provider);
		return status.configured && status.source !== undefined && ACCOUNT_AUTH_SOURCES.has(status.source);
	});
}

/**
 * Sign-out for an account `configCommandRefusal` refuses (review 2591 C-N2). pi's logout only deletes the provider's
 * entry, so this drops it from a strict-JSON auth.json directly, without the runtime that would resolve its commands.
 * Throws when auth.json is a symlink or not a plain JSON object: nothing dev3 can edit safely.
 * pi's `auth.json.lock` is not taken: a refused account has no runtime anywhere in dev3 that could write it meanwhile.
 */
export function signOutWithoutRuntime(agentDir: string, providerId: string, tempPath = (file: string) => `${file}.sign-out-${randomUUID()}`): void {
	const file = join(agentDir, "auth.json");
	let stat: ReturnType<typeof lstatSync>;
	try {
		stat = lstatSync(file);
	} catch {
		return;
	}
	// Writing through a link would edit a file outside the account dir; replacing it would detach the account.
	if (stat.isSymbolicLink()) throw new Error("auth.json is a symbolic link, which dev3 does not edit: remove that provider from the file it points to");
	const parsed: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("auth.json is not a JSON object");
	if (!Object.prototype.hasOwnProperty.call(parsed, providerId)) return;
	const { [providerId]: _signedOut, ...rest } = parsed as Record<string, unknown>;
	const tmp = tempPath(file);
	// "wx" (O_EXCL) refuses any existing path, a planted symlink included (review 2599 W1).
	writeFileSync(tmp, `${JSON.stringify(rest, null, 2)}\n`, { mode: 0o600, flag: "wx" });
	try {
		renameSync(tmp, file);
	} catch (error) {
		try {
			unlinkSync(tmp);
		} catch {
			// Already gone: nothing to clean up.
		}
		throw error;
	}
}
