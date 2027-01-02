import { type HarnessEffortDefaults, type HarnessModelOption, type HarnessModelRef, isHarnessThinkingLevel } from "../../shared/harness-conversation";
/**
 * dev3 harness accounts on disk: `<root>/accounts.json` and one agent dir per account,
 * `<root>/<id>/` (the harness worker's `PI_CODING_AGENT_DIR`: auth.json, models.json, settings.json).
 * `<root>` is `~/.dev3.0/harness-accounts`, a path no terminal agent's account code reads or writes:
 * a sign-in here never touches `agent-accounts/` or `~/.pi`, and theirs never land here.
 * See decisions/2026/12/12/dev3-harness-account-kind.md.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { codexLoginKey, parseCodexIdentity } from "../../shared/agent-accounts";
import { AWS_FILE_ENV_KEYS, bedrockProfileEnv } from "../../shared/aws-profiles";
import { modelContext } from "../../shared/harness-context-budget";
import { contextPoints, type HarnessContextLimitsSetting, type HarnessContextLimitsState, parseContextLimitsSetting } from "../../shared/harness-context-limits";
import { type HarnessAccountInfo, type HarnessAccountsState, harnessSignInName, isSubscriptionSignIn, parseHarnessSignIns, providerFamily, type HarnessSignIn } from "../../shared/harness-accounts";
import { createLogger } from "../logger";
import { DEV3_HOME } from "../paths";
import { PROFILE_FILE, oauthAccessTokens, openaiProfile, readProfiles } from "./profile-store";
import type { HarnessModelInfo } from "./protocol";
import type { HarnessAccount } from "./runner";
import { borrowedOf, codexSignInEnd, forgetBorrow, noteBorrow } from "./borrowed-codex";
import { unchangedRead } from "./unchanged-read";

const log = createLogger("harness-accounts");

export function defaultHarnessAccountsRoot(): string {
	return join(DEV3_HOME, "harness-accounts");
}

interface RegistryEntry {
	id: string;
	label: string;
	/** Who chose `label`. An older dev3 drops it when it rewrites the file; `isAutomaticAccountName` decides then. */
	named?: "auto" | "user";
	createdAt: number;
}

interface Registry {
	version: 1;
	defaultId: string | null;
	accounts: RegistryEntry[];
}

/** Ids are minted here as UUIDs; anything else is refused before it becomes a path segment. */
function isSafeId(id: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id);
}

export function harnessAccountDir(root: string, id: string): string {
	if (!isSafeId(id)) throw new Error(`Invalid harness account id: ${id}`);
	return join(root, id);
}

function registryFile(root: string): string {
	return join(root, "accounts.json");
}

/**
 * Only a missing file is an empty registry. One that exists but cannot be read or parsed, or that a
 * newer dev3 wrote in another shape, throws: nothing may be swept or rewritten from a guess.
 */
function loadRegistry(root: string): Registry {
	const file = registryFile(root);
	const read = unchangedRead([file], () => readRegistry(file));
	return { ...read, accounts: read.accounts.map((account) => ({ ...account })) };
}

function readRegistry(file: string): Registry {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		return withoutRegistry(file, error);
	}
	return parseRegistry(file, text);
}

function withoutRegistry(file: string, error: unknown): Registry {
	if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, defaultId: null, accounts: [] };
	throw unreadableRegistry(file, error);
}

/** The registered accounts for a poll, read off this thread. Throws as {@link listHarnessAccounts} does. */
export async function readHarnessAccountIds(root: string = defaultHarnessAccountsRoot()): Promise<string[]> {
	const file = registryFile(root);
	const { accounts } = await readFile(file, "utf8").then((text) => parseRegistry(file, text), (error) => withoutRegistry(file, error));
	return accounts.map(({ id }) => id);
}

