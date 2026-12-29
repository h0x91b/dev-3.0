/**
 * The last limits each dev3 account's own subscriptions reported, one file per account dir, so they go with the account.
 * Read off the replies of that account's turns only: nothing is asked of a provider, and no terminal agent's data is stored here.
 * A decision or a screen reads `subscription-usage.ts`, which adds what others learned of the very same subscription.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isSubscriptionSignIn } from "../../shared/harness-accounts";
import { type HarnessUsageReading, type HarnessUsageWindow, mergeUsageWindows, parseUsageWindows, spentUntil } from "../../shared/harness-usage";
import { createLogger } from "../logger";
import { traceJob } from "../stall-breadcrumbs";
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
	/** Provider id → when it last answered and named no limits. An older dev3 drops it; the next answer writes it again. */
	silent?: Record<string, number>;
}
/** An answer without limits says the same each time, so the file is not rewritten for every reply. */
const SILENT_REWRITE_MS = 10 * 60_000;
/** Many replies end close together: an account's file is written once for all of them. */
const WRITE_GAP_MS = 5_000;
/** The same numbers again only make the file's reading younger. */
const SAME_REWRITE_MS = 60_000;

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

/** `parse` of a file's text; a broken one says nothing. */
function orNothing<T>(text: () => string, parse: (text: string) => Record<string, T>): Record<string, T> {
	try {
		return parse(text());
	} catch {
		return {};
	}
}

/** What this process learned of an account and its file may not have yet. Every read here adds it, so a number counts at once. */
interface Unwritten {
	readings: Readings;
	silent: Record<string, number>;
	/** A number changed, so the file is to be written. Without, only the time did. */
	due: boolean;
	timer: ReturnType<typeof setTimeout> | null;
	writing: Promise<void> | null;
	/** The file as last read, for the reads during a write: on the disk they could wait with it. */
	found: string;
	writtenAt: number;
	/** This process wrote the file. Gone since means another dev3 forgot the account's readings. */
	inFile: boolean;
	/** The sign-ins changed during a write: what is on disk may be another person's, until that write is over and taken back. */
	forgotten: boolean;
	/** Written on the spot meanwhile: a write under way must not land over it. */
	flushed: boolean;
}
const unwritten = new Map<string, Unwritten>();

interface Known {
	readings: Readings;
	silent: Record<string, number>;
}

const measuredAt = ({ capturedAt, windows }: HarnessUsageReading) => Math.max(capturedAt, ...windows.map((window) => window.measuredAt ?? capturedAt));
/** Several dev3 processes write one file: of two readings the newer stands. */
const newer = (a: HarnessUsageReading | undefined, b: HarnessUsageReading) => (a && measuredAt(a) > measuredAt(b) ? a : b);

function dropForgottenElsewhere(own: Unwritten, text: string): void {
	if (text || !own.inFile) return;
	if (own.timer) clearTimeout(own.timer);
	Object.assign(own, { readings: {}, silent: {}, due: false, timer: null, inFile: false });
}

function withUnwritten(target: string, text: string): Known {
	const own = unwritten.get(target);
	if (own && !own.writing) dropForgottenElsewhere(own, text);
	const file = own?.forgotten ? "" : text;
	const readings = orNothing(() => file, parseReadings);
	for (const [provider, known] of Object.entries(own?.readings ?? {})) readings[provider] = newer(readings[provider], known);
	const silent = { ...orNothing(() => file, parseSilent), ...own?.silent };
	for (const provider of Object.keys(own?.readings ?? {})) delete silent[provider];
	return { readings, silent };
}

function known(accountId: string, root: string): Known & { text: string } {
	const target = fileOf(accountId, root);
	const own = unwritten.get(target);
	if (own?.writing) return { ...withUnwritten(target, own.found), text: own.found };
	let text = "";
	try {
		text = readFileSync(target, "utf8");
	} catch {
		// Never measured, or unreadable: the file says nothing.
	}
	return { ...withUnwritten(target, text), text };
}

export function readUsageReadings(accountId: string, root: string = defaultHarnessAccountsRoot()): Readings {
	return known(accountId, root).readings;
}

