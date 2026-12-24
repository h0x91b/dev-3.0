/**
 * The last limits each dev3 account's own subscriptions reported, one file per account dir, so they go with the account.
 * Read off the replies of that account's turns only: nothing is asked of a provider, and no terminal agent's data is used.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isSubscriptionSignIn } from "../../shared/harness-accounts";
import { type HarnessUsageReading, mergeUsageWindows, parseUsageWindows } from "../../shared/harness-usage";
import { createLogger } from "../logger";
import { defaultHarnessAccountsRoot, harnessAccountDir, isRegisteredHarnessAccount, readHarnessSignIns } from "./accounts";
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
}

function reading(value: unknown): HarnessUsageReading | null {
	const { capturedAt, windows } = (value ?? {}) as { capturedAt?: unknown; windows?: unknown };
	const known = parseUsageWindows(windows);
	return known.length && typeof capturedAt === "number" ? { capturedAt, windows: known } : null;
}

export function readUsageReadings(accountId: string, root: string = defaultHarnessAccountsRoot()): Readings {
	try {
		const file = JSON.parse(readFileSync(fileOf(accountId, root), "utf8")) as UsageFile | null;
		const others = file?.others && typeof file.others === "object" ? file.others : {};
		return Object.fromEntries(Object.entries({ ...others, [CLAUDE]: file }).flatMap(([provider, value]) => {
			const known = reading(value);
			return known ? [[provider, known]] : [];
		}));
	} catch {
		return {};
	}
}

function writeUsageReadings(accountId: string, root: string, { [CLAUDE]: claude, ...others }: Readings): void {
	const target = fileOf(accountId, root);
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify({ ...claude, ...(Object.keys(others).length ? { others } : {}) } satisfies UsageFile), { mode: 0o600 });
	renameSync(tmp, target);
}

const refusals = new Map<string, number>();
const refusalKey = (accountId: string, provider: string) => `${accountId}\n${provider}`;

/** The provider turned this account's subscription away. In memory: a restart forgets it, and a spent limit is in the reading. */
export function noteHarnessAccountRefused(accountId: string, provider: string, untilMs?: number | null, now: number = Date.now()): void {
	refusals.set(refusalKey(accountId, provider), untilMs && untilMs > now ? untilMs : now + REFUSED_MS);
}

/** Until when the account is out after a refusal; null when it is not. */
export function harnessAccountRefusedUntil(accountId: string, provider: string, now: number = Date.now()): number | null {
	const until = refusals.get(refusalKey(accountId, provider));
	return until !== undefined && until > now ? until : null;
}

export function isHarnessAccountRefused(accountId: string, provider: string): boolean {
	return harnessAccountRefusedUntil(accountId, provider) !== null;
}

/** Bumped when an account's sign-ins change: a turn still on the old credential must not report for the new one. */
const epochs = new Map<string, number>();
const epochOf = (accountId: string) => epochs.get(accountId) ?? 0;

/** The account's sign-ins changed, or it is gone: what was read may be another person's. */
export function forgetUsageReadings(accountId: string, root: string = defaultHarnessAccountsRoot()): void {
	epochs.set(accountId, epochOf(accountId) + 1);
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
			if (event.refused === true) noteHarnessAccountRefused(accountId, provider, typeof event.refusedUntil === "number" ? event.refusedUntil : null);
			else if (event.answered === true) refusals.delete(refusalKey(accountId, provider));
			const windows = parseUsageWindows(event.windows);
			if (windows.length && deps.tracking()) {
				const readings = readUsageReadings(accountId, root);
				writeUsageReadings(accountId, root, { ...readings, [provider]: mergeUsageWindows(readings[provider], windows, Date.now()) });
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
}