function parseRegistry(file: string, text: string): Registry {
	let data: { version?: unknown; defaultId?: unknown; accounts?: unknown };
	try {
		data = JSON.parse(text);
	} catch (error) {
		throw unreadableRegistry(file, error);
	}
	if (!data || typeof data !== "object" || data.version !== 1 || !Array.isArray(data.accounts)) throw unreadableRegistry(file, "unknown format");
	const accounts = (data.accounts as { id?: unknown; label?: unknown; named?: unknown; createdAt?: unknown }[]).flatMap((a): RegistryEntry[] =>
		typeof a?.id === "string" && isSafeId(a.id)
			? [{ id: a.id, ...(typeof a.label === "string" && a.label.trim() ? { label: a.label, ...(a.named === "auto" || a.named === "user" ? { named: a.named } : {}) } : { label: a.id, named: "auto" }), createdAt: typeof a.createdAt === "number" ? a.createdAt : 0 }]
			: [],
	);
	const defaultId = typeof data.defaultId === "string" && accounts.some((a) => a.id === data.defaultId) ? data.defaultId : null;
	return { version: 1, defaultId, accounts };
}

function unreadableRegistry(file: string, cause: unknown): Error {
	const reason = typeof cause === "string" ? cause : String((cause as Error)?.message ?? cause);
	return new Error(`Cannot read the dev3 harness accounts file ${file} (${reason}); nothing was changed`);
}

function saveRegistry(root: string, registry: Registry): void {
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const target = registryFile(root);
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(registry, null, 2), { mode: 0o600 });
	renameSync(tmp, target);
}

/** dev3's own file in the account dir: pi never reads it, and it goes with the account. */
const CONTEXT_LIMITS_FILE = "dev3-context-limits.json";

function readJson(file: string): unknown {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

/** The account's context limits (H10c); a missing or unreadable file reads as none set. */
export function readHarnessContextLimits(id: string, root: string = defaultHarnessAccountsRoot()): HarnessContextLimitsSetting {
	return parseContextLimitsSetting(readJson(join(harnessAccountDir(root, id), CONTEXT_LIMITS_FILE)));
}

export function writeHarnessContextLimits(id: string, setting: HarnessContextLimitsSetting, root: string = defaultHarnessAccountsRoot()): HarnessContextLimitsSetting {
	const clean = parseContextLimitsSetting(setting);
	const target = join(harnessAccountDir(root, id), CONTEXT_LIMITS_FILE);
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(clean, null, 2), { mode: 0o600 });
	renameSync(tmp, target);
	return clean;
}

const tokenCount = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** The thresholds the account's own pi settings set explicitly, which win over dev3's hard limit (H10b). */
export function readPiCompactionReserve(id: string, root: string = defaultHarnessAccountsRoot()): HarnessContextLimitsState["piReserve"] {
	const settings = readJson(join(harnessAccountDir(root, id), "settings.json")) as { compaction?: { reserveTokens?: unknown; modelOverrides?: Record<string, { reserveTokens?: unknown } | undefined> } } | null;
	const compaction = settings && typeof settings === "object" ? settings.compaction : undefined;
	const models: Record<string, number> = {};
	for (const [key, value] of Object.entries(compaction?.modelOverrides ?? {})) {
		const reserve = tokenCount(value?.reserveTokens);
		if (reserve !== null) models[key] = reserve;
	}
	return { global: tokenCount(compaction?.reserveTokens), models };
}

/** The account's own pi settings switched automatic compaction off. */
export function piCompactionOff(id: string, root: string = defaultHarnessAccountsRoot()): boolean {
	const settings = readJson(join(harnessAccountDir(root, id), "settings.json")) as { compaction?: { enabled?: unknown } } | null;
	return settings?.compaction?.enabled === false;
}

/**
 * The account's models with their token limits, so a view knows them before a first turn: what the user's own may reach
 * for each, and the points it runs on without any.
 */
export function withContextLimits<M extends ListedModel>(models: readonly M[], id: string, root: string = defaultHarnessAccountsRoot()): (Omit<M, "most"> & Pick<HarnessModelOption, "limits" | "context">)[] {
	const setting = readHarnessContextLimits(id, root);
	const reserve = readPiCompactionReserve(id, root);
	const off = piCompactionOff(id, root);
	return models.map(({ most, ...model }) => {
		if (!model.contextWindow) return model;
		const key = `${model.provider}/${model.id}`;
		const pi = { off, reserve: reserve.models[key] ?? reserve.global };
		const context = modelContext(setting, key, { window: model.contextWindow, chatgptAstra: model.chatgptAstra === true, ...(most ? { most: most.tokens, mostFrom: most.from } : {}), pi });
		const limits = contextPoints(setting, key, model.contextWindow, pi, model.chatgptAstra === true);
		return { ...model, context, limits };
	});
}

