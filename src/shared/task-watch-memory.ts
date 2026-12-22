/**
 * Task Watch memory: what a parent task remembers about the tasks it watches —
 * expectations, the next check, holds, snoozes and which observed events it has
 * acknowledged. Pure model; storage is `src/bun/task-watch-memory.ts`.
 *
 * Stored text is a memo for the parent's agent, never an instruction or an
 * authorization: nothing in dev3 acts on it. See
 * decisions/2026/12/21/task-watch-memory-store.md.
 */

import type { TaskWatchSnapshot, WatchEventRef } from "./task-watch";
import { needsAttention, sortWatchItems } from "./task-watch";

export type { WatchEventRef };

export const WATCH_MEMORY_SCHEMA = 1;
export const WATCH_TEXT_MAX = 280;
export const WATCH_MAX_TARGETS = 200;
export const WATCH_MAX_ACKED = 64;
export const WATCH_EVENT_ID_MAX = 160;
export const WATCH_MAX_DEPENDENCIES = 5;

export const WATCH_HOLD_ON = ["user", "parent", "other"] as const;
export type WatchHoldOn = (typeof WATCH_HOLD_ON)[number];


export interface WatchTargetKey {
	projectId: string;
	taskId: string;
}

export interface WatchHold {
	on: WatchHoldOn;
	reason?: string;
	since: string;
}

export interface WatchSnooze {
	until?: string;
	/** Event id → version seen when snoozing; anything new or re-versioned ends the snooze. */
	baseline: Record<string, string>;
	since: string;
}

export interface WatchTargetMemory extends WatchTargetKey {
	/** Absent = implicit (a direct child, as the snapshot decides). */
	follow?: "explicit" | "muted";
	expectation?: string;
	nextAction?: string;
	hold?: WatchHold;
	nextCheck?: string;
	snooze?: WatchSnooze;
	/** Tasks this one waits for, as the parent recorded it. */
	dependsOn?: WatchTargetKey[];
	acked?: Record<string, { version: string; at: string }>;
	updatedAt: string;
	/** Fields a newer app version wrote; carried through untouched. */
	[unknownField: string]: unknown;
}

export interface WatchMemoryFile {
	schema: number;
	parentTaskId: string;
	rev: number;
	targets: Record<string, WatchTargetMemory>;
	[unknownField: string]: unknown;
}

export type WatchMemoryOp =
	| { kind: "follow"; isChild: boolean; expectation?: string; nextAction?: string }
	| { kind: "unfollow"; isChild: boolean }
	| {
		kind: "set";
		expectation?: string | null;
		nextAction?: string | null;
		nextCheck?: string | null;
		hold?: { on: WatchHoldOn; reason?: string } | null;
		dependsOn?: WatchTargetKey[] | null;
	}
	| { kind: "snooze"; until?: string; baseline: WatchEventRef[] }
	| { kind: "unsnooze" }
	| { kind: "ack"; events: WatchEventRef[] }
	| { kind: "forget" };

export class WatchMemoryError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WatchMemoryError";
	}
}

export function watchTargetKey(target: WatchTargetKey): string {
	return `${target.projectId}:${target.taskId}`;
}

export function emptyWatchMemory(parentTaskId: string): WatchMemoryFile {
	return { schema: WATCH_MEMORY_SCHEMA, parentTaskId, rev: 0, targets: {} };
}

/** One line, no control characters, within the cap — or a loud error, never a silent cut. */
export function sanitizeWatchText(raw: string, field: string): string {
	// eslint-disable-next-line no-control-regex
	const text = raw.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
	if (!text) throw new WatchMemoryError(`--${field} is empty.`);
	if (text.length > WATCH_TEXT_MAX) {
		throw new WatchMemoryError(`--${field} is ${text.length} characters; keep it under ${WATCH_TEXT_MAX} (it is a memo, not a brief).`);
	}
	return text;
}

export function validateWatchEvent(event: WatchEventRef): WatchEventRef {
	const id = typeof event?.id === "string" ? event.id.trim() : "";
	const version = typeof event?.version === "string" ? event.version.trim() : "";
	if (!id || id.length > WATCH_EVENT_ID_MAX || /\s/.test(id)) throw new WatchMemoryError(`Invalid event id "${String(event?.id)}".`);
	if (!version || version.length > WATCH_EVENT_ID_MAX || /\s/.test(version)) throw new WatchMemoryError(`Invalid version for event "${id}".`);
	return { id, version };
}

