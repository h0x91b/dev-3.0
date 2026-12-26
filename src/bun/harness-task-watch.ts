/**
 * The host side of a coordinator's native `task_watch` tool and attention digest (worker side:
 * `src/bun/harness/task-watch-tool.ts`). It decides who gets them and answers every call against the Task Watch
 * backend — the same functions the `dev3 task watch` socket handlers wrap — so the tool, the digest and the CLI
 * cannot disagree. No state of its own, no scheduler.
 *
 * Trust: offered to a coordinator task's primary conversation only, never to someone else's code; checked again on
 * every call against the live task, so a task demoted mid-turn loses it at once. The parent is always the turn's own
 * task: no argument the model writes can name another. See decisions/2026/12/21/native-task-watch-tool.md.
 */
import { parseDelay } from "../shared/duration";
import { parseScheduleAt } from "../shared/schedule-at";
import { DIGEST_MAX_ENTRIES, type TaskWatchItem, unhandledWatchChanges, unseenEntries, type WatchSighting } from "../shared/task-watch-attention";
import { renderObligations } from "../shared/task-watch-obligations";
import { isCoordinatorTask, type GlobalSettings, type Task } from "../shared/types";
import { topicsOn } from "../shared/coordinator-questions";
import type { HarnessTaskWatchCall, HarnessTaskWatchDigestCall, HarnessTaskWatchHost, HarnessTaskWatchReply } from "./harness/task-watch-tool";
import { createLogger } from "./logger";

const log = createLogger("harness-task-watch");

/** A memo write, in the memory service's request shape (`WatchMemoryRequestOp`). Times are ISO, resolved here. */
export type HarnessWatchOp =
	| { kind: "follow"; expectation?: string; nextAction?: string }
	| { kind: "unfollow" }
	| { kind: "set"; expectation?: string | null; nextAction?: string | null; nextCheck?: string | null; hold?: { on: "user" | "parent" | "other"; reason?: string } | null; dependsOn?: string[] | null }
	| { kind: "snooze"; until?: string }
	| { kind: "unsnooze" }
	| { kind: "ack"; all: true }
	| { kind: "ack"; events: { id: string; version?: string }[] };

/** The Task Watch backend as the host offers it to this tool. Every reference is resolved and access-checked inside. */
export interface TaskWatchBackend {
	view(parentRef: string, options: { includeClosed: boolean; now: number }): Promise<{ items: TaskWatchItem[]; limits: string[] }>;
	apply(refs: { parentRef: string; targetRef: string }, op: HarnessWatchOp, now: number): Promise<{ changed: boolean; targetTaskId: string; noticesOn?: boolean }>;
}

/** The live task as it is now, for the per-call check. */
export type LiveTaskLookup = () => Promise<Task | null>;

/** Whether a conversation of `task` may watch its delegated tasks: a coordinator's own code, its primary chat. */
export function taskWatchAllowed(task: Task, speaksForTask: boolean): boolean {
	return isCoordinatorTask(task) && !task.foreignCode && speaksForTask;
}

/** Whether that conversation has topics too: the user keeps them on. `settings` is read for a coordinator's only. */
export function topicsAllowed(task: Task, speaksForTask: boolean, settings: () => GlobalSettings): boolean {
	return taskWatchAllowed(task, speaksForTask) && topicsOn(settings().coordinatorQuestions);
}

/** `30m`, `2h`, `14:00`, `06:00Z` or an ISO time, as an ISO instant; the grammar of `dev3 message --at` plus delays. */
export function resolveWatchTime(input: string, now: number): string {
	const delay = parseDelay(input);
	if (delay !== null) return new Date(now + delay).toISOString();
	const at = parseScheduleAt(input, now) ?? (Number.isFinite(Date.parse(input)) ? new Date(input) : null);
	if (!at) throw new Error(`"${input}" is not a time: use 30m, 2h, 14:00 or an ISO time`);
	return at.toISOString();
}

function eventRef(token: string): { id: string; version?: string } {
	const at = token.lastIndexOf("@");
	return at > 0 ? { id: token.slice(0, at), version: token.slice(at + 1) } : { id: token };
}

/** The memo write a call asks for; the memory service validates the text and the targets itself. */
export function watchOpFor(call: HarnessTaskWatchCall, now: number): HarnessWatchOp {
	switch (call.action) {
		case "follow":
			return { kind: "follow", ...(call.expect !== undefined ? { expectation: call.expect } : {}), ...(call.next !== undefined ? { nextAction: call.next } : {}) };
		case "unfollow":
			return { kind: "unfollow" };
		case "unsnooze":
			return { kind: "unsnooze" };
		case "snooze": {
			const until = call.for ? resolveWatchTime(call.for.trim(), now) : call.until ? resolveWatchTime(call.until.trim(), now) : undefined;
			return { kind: "snooze", ...(until ? { until } : {}) };
		}
		case "ack":
			return call.all ? { kind: "ack", all: true } : { kind: "ack", events: (call.events ?? []).map((token) => eventRef(token.trim())).filter((ref) => ref.id) };
		case "set": {
			const clear = new Set(call.clear ?? []);
			return {
				kind: "set",
				...(clear.has("expect") ? { expectation: null } : call.expect !== undefined ? { expectation: call.expect } : {}),
				...(clear.has("next") ? { nextAction: null } : call.next !== undefined ? { nextAction: call.next } : {}),
				...(clear.has("next-check") ? { nextCheck: null } : call.nextCheck ? { nextCheck: resolveWatchTime(call.nextCheck.trim(), now) } : {}),
				...(clear.has("hold") ? { hold: null } : call.hold ? { hold: { on: call.hold, ...(call.reason ? { reason: call.reason } : {}) } } : {}),
				...(clear.has("depends-on") ? { dependsOn: null } : call.dependsOn ? { dependsOn: call.dependsOn } : {}),
			};
		}
		default:
			throw new Error(`task_watch ${call.action} writes nothing`);
	}
}