/** Subscriptions that answered and never named a limit, as some ChatGPT plans do, with the time of that answer. */
export function readSilentProviders(accountId: string, root: string = defaultHarnessAccountsRoot()): Record<string, number> {
	return known(accountId, root).silent;
}

/** Both of the above in one read, off this thread. */
export async function loadUsageReadings(accountId: string, root: string): Promise<Known> {
	const target = fileOf(accountId, root);
	return withUnwritten(target, await readFile(target, "utf8").catch(() => ""));
}

function fileText({ readings: { [CLAUDE]: claude, ...others }, silent }: Known): string {
	return JSON.stringify({ ...claude, ...(Object.keys(others).length ? { others } : {}), ...(Object.keys(silent).length ? { silent } : {}) } satisfies UsageFile);
}

/**
 * Keeps what a reply said, and writes it off this thread: a rename held it for seconds on a busy disk.
 * See decisions/2026/12/29/limits-and-unsent-text-written-off-thread.md.
 */
function keep(target: string, found: string, { readings = {}, silent = {} }: Partial<Known>, due: boolean): void {
	let own = unwritten.get(target);
	if (!own) unwritten.set(target, (own = { readings: {}, silent: {}, due: false, timer: null, writing: null, found: "", writtenAt: 0, inFile: false, forgotten: false, flushed: false }));
	Object.assign(own.readings, readings);
	Object.assign(own.silent, silent);
	own.due ||= due;
	own.found = found;
	scheduleWrite(target, own);
}

function scheduleWrite(target: string, own: Unwritten): void {
	if (!own.due || own.writing || own.timer) return;
	const wait = own.writtenAt + WRITE_GAP_MS - Date.now();
	if (wait <= 0) return void startWrite(target, own);
	own.timer = setTimeout(() => {
		own.timer = null;
		startWrite(target, own);
	}, Math.min(wait, WRITE_GAP_MS));
	(own.timer as { unref?: () => void }).unref?.();
}

function startWrite(target: string, own: Unwritten): void {
	if (own.writing || !own.due) return;
	own.writing = traceJob("harness limits write", () => write(target, own)).catch((error) => {
		// A reading is a nicety, and the next reply writes it again. A removed account's dir is gone.
		log.warn("Could not keep a dev3 account's usage reading", { error: String((error as { code?: string })?.code ?? "failed") });
	}).then(() => {
		own.writing = null;
		own.writtenAt = Date.now();
		scheduleWrite(target, own);
	});
}

async function write(target: string, own: Unwritten): Promise<void> {
	own.flushed = false;
	const text = await readFile(target, "utf8").catch(() => "");
	dropForgottenElsewhere(own, text);
	own.found = own.forgotten ? "" : text;
	const content = fileText(withUnwritten(target, text));
	own.due = false;
	own.forgotten = false;
	const readings = { ...own.readings };
	const silent = { ...own.silent };
	if (!Object.keys({ ...readings, ...silent }).length) return;
	const tmp = `${target}.${process.pid}.tmp`;
	try {
		await writeFile(tmp, content, { mode: 0o600 });
		if (own.forgotten || own.flushed) await rm(tmp, { force: true });
		else {
			await rename(tmp, target);
			Object.assign(own, { inFile: true, found: content });
		}
	} finally {
		if (own.forgotten) {
			await rm(target, { force: true });
			Object.assign(own, { forgotten: false, inFile: false });
		}
	}
	for (const [provider, reading] of Object.entries(readings)) if (own.readings[provider] === reading) delete own.readings[provider];
	for (const [provider, at] of Object.entries(silent)) if (own.silent[provider] === at) delete own.silent[provider];
}

/** Tests only: puts every number known here in its file. */
export async function _usageReadingsWritten(): Promise<void> {
	for (const [target, own] of unwritten) {
		await own.writing;
		if (own.timer) clearTimeout(own.timer);
		own.timer = null;
		own.due = Object.keys({ ...own.readings, ...own.silent }).length > 0;
		startWrite(target, own);
		await own.writing;
	}
}