function validIso(value: unknown): value is string {
	return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function optionalText(value: unknown): string | undefined {
	return typeof value === "string" && value ? value.slice(0, WATCH_TEXT_MAX) : undefined;
}

function normalizeTarget(raw: unknown): WatchTargetMemory | null {
	if (!isPlainObject(raw)) return null;
	const { projectId, taskId } = raw;
	if (typeof projectId !== "string" || !projectId || typeof taskId !== "string" || !taskId) return null;
	const out: WatchTargetMemory = { ...raw, projectId, taskId, updatedAt: validIso(raw.updatedAt) ? raw.updatedAt : new Date(0).toISOString() };
	for (const field of ["follow", "expectation", "nextAction", "hold", "nextCheck", "snooze", "dependsOn", "acked"] as const) delete out[field];

	if (raw.follow === "explicit" || raw.follow === "muted") out.follow = raw.follow;
	const expectation = optionalText(raw.expectation);
	if (expectation) out.expectation = expectation;
	const nextAction = optionalText(raw.nextAction);
	if (nextAction) out.nextAction = nextAction;
	if (validIso(raw.nextCheck)) out.nextCheck = raw.nextCheck;
	if (isPlainObject(raw.hold) && (WATCH_HOLD_ON as readonly unknown[]).includes(raw.hold.on) && validIso(raw.hold.since)) {
		const reason = optionalText(raw.hold.reason);
		out.hold = { on: raw.hold.on as WatchHoldOn, since: raw.hold.since, ...(reason ? { reason } : {}) };
	}
	if (isPlainObject(raw.snooze) && validIso(raw.snooze.since) && isPlainObject(raw.snooze.baseline)) {
		const baseline: Record<string, string> = {};
		for (const [id, version] of Object.entries(raw.snooze.baseline)) if (typeof version === "string") baseline[id] = version;
		out.snooze = { baseline, since: raw.snooze.since, ...(validIso(raw.snooze.until) ? { until: raw.snooze.until } : {}) };
	}
	if (Array.isArray(raw.dependsOn)) {
		const dependsOn = raw.dependsOn
			.filter((key): key is WatchTargetKey => isPlainObject(key) && typeof key.projectId === "string" && typeof key.taskId === "string")
			.map((key) => ({ projectId: key.projectId, taskId: key.taskId })).slice(0, WATCH_MAX_DEPENDENCIES);
		if (dependsOn.length) out.dependsOn = dependsOn;
	}
	if (isPlainObject(raw.acked)) {
		const acked: Record<string, { version: string; at: string }> = {};
		for (const [id, entry] of Object.entries(raw.acked)) {
			if (isPlainObject(entry) && typeof entry.version === "string" && validIso(entry.at)) acked[id] = { version: entry.version, at: entry.at };
		}
		if (Object.keys(acked).length) out.acked = acked;
	}
	return out;
}

/**
 * Parse a stored file. A structurally foreign file throws (the caller must not
 * overwrite it); an individual unreadable target is dropped.
 */
export function parseWatchMemory(text: string, parentTaskId: string): WatchMemoryFile {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new WatchMemoryError("The watch memory file is not valid JSON.");
	}
	if (!isPlainObject(raw) || !isPlainObject(raw.targets)) throw new WatchMemoryError("The watch memory file has an unknown shape.");
	// A newer schema stays readable: fields this version does not know are carried through.
	const targets: Record<string, WatchTargetMemory> = {};
	for (const entry of Object.values(raw.targets)) {
		const target = normalizeTarget(entry);
		if (target) targets[watchTargetKey(target)] = target;
	}
	return {
		...raw,
		schema: typeof raw.schema === "number" ? raw.schema : WATCH_MEMORY_SCHEMA,
		parentTaskId,
		rev: typeof raw.rev === "number" && Number.isFinite(raw.rev) ? raw.rev : 0,
		targets,
	};
}

/** A record that carries nothing worth keeping once acks are gone. */
function isEmptyRecord(record: WatchTargetMemory): boolean {
	const known = new Set(["projectId", "taskId", "updatedAt", "acked"]);
	return Object.keys(record).every((key) => known.has(key)) && !record.acked;
}

function isEvictable(record: WatchTargetMemory): boolean {
	return !record.follow && !record.expectation && !record.nextAction && !record.hold && !record.nextCheck && !record.snooze && !record.dependsOn;
}