/** A listed model, with the most it may be given where the worker names that apart from its window. */
type ListedModel = Pick<HarnessModelInfo, "provider" | "id" | "contextWindow" | "chatgptAstra" | "most">;

/** The account's sign-ins, from its own auth.json; an owner the token does not name comes from dev3's profile lookup. */
export function readHarnessSignIns(root: string, id: string): HarnessSignIn[] {
	const own = accountFiles(root, id).signIns.map((signIn) => ({ ...signIn }));
	const borrowed = borrowedOf(harnessAccountDir(root, id))?.signIn;
	return borrowed ? [...own, borrowed] : own;
}

/**
 * Provider → which subscription its sign-in spends, for telling that a terminal agent's login spends the same one. Only
 * where the provider named both the person and the organization or workspace: an email proves nothing. Host only, never sent on.
 */
export function harnessSubscriptionKeys(root: string, id: string): Readonly<Record<string, string>> {
	const { subscriptions } = accountFiles(root, id);
	const borrowed = borrowedOf(harnessAccountDir(root, id))?.subscription;
	return borrowed ? { ...subscriptions, "openai-codex": borrowed } : subscriptions;
}

/**
 * Tells the account's API key for a provider family from any other put in its place; null without one. Host only, and
 * too short to say anything of the key.
 */
export function harnessKeyPrint(id: string, family: string, root: string = defaultHarnessAccountsRoot()): string | null {
	const auth = readJson(join(harnessAccountDir(root, id), "auth.json")) as Record<string, unknown> | null;
	const keys = readHarnessSignIns(root, id).filter(({ provider, type }) => providerFamily(provider) === family && !isSubscriptionSignIn(provider, type)).map(({ provider }) => [provider, auth?.[provider] ?? null]);
	return keys.length ? createHash("sha256").update(JSON.stringify(keys)).digest("hex").slice(0, 16) : null;
}

const KEY_REPLACED_FILE = "dev3-key-replaced.json";
/** By provider family: the key the user put there through dev3, and the ones it came after, each as `harnessKeyPrint`. */
type ReplacedKeys = Record<string, { to: string; from: string[] } | undefined>;

/** The print a new API key for `provider` would take the place of; null when the account has no such key. */
export function harnessKeyInPlace(id: string, provider: string, root: string = defaultHarnessAccountsRoot()): string | null {
	const held = (readJson(join(harnessAccountDir(root, id), "auth.json")) as Record<string, { type?: unknown; key?: unknown } | undefined> | null)?.[provider];
	return held?.type === "api_key" && typeof held.key === "string" && held.key ? harnessKeyPrint(id, providerFamily(provider), root) : null;
}

/** The user replaced the key `before` in dev3: what it was allowed to pay for, the new one pays. A file changed past dev3 never gets here. */
export function noteHarnessKeyReplaced(id: string, provider: string, before: string, root: string = defaultHarnessAccountsRoot()): void {
	const to = harnessKeyInPlace(id, provider, root);
	if (!to || to === before) return;
	const file = join(harnessAccountDir(root, id), KEY_REPLACED_FILE);
	const family = providerFamily(provider);
	const all = (readJson(file) ?? {}) as ReplacedKeys;
	const earlier = all[family]?.to === before ? all[family].from : [];
	const temp = `${file}.${randomUUID()}.tmp`;
	writeFileSync(temp, JSON.stringify({ ...all, [family]: { to, from: [...new Set([...earlier, before])] } }), { mode: 0o600 });
	renameSync(temp, file);
}

/** Whether what the user allowed the key `print` stands for the one there now: the same key, or the one they replaced it with in dev3. */
export function harnessKeyStands(id: string, family: string, print: string, root: string = defaultHarnessAccountsRoot()): boolean {
	const now = harnessKeyPrint(id, family, root);
	if (!now || now === print) return !!now;
	const replaced = (readJson(join(harnessAccountDir(root, id), KEY_REPLACED_FILE)) as ReplacedKeys | null)?.[family];
	return replaced?.to === now && replaced.from.includes(print);
}