function findItem(items: readonly TaskWatchItem[], target: { ref?: string; taskId?: string }): TaskWatchItem | undefined {
	const ref = target.ref?.replace(/^<|>$/g, "");
	return items.find((item) => (target.taskId && item.taskId === target.taskId) || (ref && (item.ref === ref || item.taskId === ref || (ref.length >= 8 && item.taskId.startsWith(ref)))));
}

const VIEW_ITEMS_MAX = 100;
const SEEN_KEYS_MAX = 20_000;

/** What the worker says the context shows, kept only in its well-formed part and bounded. */
function seenOf(raw: unknown): WatchSighting[] {
	if (!Array.isArray(raw)) return [];
	const seen: WatchSighting[] = [];
	let keys = 0;
	for (const sighting of raw as { keys?: unknown; at?: unknown }[]) {
		if (!Array.isArray(sighting?.keys) || typeof sighting.at !== "number") continue;
		const valid = sighting.keys.filter((key): key is string => typeof key === "string").slice(0, SEEN_KEYS_MAX - keys);
		keys += valid.length;
		seen.push({ keys: valid, at: sighting.at });
		if (keys >= SEEN_KEYS_MAX) break;
	}
	return seen;
}

/**
 * The digest's entries and the obligations beside them: every unhandled change minus what the context shows, filtered over the whole list before any
 * cap, so an event never hides behind ones the model already saw. `total` counts all unseen, for the "more" line.
 */
export async function answerTaskWatchDigest(backend: TaskWatchBackend, parentRef: string, { seen, brief }: HarnessTaskWatchDigestCall, now: number): Promise<HarnessTaskWatchReply> {
	try {
		const { items } = await backend.view(parentRef, { includeClosed: false, now });
		const sightings = seenOf(seen);
		const unseen = unseenEntries(unhandledWatchChanges(items), sightings);
		// The sightings are the context itself, so nothing unchanged needs saying again.
		const obligations = renderObligations(items, sightings, now, { refreshMs: Number.POSITIVE_INFINITY, brief: brief === true });
		return { ok: true, entries: unseen.slice(0, DIGEST_MAX_ENTRIES), total: unseen.length, ...(obligations ? { obligations } : {}) };
	} catch (error) {
		log.warn("No task watch digest for this turn", { error: String(error) });
		return { ok: false, error: "the watch list could not be read" };
	}
}

/** One call, answered from the backend as the parent's own view. Never throws: a failure is a refusal the model reads. */
export async function answerTaskWatchCall(
	backend: TaskWatchBackend,
	parentRef: string,
	call: HarnessTaskWatchCall | HarnessTaskWatchDigestCall,
	now: number,
): Promise<HarnessTaskWatchReply> {
	if (call.action === "digest") return answerTaskWatchDigest(backend, parentRef, call, now);
	try {
		if (call.action === "list" || call.action === "changes") {
			const view = await backend.view(parentRef, { includeClosed: call.action === "list" && call.includeClosed === true, now });
			if (call.action === "changes") {
				const entries = unhandledWatchChanges(view.items);
				return { ok: true, entries: entries.slice(0, VIEW_ITEMS_MAX), total: entries.length, limits: view.limits };
			}
			return { ok: true, items: view.items.slice(0, VIEW_ITEMS_MAX), total: view.items.length, limits: view.limits };
		}
		const targetRef = call.task ?? "";
		if (call.action === "show") {
			const view = await backend.view(parentRef, { includeClosed: true, now });
			const item = findItem(view.items, { ref: targetRef });
			return item ? { ok: true, items: [item], limits: view.limits } : { ok: false, error: `${targetRef} is not a task you watch: follow it first` };
		}
		const result = await backend.apply({ parentRef, targetRef }, watchOpFor(call, now), now);
		const view = await backend.view(parentRef, { includeClosed: true, now });
		const item = findItem(view.items, { taskId: result.targetTaskId });
		return { ok: true, note: `${call.action} ${targetRef}: ${result.changed ? "saved" : "already so, nothing changed"}${call.nextCheck && result.noticesOn === false ? ". Notices are off, so nothing wakes you then: the check shows on your next turn" : ""}`, ...(item ? { items: [item] } : {}) };
	} catch (error) {
		return { ok: false, error: String((error as Error)?.message ?? error) };
	}
}

/** The turn's task watch, or undefined when this conversation may not have one. A failing backend costs the digest only. */
export async function harnessTaskWatchHost(options: {
	task: Task;
	speaksForTask: boolean;
	backend: TaskWatchBackend;
	liveTask: LiveTaskLookup;
	liveSpeaksForTask: (task: Task) => boolean;
	/** Seconds since the user's last input on this machine, as `dev3 ui state` reads it; null when unknown. */
	userIdleSeconds: () => Promise<number | null>;
	now?: () => number;
}): Promise<HarnessTaskWatchHost | undefined> {
	const { task, backend } = options;
	if (!taskWatchAllowed(task, options.speaksForTask)) return undefined;
	const now = options.now ?? Date.now;
	const parentRef = task.id;
	return {
		call: async (call) => {
			const live = await options.liveTask().catch(() => null);
			if (!live || live.id !== task.id || !taskWatchAllowed(live, options.liveSpeaksForTask(live))) {
				return { ok: false, error: "task_watch is no longer available here: only a coordinator's primary conversation has it" };
			}
			if (call.action === "user-idle") return { ok: true, userIdleSeconds: await options.userIdleSeconds().catch(() => null) };
			return answerTaskWatchCall(backend, parentRef, call, now());
		},
	};
}
