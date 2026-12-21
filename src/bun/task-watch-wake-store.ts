/**
 * The Task Watch wake file: one per parent, `~/.dev3.0/task-watch/<parentTaskId>.wake.json`.
 * It holds the parent's opt-in and the ledger of what was DELIVERED to it. What the parent
 * handled lives elsewhere (acks in <seq:3103>'s `<parentTaskId>.json`); this file never
 * records handling, and that file is never touched from here.
 *
 * A new path beside nothing older versions read, so it is N-2 safe by construction.
 * Writes are read-modify-write under a file lock with an atomic rename; unknown fields
 * survive. A corrupt file reads as "not opted in" and is never overwritten silently.
 */

import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { DEV3_HOME } from "./paths";
import { atomicWriteFile } from "./atomic-write";
import { withFileLock } from "./file-lock";
import { readJsonGuarded } from "./json-store-guard";
import type { DeliveredEvent } from "../shared/task-watch-wake";

export const WAKE_FILE_SUFFIX = ".wake.json";
/** Ledger entries for events no longer observed are kept this long, then dropped. */
export const WAKE_LEDGER_RETENTION_MS = 7 * 24 * 60 * 60_000;
const MAX_LEDGER_EVENTS = 500;
const UUID_RE = /^[0-9a-f-]{8,64}$/i;

export interface WakeLedgerEntry extends DeliveredEvent {
	/** One id per wake attempt: a drop or a failure undoes exactly the entries it wrote. */
	wakeId: string;
	messageId: string | null;
	/**
	 * `sending` is written before the message is handed over, so a crash in between is a
	 * lost delivery, not a forgotten one. `held` in a terminal is in memory until the pane goes quiet.
	 */
	status: "sending" | "delivered" | "held" | "unconfirmed";
	/** True when the message is safe on disk (a dev3 conversation's inbox) or already landed. */
	durable: boolean;
	/** The app process that delivered it; a non-durable entry from another boot may have been lost. */
	bootId: string;
	/** Set on the one redelivery a lost entry gets, so a crash loop cannot repeat it. */
	redelivered?: true;
	/** Last time the event was still observed; drives retention. */
	seenAt: string;
}

export interface WakeFile {
	schema: 1;
	parentTaskId: string;
	projectId: string;
	optIn: { enabled: boolean; since: string } | null;
	lastDeliveryAt: string | null;
	delivered: Record<string, Record<string, WakeLedgerEntry>>;
	[unknown: string]: unknown;
}

export function taskWatchDir(): string {
	return join(DEV3_HOME, "task-watch");
}

export function wakeFilePath(parentTaskId: string): string {
	if (!UUID_RE.test(parentTaskId)) throw new Error(`Not a task id: ${parentTaskId}`);
	return join(taskWatchDir(), `${parentTaskId}${WAKE_FILE_SUFFIX}`);
}

function isWakeFile(value: unknown): value is WakeFile {
	if (!value || typeof value !== "object") return false;
	const file = value as Partial<WakeFile>;
	return file.schema === 1 && typeof file.parentTaskId === "string" && typeof file.projectId === "string"
		&& !!file.delivered && typeof file.delivered === "object";
}

export type WakeFileRead = { kind: "ok"; file: WakeFile } | { kind: "missing" } | { kind: "corrupt" };

export async function readWakeFile(parentTaskId: string): Promise<WakeFileRead> {
	const read = await readJsonGuarded(wakeFilePath(parentTaskId), isWakeFile);
	if (read.kind === "ok") return { kind: "ok", file: read.data };
	return read.kind === "missing" ? { kind: "missing" } : { kind: "corrupt" };
}

function emptyFile(parentTaskId: string, projectId: string): WakeFile {
	return { schema: 1, parentTaskId, projectId, optIn: null, lastDeliveryAt: null, delivered: {} };
}

/**
 * Read-modify-write one parent's file. A corrupt file refuses the write: the user's
 * opt-in or ledger is never replaced by a fresh empty one behind their back.
 */
export async function updateWakeFile<T>(
	parentTaskId: string,
	projectId: string,
	change: (file: WakeFile) => T,
): Promise<{ file: WakeFile; result: T }> {
	const path = wakeFilePath(parentTaskId);
	await mkdir(taskWatchDir(), { recursive: true });
	return withFileLock(path, async () => {
		const read = await readWakeFile(parentTaskId);
		if (read.kind === "corrupt") throw new Error(`The Task Watch wake file is unreadable: ${path}`);
		const file = read.kind === "ok" ? read.file : emptyFile(parentTaskId, projectId);
		const result = change(file);
		await atomicWriteFile(path, `${JSON.stringify(file, null, 2)}\n`);
		return { file, result };
	});
}

export async function setWakeOptIn(parentTaskId: string, projectId: string, enabled: boolean, now: Date): Promise<WakeFile> {
	const { file } = await updateWakeFile(parentTaskId, projectId, (current) => {
		if ((current.optIn?.enabled ?? false) !== enabled) current.optIn = { enabled, since: now.toISOString() };
	});
	return file;
}