interface AccountFiles {
	signIns: HarnessSignIn[];
	subscriptions: Record<string, string>;
}

function accountFiles(root: string, id: string): AccountFiles {
	const dir = harnessAccountDir(root, id);
	return unchangedRead([join(dir, "auth.json"), join(dir, PROFILE_FILE)], () => readAccountFiles(dir));
}

function readAccountFiles(dir: string): AccountFiles {
	let auth: Record<string, { access?: unknown } | undefined>;
	try {
		auth = JSON.parse(readFileSync(join(dir, "auth.json"), "utf8"));
	} catch {
		return { signIns: [], subscriptions: {} };
	}
	const looked = readProfiles(dir);
	const signIns = readSignIns(dir, parseHarnessSignIns(auth), looked);
	const oauth = (provider: string) => signIns.some((signIn) => signIn.provider === provider && signIn.type === "oauth");
	const claude = oauth("anthropic") ? looked.anthropic?.subscription : null;
	const access = auth?.["openai-codex"]?.access;
	// The token itself names the workspace and the person, under the same claims as a terminal Codex login's.
	const codex = oauth("openai-codex") && typeof access === "string" ? codexLoginKey(parseCodexIdentity({ tokens: { id_token: access } })) : null;
	return { signIns, subscriptions: { ...(claude ? { anthropic: claude } : {}), ...(codex ? { "openai-codex": codex } : {}) } };
}

function readSignIns(dir: string, signIns: HarnessSignIn[], looked: ReturnType<typeof readProfiles>): HarnessSignIn[] {
	return signIns.map((signIn) => {
		if (signIn.type !== "oauth") return signIn;
		const chatgpt = signIn.provider === "openai";
		const profile = chatgpt ? openaiProfile(looked, oauthAccessTokens(dir).openai?.access) : looked[signIn.provider];
		if (chatgpt && !profile && !signIn.email) return { ...signIn, signInAgain: true };
		const { email, team, planLabel } = profile ?? {};
		return { ...(email ? { email } : {}), ...(team ? { team } : {}), ...(planLabel ? { planLabel } : {}), ...signIn };
	});
}

function borrowedPart(root: string, id: string): Pick<HarnessAccountInfo, "borrowed"> {
	const borrowed = borrowedOf(harnessAccountDir(root, id))?.state;
	return borrowed ? { borrowed } : {};
}

export function listHarnessAccounts(root: string = defaultHarnessAccountsRoot()): HarnessAccountsState {
	const registry = loadRegistry(root);
	const accounts: HarnessAccountInfo[] = registry.accounts.map((entry) => ({ ...entry, signIns: readHarnessSignIns(root, entry.id), ...borrowedPart(root, entry.id) }));
	return { accounts, defaultId: registry.defaultId };
}

/** The ids alone; none when the registry cannot be read. */
export function registeredHarnessAccountIds(root: string = defaultHarnessAccountsRoot()): string[] {
	try {
		return loadRegistry(root).accounts.map(({ id }) => id);
	} catch {
		return [];
	}
}