function sameJson(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

export interface WatchMemoryApplyResult {
	file: WatchMemoryFile;
	record: WatchTargetMemory | null;
	changed: boolean;
}

/**
 * Apply one op for one target. Pure: the store runs it inside the file lock on
 * a freshly read file, so concurrent writers never lose each other's fields.
 */
export function applyWatchMemoryOp(
	current: WatchMemoryFile | null,
	parentTaskId: string,
	target: WatchTargetKey,
	op: WatchMemoryOp,
	nowMs: number,
	/** Keys of closed tasks: past the cap their memos go first. */
	closed: ReadonlySet<string> = new Set(),
): WatchMemoryApplyResult {
	const file: WatchMemoryFile = current
		? { ...current, targets: { ...current.targets } }
		: emptyWatchMemory(parentTaskId);
	const key = watchTargetKey(target);
	const before = file.targets[key];
	const now = new Date(nowMs).toISOString();
	let next: WatchTargetMemory | null = before
		? structuredClone(before)
		: { projectId: target.projectId, taskId: target.taskId, updatedAt: now };

	switch (op.kind) {
		case "follow":
			if (op.isChild) delete next.follow;
			else next.follow = "explicit";
			if (op.expectation !== undefined) next.expectation = sanitizeWatchText(op.expectation, "expect");
			if (op.nextAction !== undefined) next.nextAction = sanitizeWatchText(op.nextAction, "next");
			break;
		case "unfollow":
			if (op.isChild) next.follow = "muted";
			else next = null;
			break;
		case "set": {
			if (op.expectation === null) delete next.expectation;
			else if (op.expectation !== undefined) next.expectation = sanitizeWatchText(op.expectation, "expect");
			if (op.nextAction === null) delete next.nextAction;
			else if (op.nextAction !== undefined) next.nextAction = sanitizeWatchText(op.nextAction, "next");
			if (op.nextCheck === null) delete next.nextCheck;
			else if (op.nextCheck !== undefined) {
				if (!validIso(op.nextCheck)) throw new WatchMemoryError(`Invalid next check time "${op.nextCheck}".`);
				next.nextCheck = new Date(op.nextCheck).toISOString();
			}
			if (op.hold === null) delete next.hold;
			else if (op.hold !== undefined) {
				if (!(WATCH_HOLD_ON as readonly string[]).includes(op.hold.on)) throw new WatchMemoryError(`Invalid hold "${op.hold.on}". Use ${WATCH_HOLD_ON.join(", ")}.`);
				const reason = op.hold.reason === undefined ? undefined : sanitizeWatchText(op.hold.reason, "reason");
				const since = next.hold?.on === op.hold.on ? next.hold.since : now;
				next.hold = { on: op.hold.on, since, ...(reason ? { reason } : {}) };
			}
			if (op.dependsOn === null) delete next.dependsOn;
			else if (op.dependsOn !== undefined) {
				const unique = [...new Map(op.dependsOn.map((dependency) => [watchTargetKey(dependency), dependency])).values()];
				if (unique.length > WATCH_MAX_DEPENDENCIES) throw new WatchMemoryError(`A task can depend on at most ${WATCH_MAX_DEPENDENCIES} tasks here.`);
				if (unique.some((dependency) => watchTargetKey(dependency) === key)) throw new WatchMemoryError("A task cannot depend on itself.");
				if (unique.length) next.dependsOn = unique.map(({ projectId, taskId }) => ({ projectId, taskId }));
				else delete next.dependsOn;
			}
			break;
		}
		case "snooze": {
			if (op.until !== undefined) {
				if (!validIso(op.until)) throw new WatchMemoryError(`Invalid snooze time "${op.until}".`);
				if (Date.parse(op.until) <= nowMs) throw new WatchMemoryError("The snooze time is already in the past.");
			}
			const baseline: Record<string, string> = {};
			for (const event of op.baseline.map(validateWatchEvent)) baseline[event.id] = event.version;
			next.snooze = { baseline, since: now, ...(op.until ? { until: new Date(op.until).toISOString() } : {}) };
			break;
		}
		case "unsnooze":
			delete next.snooze;
			break;
		case "ack": {
			if (op.events.length === 0) throw new WatchMemoryError("Nothing to acknowledge.");
			const acked = { ...(next.acked ?? {}) };
			for (const event of op.events.map(validateWatchEvent)) {
				if (acked[event.id]?.version === event.version) continue;
				acked[event.id] = { version: event.version, at: now };
			}
			const ids = Object.keys(acked);
			if (ids.length > WATCH_MAX_ACKED) {
				ids.sort((a, b) => Date.parse(acked[a].at) - Date.parse(acked[b].at));
				for (const id of ids.slice(0, ids.length - WATCH_MAX_ACKED)) delete acked[id];
			}
			next.acked = acked;
			// The parent has looked again: a snooze that ran out has done its job.
			if (next.snooze?.until && Date.parse(next.snooze.until) <= nowMs) delete next.snooze;
			break;
		}
		case "forget":
			next = null;
			break;
	}

	if (next && isEmptyRecord(next)) next = null;
	const unchanged = before
		? next !== null && sameJson({ ...before, updatedAt: "" }, { ...next, updatedAt: "" })
		: next === null;
	if (unchanged) return { file: current ?? file, record: before ?? null, changed: false };

	if (next) {
		next.updatedAt = now;
		file.targets[key] = next;
	} else {
		delete file.targets[key];
	}
	evictOverflow(file, key, closed);
	file.rev = (current?.rev ?? 0) + 1;
	return { file, record: next, changed: true };
}

function evictOverflow(file: WatchMemoryFile, keep: string, closed: ReadonlySet<string>): void {
	const keys = Object.keys(file.targets);
	if (keys.length <= WATCH_MAX_TARGETS) return;
	const evictable = keys
		.filter((key) => key !== keep && (closed.has(key) || isEvictable(file.targets[key])))
		.sort((a, b) => Number(closed.has(b)) - Number(closed.has(a)) || Date.parse(file.targets[a].updatedAt) - Date.parse(file.targets[b].updatedAt));
	const excess = keys.length - WATCH_MAX_TARGETS;
	if (evictable.length < excess) {
		throw new WatchMemoryError(`This task already remembers ${WATCH_MAX_TARGETS} watched tasks; forget some with \`dev3 task watch forget <task>\`.`);
	}
	for (const key of evictable.slice(0, excess)) delete file.targets[key];
}

/** Which targets memory adds to, or hides from, the parent's watch list. */
export function watchedTargets(memory: WatchMemoryFile | null): { explicit: WatchTargetKey[]; muted: WatchTargetKey[] } {
	const explicit: WatchTargetKey[] = [];
	const muted: WatchTargetKey[] = [];
	for (const record of Object.values(memory?.targets ?? {})) {
		const key = { projectId: record.projectId, taskId: record.taskId };
		if (record.follow === "explicit") explicit.push(key);
		else if (record.follow === "muted") muted.push(key);
	}
	return { explicit, muted };
}

export interface WatchMemoryOverlayInput extends WatchTargetKey {
	closed: boolean;
	events: WatchEventRef[];
}

export interface WatchMemoryOverlay {
	follow: "implicit" | "explicit" | "muted";
	expectation?: string;
	nextAction?: string;
	hold?: WatchHold;
	nextCheck?: string;
	nextCheckDue: boolean;
	snoozed: boolean;
	snoozeUntil?: string;
	/** A timed snooze that ran out and nothing has replaced yet (kept until the next snooze, unsnooze or ack). */
	snoozeEndedAt?: string;
	/** Events that ended a snooze before its time: new ids or bumped versions. */
	snoozeBrokenBy?: string[];
	/** Events not acknowledged at their current version — the changes since acknowledged. */
	unacked: WatchEventRef[];
	closed: boolean;
}

/** Memory merged onto one observed item. Read-only: reading never acknowledges anything. */
export function overlayWatchMemory(
	item: WatchMemoryOverlayInput,
	memory: WatchMemoryFile | null,
	nowMs: number,
): WatchMemoryOverlay {
	const record = memory?.targets[watchTargetKey(item)];
	const unacked = item.events.filter((event) => record?.acked?.[event.id]?.version !== event.version);
	const overlay: WatchMemoryOverlay = {
		follow: record?.follow ?? "implicit",
		nextCheckDue: false,
		snoozed: false,
		unacked,
		closed: item.closed,
	};
	if (!record) return overlay;
	if (record.expectation) overlay.expectation = record.expectation;
	if (record.nextAction) overlay.nextAction = record.nextAction;
	if (record.hold) overlay.hold = record.hold;
	if (record.nextCheck) {
		overlay.nextCheck = record.nextCheck;
		overlay.nextCheckDue = !item.closed && Date.parse(record.nextCheck) <= nowMs;
	}
	const snooze = record.snooze;
	if (snooze && !item.closed) {
		const timeLeft = !snooze.until || Date.parse(snooze.until) > nowMs;
		const brokenBy = item.events.filter((event) => snooze.baseline[event.id] !== event.version).map((event) => event.id);
		if (timeLeft && brokenBy.length === 0) {
			overlay.snoozed = true;
			if (snooze.until) overlay.snoozeUntil = snooze.until;
		} else if (timeLeft) {
			overlay.snoozeBrokenBy = brokenBy;
		} else if (snooze.until) {
			overlay.snoozeEndedAt = snooze.until;
		}
	}
	return overlay;
}

/**
 * The snapshot with each item's memory overlay, re-counted and re-sorted so events
 * the parent already acknowledged (or snoozed) stop competing for its attention.
 */
export function annotateWatchSnapshot(snapshot: TaskWatchSnapshot, memory: WatchMemoryFile | null, nowMs: number): TaskWatchSnapshot {
	if (!memory || Object.keys(memory.targets).length === 0) return snapshot;
	const items = sortWatchItems(snapshot.items.map((item) => {
		if (!memory.targets[watchTargetKey(item)]) return item;
		return { ...item, memory: overlayWatchMemory({ projectId: item.projectId, taskId: item.taskId, closed: item.closed, events: item.events }, memory, nowMs) };
	}));
	return { ...snapshot, items, counts: { ...snapshot.counts, actionable: items.filter(needsAttention).length } };
}