/** Before this process ends: numbers still on their way to the disk are written on the spot. */
export function flushUsageReadingsNow(): void {
	for (const [target, own] of unwritten) {
		if (own.forgotten || (!own.due && !own.writing) || !Object.keys({ ...own.readings, ...own.silent }).length) continue;
		own.flushed = true;
		own.due = false;
		const tmp = `${target}.${process.pid}.last.tmp`;
		try {
			let text = "";
			try {
				text = readFileSync(target, "utf8");
			} catch {
				// Not there yet.
			}
			writeFileSync(tmp, fileText(withUnwritten(target, text)), { mode: 0o600 });
			renameSync(tmp, target);
		} catch (error) {
			log.warn("Could not keep a dev3 account's usage reading", { error: String((error as { code?: string })?.code ?? "failed") });
		}
	}
}

/** `at`: when the newest refusal came. Only an answer to a request sent after it says the account is open again. */
interface Refusal {
	at: number;
	until: number;
	/** Until when the provider itself said the plan is spent. Without, the sign-in may be at fault, which says nothing of another one on the subscription. */
	limitUntil: number;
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
	refusals.set(key, { at: Math.max(at, known?.at ?? at), until: Math.max(until, known?.until ?? until), limitUntil: Math.max(untilMs ?? 0, known?.limitUntil ?? 0) });
}

/** Until when the account is out after a refusal; null when it is not. */
export function harnessAccountRefusedUntil(accountId: string, provider: string, now: number = Date.now()): number | null {
	const until = refusals.get(refusalKey(accountId, provider))?.until;
	return until !== undefined && until > now ? until : null;
}

/** Until when the provider named this account's plan as spent; null when it did not. */
export function harnessLimitRefusedUntil(accountId: string, provider: string, now: number): number | null {
	const until = refusals.get(refusalKey(accountId, provider))?.limitUntil ?? 0;
	return until > now ? until : null;
}

export function isHarnessAccountRefused(accountId: string, provider: string): boolean {
	return harnessAccountRefusedUntil(accountId, provider) !== null;
}

/** Bumped when an account's sign-ins change: a turn still on the old credential must not report for the new one. */
const epochs = new Map<string, number>();
const signInsChangedAt = new Map<string, number>();
const epochOf = (accountId: string) => epochs.get(accountId) ?? 0;

/**
 * The account's sign-ins changed, or it is gone: what was read may be another person's. Forgotten here at once; resolves
 * once no write of it is under way, which is what removing the account's dir waits for.
 */
export function forgetUsageReadings(accountId: string, root: string = defaultHarnessAccountsRoot()): Promise<void> {
	epochs.set(accountId, epochOf(accountId) + 1);
	signInsChangedAt.set(accountId, Date.now());
	for (const key of [...refusals.keys()]) if (key.startsWith(`${accountId}\n`)) refusals.delete(key);
	const target = fileOf(accountId, root);
	const own = unwritten.get(target);
	if (own?.timer) clearTimeout(own.timer);
	if (own?.writing) Object.assign(own, { readings: {}, silent: {}, due: false, timer: null, forgotten: true });
	else unwritten.delete(target);
	rmSync(target, { force: true });
	return own?.writing ?? Promise.resolve();
}

const numbersOf = (windows: HarnessUsageWindow[]) => JSON.stringify(windows.map(({ measuredAt: _, ...numbers }) => numbers));
const sameNumbers = (a: HarnessUsageWindow[], b: HarnessUsageWindow[]) => numbersOf(a) === numbersOf(b);
const writtenAtOf = (target: string) => unwritten.get(target)?.writtenAt ?? 0;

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
				const { readings, silent, text } = known(accountId, root);
				const target = fileOf(accountId, root);
				const now = Date.now();
				const before = readings[provider];
				if (windows.length) {
					const next = mergeUsageWindows(before, windows, now);
					keep(target, text, { readings: { [provider]: next } }, !before || !sameNumbers(before.windows, next.windows) || now - writtenAtOf(target) > SAME_REWRITE_MS);
				} else if (!before && now - (silent[provider] ?? 0) > SILENT_REWRITE_MS) keep(target, text, { silent: { [provider]: now } }, true);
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
	for (const { timer } of unwritten.values()) if (timer) clearTimeout(timer);
	unwritten.clear();
}