/** Every parent that opted in, by scanning this module's own files (and nothing else in the dir). */
export async function listOptedInParents(): Promise<Array<{ parentTaskId: string; projectId: string }>> {
	let names: string[];
	try {
		names = await readdir(taskWatchDir());
	} catch {
		return [];
	}
	const parents: Array<{ parentTaskId: string; projectId: string }> = [];
	for (const name of names) {
		if (!name.endsWith(WAKE_FILE_SUFFIX)) continue;
		const parentTaskId = name.slice(0, -WAKE_FILE_SUFFIX.length);
		if (!UUID_RE.test(parentTaskId)) continue;
		const read = await readWakeFile(parentTaskId).catch(() => ({ kind: "corrupt" as const }));
		if (read.kind === "ok" && read.file.optIn?.enabled) parents.push({ parentTaskId, projectId: read.file.projectId });
	}
	return parents;
}

/**
 * The ledger as the rules see it. A non-durable entry another boot delivered may have
 * died in an in-memory hold: it reads as undelivered exactly once (`redelivered` stops a second time).
 */
export function deliveredView(file: WakeFile, bootId: string): Map<string, Map<string, DeliveredEvent>> {
	const view = new Map<string, Map<string, DeliveredEvent>>();
	for (const [key, events] of Object.entries(file.delivered)) {
		const kept = new Map<string, DeliveredEvent>();
		for (const [id, entry] of Object.entries(events)) {
			const lost = !entry.durable && entry.bootId !== bootId && !entry.redelivered;
			if (!lost) kept.set(id, { version: entry.version, at: entry.at });
		}
		view.set(key, kept);
	}
	return view;
}

/** Record one wake as `sending` (see {@link WakeLedgerEntry.status}), refresh `seenAt` of events still observed, and drop old unobserved ones. */
export function applyDelivery(
	file: WakeFile,
	input: {
		events: ReadonlyArray<{ key: string; id: string; version: string }>;
		observed: ReadonlyArray<{ key: string; id: string }>;
		wakeId: string;
		bootId: string;
		now: Date;
	},
): void {
	const at = input.now.toISOString();
	for (const { key, id } of input.observed) {
		const entry = file.delivered[key]?.[id];
		if (entry) entry.seenAt = at;
	}
	for (const event of input.events) {
		const previous = file.delivered[event.key]?.[event.id];
		const lostBefore = previous && previous.version === event.version && !previous.durable && previous.bootId !== input.bootId;
		(file.delivered[event.key] ??= {})[event.id] = {
			version: event.version, at, wakeId: input.wakeId, messageId: null, status: "sending", durable: false,
			bootId: input.bootId, seenAt: at, ...(lostBefore || (previous?.version === event.version && previous.redelivered) ? { redelivered: true as const } : {}),
		};
	}
	pruneLedger(file, input.now.getTime(), new Set(input.observed.map(({ key, id }) => `${key}|${id}`)));
}

/** The delivery verdict for every entry one wake wrote. */
export function settleDelivery(file: WakeFile, wakeId: string, verdict: Pick<WakeLedgerEntry, "status" | "durable" | "messageId">, now: Date): void {
	for (const events of Object.values(file.delivered)) {
		for (const entry of Object.values(events)) if (entry.wakeId === wakeId) Object.assign(entry, verdict);
	}
	// Only a wake that was handed over starts the per-parent gap; a failed one does not delay the next.
	file.lastDeliveryAt = now.toISOString();
}

/** Forget what one wake wrote: it failed, or its held message was dropped before it was typed. Idempotent. */
export function undoDelivery(file: WakeFile, wakeId: string): number {
	let removed = 0;
	for (const [key, events] of Object.entries(file.delivered)) {
		for (const [id, entry] of Object.entries(events)) {
			if (entry.wakeId !== wakeId) continue;
			delete events[id];
			removed++;
		}
		if (Object.keys(events).length === 0) delete file.delivered[key];
	}
	return removed;
}

/** Drop entries no longer observed for the retention period; an event still observed is never dropped. */
export function pruneLedger(file: WakeFile, nowMs: number, observed: ReadonlySet<string>): void {
	const all: Array<{ key: string; id: string; seen: number }> = [];
	for (const [key, events] of Object.entries(file.delivered)) {
		for (const [id, entry] of Object.entries(events)) {
			if (observed.has(`${key}|${id}`)) continue;
			const seen = Date.parse(entry.seenAt);
			if (!Number.isFinite(seen) || nowMs - seen > WAKE_LEDGER_RETENTION_MS) delete events[id];
			else all.push({ key, id, seen });
		}
		if (Object.keys(events).length === 0) delete file.delivered[key];
	}
	if (all.length <= MAX_LEDGER_EVENTS) return;
	for (const { key, id } of all.sort((a, b) => a.seen - b.seen).slice(0, all.length - MAX_LEDGER_EVENTS)) {
		delete file.delivered[key]?.[id];
		if (file.delivered[key] && Object.keys(file.delivered[key]).length === 0) delete file.delivered[key];
	}
}
