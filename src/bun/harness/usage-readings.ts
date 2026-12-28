/**
 * The last limits each dev3 account's own subscriptions reported, one file per account dir, so they go with the account.
 * Read off the replies of that account's turns only: nothing is asked of a provider, and no terminal agent's data is stored here.
 * A decision reads `subscriptionReading`, which adds what a terminal agent learned of the very same subscription.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isSubscriptionSignIn } from "../../shared/harness-accounts";
import { type HarnessUsageReading, mergeUsageWindows, parseUsageWindows, spentUntil } from "../../shared/harness-usage";
import { createLogger } from "../logger";
import { traceBlocking } from "../stall-breadcrumbs";
import { withTerminalUsage } from "../subscription-usage";
import { defaultHarnessAccountsRoot, harnessAccountDir, harnessSubscriptionKeys, isRegisteredHarnessAccount, readHarnessSignIns } from "./accounts";
import type { HarnessEvent } from "./protocol";

const log = createLogger("harness-usage");

const USAGE_FILE = "dev3-limits.json";
const CLAUDE = "anthropic";
/** How long an account whose provider named no reset stays out of Auto after it refused. */
export const REFUSED_MS = 15 * 60_000;

type Readings = Record<string, HarnessUsageReading>;

const fileOf = (accountId: string, root: string) => join(harnessAccountDir(root, accountId), USAGE_FILE);

/** Claude's reading is the file itself, which the usage panel shows; `others` holds every other provider's. */
interface UsageFile extends Partial<HarnessUsageReading> {
	others?: Readings;
	/** Provider id → when it last answered and named no limits. An older dev3 drops it; the next answer writes it again. */
	silent?: Record<string, number>;
}
/** An answer without limits says the same each time, so the file is not rewritten for every reply. */
const SILENT_REWRITE_MS = 10 * 60_000;

function reading(value: unknown): HarnessUsageReading | null {
	const { capturedAt, windows } = (value ?? {}) as { capturedAt?: unknown; windows?: unknown };
	const known = parseUsageWindows(windows);
	return known.length && typeof capturedAt === "number" ? { capturedAt, windows: known } : null;
}

function parseReadings(text: string): Readings {
	const file = JSON.parse(text) as UsageFile | null;
	const others = file?.others && typeof file.others === "object" ? file.others : {};
	return Object.fromEntries(Object.entries({ ...others, [CLAUDE]: file }).flatMap(([provider, value]) => {
		const known = reading(value);
		return known ? [[provider, known]] : [];
	}));
}

function parseSilent(text: string): Record<string, number> {
	const { silent } = JSON.parse(text) as UsageFile;
	return Object.fromEntries(Object.entries(silent ?? {}).filter(([, at]) => typeof at === "number"));
}

/** `parse` of a file's text; an unreadable file says nothing. */
function orNothing<T>(text: () => string, parse: (text: string) => Record<string, T>): Record<string, T> {
	try {
		return parse(text());
	} catch {
		return {};
	}
}

export function readUsageReadings(accountId: string, root: string = defaultHarnessAccountsRoot()): Readings {
	return orNothing(() => readFileSync(fileOf(accountId, root), "utf8"), parseReadings);
}

/** The freshest known limits of the subscription behind a sign-in, from this account's replies or a terminal agent on the same one. */
export function subscriptionReading(accountId: string, provider: string, now: number = Date.now(), root: string = defaultHarnessAccountsRoot()): HarnessUsageReading | null {
	return withTerminalUsage(readUsageReadings(accountId, root)[provider] ?? null, provider, harnessSubscriptionKeys(root, accountId)[provider], now);
}

/** Subscriptions that answered and never named a limit, as some ChatGPT plans do, with the time of that answer. */
export function readSilentProviders(accountId: string, root: string = defaultHarnessAccountsRoot()): Record<string, number> {
	return orNothing(() => readFileSync(fileOf(accountId, root), "utf8"), parseSilent);
}

/** Both of the above in one read, off this thread. */
export async function loadUsageReadings(accountId: string, root: string): Promise<{ readings: Readings; silent: Record<string, number> }> {
	const text = await readFile(fileOf(accountId, root), "utf8").catch(() => "");
	return { readings: orNothing(() => text, parseReadings), silent: orNothing(() => text, parseSilent) };
}

function writeUsageReadings(accountId: string, root: string, { [CLAUDE]: claude, ...others }: Readings, silent: Record<string, number>): void {
	const target = fileOf(accountId, root);
	const tmp = `${target}.${process.pid}.tmp`;
	traceBlocking("harness limits write", () => {
		writeFileSync(tmp, JSON.stringify({ ...claude, ...(Object.keys(others).length ? { others } : {}), ...(Object.keys(silent).length ? { silent } : {}) } satisfies UsageFile), { mode: 0o600 });
		renameSync(tmp, target);
	});
}

/** `at`: when the newest refusal came. Only an answer to a request sent after it says the account is open again. */
interface Refusal {
	at: number;
	until: number;
}
const refusals = new Map<string, Refusal>();
const refusalKey = (accountId: string, provider: string) => `${accountId}\n${provider}`;