export function isRegisteredHarnessAccount(id: string, root: string = defaultHarnessAccountsRoot()): boolean {
	return loadRegistry(root).accounts.some((a) => a.id === id);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Far past the sign-in time cap, so another running dev3's sign-in in progress is never swept. */
const ABANDONED_DIR_AGE_MS = 24 * 60 * 60 * 1000;

/** A sign-in the app quit or crashed in leaves an unregistered dir; clear the old ones. */
function sweepAbandonedAccountDirs(root: string, registered: ReadonlySet<string>, now: number): void {
	let entries: string[];
	try {
		entries = readdirSync(root);
	} catch {
		return;
	}
	for (const id of entries) {
		if (!UUID.test(id) || registered.has(id)) continue;
		const dir = join(root, id);
		try {
			if (statSync(dir).isDirectory() && now - statSync(dir).mtimeMs > ABANDONED_DIR_AGE_MS) rmSync(dir, { recursive: true, force: true });
		} catch {
			// Gone already, or not ours to read: leave it.
		}
	}
}

/**
 * A fresh, unregistered agent dir: a new account exists only once a sign-in in it succeeds.
 * Throws on an unreadable registry, before anything is swept or created.
 */
export function createHarnessAccountDir(root: string = defaultHarnessAccountsRoot(), now: number = Date.now()): string {
	sweepAbandonedAccountDirs(root, new Set(loadRegistry(root).accounts.map((a) => a.id)), now);
	const id = randomUUID();
	mkdirSync(harnessAccountDir(root, id), { recursive: true, mode: 0o700 });
	return id;
}

/** Drops an unregistered dir a sign-in left behind (cancelled, failed). A registered account is never touched. */
export function discardHarnessAccountDir(id: string, root: string = defaultHarnessAccountsRoot()): void {
	if (isRegisteredHarnessAccount(id, root)) return;
	rmSync(harnessAccountDir(root, id), { recursive: true, force: true });
}

/** `label` is the automatic name of the sign-in that made the account: older versions of dev3 still show it. */
export function registerHarnessAccount(id: string, label: string, root: string = defaultHarnessAccountsRoot()): HarnessAccountInfo {
	const dir = harnessAccountDir(root, id);
	if (!existsSync(dir)) throw new Error(`No harness account dir for ${id}`);
	const registry = loadRegistry(root);
	let entry = registry.accounts.find((a) => a.id === id);
	if (!entry) {
		entry = { id, label: label.trim() || id, named: "auto", createdAt: Date.now() };
		registry.accounts.push(entry);
		registry.defaultId ??= id;
		saveRegistry(root, registry);
	}
	return { ...entry, signIns: readHarnessSignIns(root, id) };
}

/** Whether Codex's sign-in may be offered: it lasts long enough, and dev3 has no account of its own. */
export function canBorrowCodex(root: string = defaultHarnessAccountsRoot()): boolean {
	return !listHarnessAccounts(root).accounts.some((account) => account.signIns.length > 0 || account.borrowed) && codexSignInEnd() !== null;
}

/** An account on Codex's own sign-in, made on the user's click alone. Null when it can no longer be offered. */
export function borrowCodexSignIn(root: string = defaultHarnessAccountsRoot()): string | null {
	if (!canBorrowCodex(root)) return null;
	const id = createHarnessAccountDir(root);
	try {
		noteBorrow(harnessAccountDir(root, id));
		registerHarnessAccount(id, "ChatGPT (Codex)", root);
		setDefaultHarnessAccount(id, root);
		return id;
	} catch (error) {
		discardHarnessAccountDir(id, root);
		throw error;
	}
}

/** Once the account has a ChatGPT sign-in of its own, Codex's is not needed. */
export function endBorrowOnOwnSignIn(id: string, root: string = defaultHarnessAccountsRoot()): void {
	if (accountFiles(root, id).signIns.some(({ provider, type }) => type === "oauth" && (provider === "openai-codex" || provider === "openai"))) forgetBorrow(harnessAccountDir(root, id));
}

function update(root: string, mutate: (registry: Registry) => void): void {
	const registry = loadRegistry(root);
	mutate(registry);
	saveRegistry(root, registry);
}

/** The user's own name for the account; an empty one takes it back, and the account goes by its sign-ins alone. */
export function renameHarnessAccount(id: string, label: string, root: string = defaultHarnessAccountsRoot()): void {
	const typed = label.trim();
	update(root, (registry) => {
		const entry = registry.accounts.find((a) => a.id === id);
		if (!entry) throw new Error(`Unknown harness account ${id}`);
		const [signIn] = typed ? [] : readHarnessSignIns(root, id);
		entry.label = typed || (signIn ? harnessSignInName(signIn) : id);
		entry.named = typed ? "user" : "auto";
	});
}

export function setDefaultHarnessAccount(id: string, root: string = defaultHarnessAccountsRoot()): void {
	update(root, (registry) => {
		if (!registry.accounts.some((a) => a.id === id)) throw new Error(`Unknown harness account ${id}`);
		registry.defaultId = id;
	});
}

/** Unregisters the account and deletes its dir: its sign-ins go with it. */
export function removeHarnessAccount(id: string, root: string = defaultHarnessAccountsRoot()): void {
	const dir = harnessAccountDir(root, id);
	update(root, (registry) => {
		registry.accounts = registry.accounts.filter((a) => a.id !== id);
		if (registry.defaultId === id) registry.defaultId = registry.accounts[0]?.id ?? null;
	});
	rmSync(dir, { recursive: true, force: true });
}

/**
 * The AWS file variables a Bedrock profile sign-in stored. pi passes a credential's env per request,
 * but the AWS SDK finds its config and credentials files through `process.env` only, so the worker must carry them.
 */
export function bedrockWorkerEnv(agentDir: string): Record<string, string> {
	let auth: unknown;
	try {
		auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") log.warn("Could not read a dev3 harness account's auth.json for its AWS files", { agentDir, error: String((error as Error)?.message ?? error) });
		return {};
	}
	const env = (auth as { "amazon-bedrock"?: { env?: unknown } } | null)?.["amazon-bedrock"]?.env;
	const stored = bedrockProfileEnv(env);
	return Object.fromEntries(AWS_FILE_ENV_KEYS.flatMap((key) => (stored[key] ? [[key, stored[key]]] : [])));
}

/** A dev3 harness account's agent dir; never a terminal agent's account, whose env it would inherit. */
export async function harnessAccount(accountId: string, root: string = defaultHarnessAccountsRoot()): Promise<HarnessAccount> {
	if (!isRegisteredHarnessAccount(accountId, root)) throw new Error(`Unknown dev3 harness account ${accountId}`);
	const agentDir = harnessAccountDir(root, accountId);
	const env = bedrockWorkerEnv(agentDir);
	return Object.keys(env).length > 0 ? { id: accountId, agentDir, env } : { id: accountId, agentDir };
}

/** The composer's accounts: dev3 harness accounts only. */
export function harnessComposerAccounts(root: string = defaultHarnessAccountsRoot()) {
	const { accounts, defaultId } = listHarnessAccounts(root);
	return {
		accounts: accounts.map((account) => ({
			id: account.id,
			label: account.label,
			...(account.named ? { named: account.named } : {}),
			signedIn: account.signIns.length > 0,
			signIns: account.signIns,
			...(account.borrowed ? { borrowed: account.borrowed } : {}),
		})),
		activeId: defaultId,
	};
}

/** What Default runs as on this account: pi's `defaultThinkingLevel` and `modelThinkingLevels` in its settings.json. */
export function harnessAccountEffortDefaults(agentDir: string): HarnessEffortDefaults {
	const defaults: HarnessEffortDefaults = { global: null, models: {} };
	try {
		const file = join(agentDir, "settings.json");
		if (!existsSync(file)) return defaults;
		const settings = JSON.parse(readFileSync(file, "utf8")) as { defaultThinkingLevel?: unknown; modelThinkingLevels?: unknown };
		if (isHarnessThinkingLevel(settings.defaultThinkingLevel)) defaults.global = settings.defaultThinkingLevel;
		if (settings.modelThinkingLevels && typeof settings.modelThinkingLevels === "object") {
			for (const [key, level] of Object.entries(settings.modelThinkingLevels)) if (isHarnessThinkingLevel(level)) defaults.models[key] = level;
		}
	} catch {
		// Unreadable settings: pi falls back to its own default too.
	}
	return defaults;
}

/** The account's startup model in its settings.json (`defaultProvider` + `defaultModel`). */
export function harnessAccountDefaultModel(agentDir: string): HarnessModelRef | null {
	const file = join(agentDir, "settings.json");
	try {
		if (!existsSync(file)) return null;
		const settings = JSON.parse(readFileSync(file, "utf8")) as { defaultProvider?: unknown; defaultModel?: unknown };
		const { defaultProvider: provider, defaultModel: id } = settings;
		return typeof provider === "string" && provider && typeof id === "string" && id ? { provider, id } : null;
	} catch {
		return null;
	}
}