/**
 * The provider turned this account's subscription away. In memory: a restart forgets it, and a spent limit is in the reading.
 * Of several refusals the latest time stands. A turn from before the account's sign-ins changed says nothing of the new ones.
 */
export function noteHarnessAccountRefused(accountId: string, provider: string, untilMs?: number | null, { at = Date.now(), turnStartedAt }: { at?: number; turnStartedAt?: number } = {}): void {
	if (turnStartedAt !== undefined && turnStartedAt <= (signInsChangedAt.get(accountId) ?? -Infinity)) return;
	const key = refusalKey(accountId, provider);
	const known = refusals.get(key);
	const until = untilMs && untilMs > at ? untilMs : at + REFUSED_MS;
	refusals.set(key, { at: Math.max(at, known?.at ?? at), until: Math.max(until, known?.until ?? until) });
}

/** Until when the account is out after a refusal; null when it is not. */
export function harnessAccountRefusedUntil(accountId: string, provider: string, now: number = Date.now()): number | null {
	const until = refusals.get(refusalKey(accountId, provider))?.until;
	return until !== undefined && until > now ? until : null;
}

export function isHarnessAccountRefused(accountId: string, provider: string): boolean {
	return harnessAccountRefusedUntil(accountId, provider) !== null;
}

/** Bumped when an account's sign-ins change: a turn still on the old credential must not report for the new one. */
const epochs = new Map<string, number>();
const signInsChangedAt = new Map<string, number>();
const epochOf = (accountId: string) => epochs.get(accountId) ?? 0;

/** The account's sign-ins changed, or it is gone: what was read may be another person's. */
export function forgetUsageReadings(accountId: string, root: string = defaultHarnessAccountsRoot()): void {
	epochs.set(accountId, epochOf(accountId) + 1);
	signInsChangedAt.set(accountId, Date.now());
	for (const key of [...refusals.keys()]) if (key.startsWith(`${accountId}\n`)) refusals.delete(key);
	rmSync(fileOf(accountId, root), { force: true });
}

export interface UsageSinkDeps {
	root?: string;
	/** The user's switch for limit tracking (Settings). */
	tracking: () => boolean;
	changed: () => void;
}

/** Takes the usage events of one turn on `accountId`, for as long as the sign-ins it started with stay. */
export function usageSink(accountId: string, deps: UsageSinkDeps): (event: HarnessEvent) => void {
	const root = deps.root ?? defaultHarnessAccountsRoot();
	const started = epochOf(accountId);
	return (event) => {
		const { provider } = event;
		if (typeof provider !== "string" || epochOf(accountId) !== started) return;
		try {
			// A removed account's dir is gone, and an API key has no limits of its own.
			if (!isRegisteredHarnessAccount(accountId, root)) return;
			if (!readHarnessSignIns(root, accountId).some((signIn) => signIn.provider === provider && isSubscriptionSignIn(provider, signIn.type))) return;
			if (event.refused === true) {
				noteHarnessAccountRefused(accountId, provider, typeof event.refusedUntil === "number" ? event.refusedUntil : null, typeof event.at === "number" ? { at: event.at } : {});
			} else if (isHarnessAccountRefused(accountId, provider)) {
				const key = refusalKey(accountId, provider);
				// Sent before the refusal: neither its answer nor its numbers are newer than that.
				if (typeof event.requestedAt !== "number" || event.requestedAt <= refusals.get(key)!.at) return;
				if (event.answered === true) refusals.delete(key);
			}
			const windows = parseUsageWindows(event.windows);
			if ((windows.length || event.answered === true) && deps.tracking()) {
				const readings = readUsageReadings(accountId, root);
				const { [provider]: silentAt = 0, ...silent } = readSilentProviders(accountId, root);
				const now = Date.now();
				if (windows.length) writeUsageReadings(accountId, root, { ...readings, [provider]: mergeUsageWindows(readings[provider], windows, now) }, silent);
				else if (!readings[provider] && now - silentAt > SILENT_REWRITE_MS) writeUsageReadings(accountId, root, readings, { ...silent, [provider]: now });
			} else {
				// Nothing is kept with tracking off, but an account past its plan still takes no new work by itself.
				const spent = spentUntil({ capturedAt: Date.now(), windows }, Date.now());
				if (spent) noteHarnessAccountRefused(accountId, provider, spent, typeof event.at === "number" ? { at: event.at } : {});
			}
			deps.changed();
		} catch (error) {
			// A reading is a nicety: losing one never fails the turn.
			log.warn("Could not keep a dev3 account's usage reading", { error: String((error as Error)?.message ?? error) });
		}
	};
}

export function _resetUsageReadings(): void {
	refusals.clear();
	epochs.clear();
	signInsChangedAt.clear();
}

/** Until when a subscription is known to be out, by its last reading or a refusal; null when nothing says so. */
export function harnessAccountSpentUntil(accountId: string, provider: string, now: number = Date.now()): number | null {
	const known = subscriptionReading(accountId, provider, now);
	const until = Math.max((known && spentUntil(known, now)) ?? 0, harnessAccountRefusedUntil(accountId, provider, now) ?? 0);
	return until || null;
}
