/**
 * Task Watch wake: the pure rules that decide whether an opted-in coordinator is told
 * about a change in the tasks it watches. No I/O here — the engine in
 * `src/bun/task-watch-wake.ts` gathers the inputs, and the store keeps what was delivered.
 *
 * Only four causes ever wake anyone, and each needs a signal dev3 already verified:
 * an agent that exited (probe-confirmed timestamp) or failed to launch, a task in review
 * that never reported to its parent, a merged PR whose task is still open, and a next
 * check the parent set itself. Everything else, unknown signal included, stays silent.
 */

/** Condition kinds from the Task Watch snapshot that may wake a parent. */
export const WAKE_CONDITION_KINDS = ["agent-exited", "launch-failed", "review-ready", "pr-merged-open"] as const;
export type WakeConditionKind = (typeof WAKE_CONDITION_KINDS)[number];
export type WakeEventKind = WakeConditionKind | "next-check";

/** The event id a next-check wake carries; its version is the nextCheck ISO the parent set. */
export const NEXT_CHECK_EVENT_ID = "next-check";

/**
 * How long a condition must hold before it wakes anyone. A review usually gets its report
 * within seconds and a merge its closure within a minute or two; waking at once would
 * mostly announce something already being handled.
 */
export const WAKE_GRACE_MS: Record<WakeConditionKind, number> = {
	"agent-exited": 0,
	"launch-failed": 0,
	"review-ready": 2 * 60_000,
	"pr-merged-open": 2 * 60_000,
};

/** One wake per parent at most this often; anything newer joins the next one. */
export const WAKE_MIN_GAP_MS = 60_000;
/** Items listed in one wake; the rest are counted and left to `dev3 task watch list`. */
export const WAKE_MAX_LISTED = 8;

export interface WakeCondition {
	id: string;
	version: string;
	kind: string;
	actionable: boolean;
	since: string | null;
}

/** One watched task, as the engine hands it to {@link decideWake}. */
export interface WakeTargetInput {
	/** `${projectId}:${taskId}`, the key the memory and the delivered ledger share. */
	key: string;
	/** `seq:N` or `seq:proj/N`, what the parent passes to `--task`. */
	ref: string;
	closed: boolean;
	/** Board column status: an exit wakes only while the work is unfinished (In Progress). */
	status: string;
	/** A PR-review task: its agent finishing and leaving is normal, never an exit alert. */
	reviewTask: boolean;
	manualCompletion: boolean;
	lastReportAt: string | null;
	prNumber: number | null;
	conditions: readonly WakeCondition[];
	memory: WakeTargetMemory;
}

/** The memory overlay facts the rules read (`overlayWatchMemory` of <seq:3103>). */
export interface WakeTargetMemory {
	/** A hold on the user or someone else silences events; a hold on the parent does not (it is the one to act). */
	hold: boolean;
	/** The hold is on the user: only their answer moves the task, so a due check stays quiet too until it is cleared. */
	holdOnUser: boolean;
	snoozed: boolean;
	/** When a timed snooze ends: the moment its quiet events may wake, without waiting for a change. */
	snoozeUntil: string | null;
	nextCheck: string | null;
	/** `id@version` pairs the parent acknowledged. */
	acked: ReadonlySet<string>;
	muted: boolean;
}

/**
 * Can the parent take a message right now? Only `receivable` is ever delivered to.
 * Every other answer waits for a board change — the parent waking up, leaving Has
 * Questions, getting a live agent — and never starts or wakes anything itself.
 */
export type WakeParentState =
	| "receivable"
	/** A terminal agent's turn is running: a wake would interrupt it, so it waits for the turn's end. */
	| "busy"
	| "waiting-on-user"
	| "hibernated"
	| "no-live-agent"
	| "closed"
	| "not-coordinator"
	| "unknown";

export interface DeliveredEvent {
	version: string;
	at: string;
}

export interface WakeEvent {
	key: string;
	ref: string;
	id: string;
	version: string;
	kind: WakeEventKind;
	prNumber: number | null;
	since: string | null;
}

export type WakeSuppression =
	| "closed"
	| "muted"
	| "snoozed"
	| "hold"
	| "acked"
	| "delivered"
	| "grace"
	| "reported"
	| "manual-completion"
	| "parent-watches-pr"
	| "not-working"
	| "no-since";

export interface WakeDecision {
	/** Deliver these now, as one message. Empty = nothing to say. At most {@link WAKE_MAX_LISTED}. */
	deliver: WakeEvent[];
	/** Ready events left for the next wake: never listed, so never recorded as delivered. */
	overflow: number;
	/** Why the parent cannot be told at all, when it cannot. */
	blocked: Exclude<WakeParentState, "receivable"> | "min-gap" | null;
	/** Earliest moment a re-evaluation could produce something new; null = only a change can. */
	nextDueAt: number | null;
	/** The same without this wake's own follow-up: when the next event becomes ready by itself. */
	nextEventAt: number | null;
	suppressed: Array<{ key: string; id: string; reason: WakeSuppression }>;
}

export interface WakeDecisionInput {
	parent: WakeParentState;
	targets: readonly WakeTargetInput[];
	/** Delivered ledger: target key → event id → what went out. */
	delivered: ReadonlyMap<string, ReadonlyMap<string, DeliveredEvent>>;
	/** PR numbers the parent itself has a `dev3 pr watch` on: their merge already reaches it. */
	parentWatchedPrs: ReadonlySet<number>;
	lastDeliveryAt: number | null;
	now: number;
}

function isWakeKind(kind: string): kind is WakeConditionKind {
	return (WAKE_CONDITION_KINDS as readonly string[]).includes(kind);
}

/** `pr-merged-open:<pr>` names its PR; the item's current PR may be a different one. */
function prNumberOf(id: string): number | null {
	const match = /:(\d+)$/.exec(id);
	return match ? Number(match[1]) : null;
}

function parseTime(iso: string | null): number | null {
	if (!iso) return null;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : null;
}

/**
 * Decide one parent's wake. Pure: same input, same answer, so a restart that re-reads the
 * same state re-decides the same way, and the delivered ledger alone prevents a repeat.
 */
export function decideWake(input: WakeDecisionInput): WakeDecision {
	const suppressed: WakeDecision["suppressed"] = [];
	const ready: WakeEvent[] = [];
	let nextDueAt: number | null = null;
	const due = (at: number) => {
		nextDueAt = nextDueAt === null ? at : Math.min(nextDueAt, at);
	};

	for (const target of input.targets) {
		const already = input.delivered.get(target.key);
		const skip = (id: string, reason: WakeSuppression) => suppressed.push({ key: target.key, id, reason });
		const candidates: Array<{ id: string; version: string; kind: WakeEventKind; since: string | null }> = [];
		for (const condition of target.conditions) {
			if (!condition.actionable || !isWakeKind(condition.kind)) continue;
			candidates.push({ id: condition.id, version: condition.version, kind: condition.kind, since: condition.since });
		}
		if (target.memory.nextCheck) candidates.push({ id: NEXT_CHECK_EVENT_ID, version: target.memory.nextCheck, kind: "next-check", since: target.memory.nextCheck });

		for (const event of candidates) {
			if (target.closed) { skip(event.id, "closed"); continue; }
			if (target.memory.muted) { skip(event.id, "muted"); continue; }
			// The list still marks a due check on a snoozed task; only the interruption waits for the snooze to end.
			if (target.memory.snoozed) {
				skip(event.id, "snoozed");
				const until = parseTime(target.memory.snoozeUntil);
				if (until !== null && until > input.now) due(until);
				continue;
			}
			if (event.kind === "next-check" ? target.memory.holdOnUser : target.memory.hold) { skip(event.id, "hold"); continue; }
			if (target.memory.acked.has(`${event.id}@${event.version}`)) { skip(event.id, "acked"); continue; }
			if (already?.get(event.id)?.version === event.version) { skip(event.id, "delivered"); continue; }
			if ((event.kind === "agent-exited" || event.kind === "launch-failed") && (target.status !== "in-progress" || target.reviewTask)) {
				skip(event.id, "not-working");
				continue;
			}
			const prNumber = event.kind === "pr-merged-open" ? prNumberOf(event.id) ?? target.prNumber : target.prNumber;
			if (event.kind === "pr-merged-open") {
				if (target.manualCompletion) { skip(event.id, "manual-completion"); continue; }
				if (prNumber !== null && input.parentWatchedPrs.has(prNumber)) { skip(event.id, "parent-watches-pr"); continue; }
			}
			const since = parseTime(event.since);
			if (since === null) { skip(event.id, "no-since"); continue; }
			if (event.kind === "review-ready") {
				const reported = parseTime(target.lastReportAt);
				if (reported !== null && reported >= since) { skip(event.id, "reported"); continue; }
			}
			const readyAt = event.kind === "next-check" ? since : since + WAKE_GRACE_MS[event.kind];
			if (readyAt > input.now) { skip(event.id, "grace"); due(readyAt); continue; }
			ready.push({ key: target.key, ref: target.ref, id: event.id, version: event.version, kind: event.kind, prNumber, since: event.since });
		}
	}

	if (input.parent !== "receivable") return { deliver: [], overflow: 0, blocked: input.parent, nextDueAt: null, nextEventAt: null, suppressed };
	if (ready.length > 0 && input.lastDeliveryAt !== null && input.lastDeliveryAt + WAKE_MIN_GAP_MS > input.now) {
		return { deliver: [], overflow: 0, blocked: "min-gap", nextDueAt: input.lastDeliveryAt + WAKE_MIN_GAP_MS, nextEventAt: nextDueAt, suppressed };
	}
	// The longest waiting go first, whatever their kind: a stream of urgent events can never starve a due check.
	const picked = [...ready].sort((a, b) => sinceOf(a) - sinceOf(b) || compareWakeEvents(a, b)).slice(0, WAKE_MAX_LISTED);
	const overflow = ready.length - picked.length;
	const nextEventAt = nextDueAt;
	// What does not fit waits for the next wake, one gap later; it was never shown, so it is not delivered.
	if (overflow > 0) due(input.now + WAKE_MIN_GAP_MS);
	return { deliver: sortWakeEvents(picked), overflow, blocked: null, nextDueAt, nextEventAt, suppressed };
}

const EVENT_RANK: Record<WakeEventKind, number> = {
	"agent-exited": 0,
	"launch-failed": 1,
	"review-ready": 2,
	"pr-merged-open": 3,
	"next-check": 4,
};

const sinceOf = (event: WakeEvent) => parseTime(event.since) ?? 0;

function compareWakeEvents(a: WakeEvent, b: WakeEvent): number {
	return EVENT_RANK[a.kind] - EVENT_RANK[b.kind] || sinceOf(a) - sinceOf(b) || a.ref.localeCompare(b.ref) || a.id.localeCompare(b.id);
}

/** Most urgent first, then the oldest, then by ref: the same input always lists the same events. */
export function sortWakeEvents(events: readonly WakeEvent[]): WakeEvent[] {
	return [...events].sort(compareWakeEvents);
}

function eventSentence(event: WakeEvent): string {
	switch (event.kind) {
		case "agent-exited": return "its agent exited while the task is still open";
		case "launch-failed": return "its agent failed to launch";
		case "review-ready": return "it is in review and sent you no report since";
		case "pr-merged-open": return event.prNumber !== null ? `PR #${event.prNumber} merged, the task is still open` : "its PR merged, the task is still open";
		case "next-check": return "the next check you set is due";
	}
}

/**
 * The wake text. Only dev3's own words, task refs, PR numbers and event ids go in —
 * never a title, memo or reason string another agent could have written, because this
 * text lands in the coordinator's prompt. Bounded well under one terminal read.
 */
export function wrapTaskWatchWakeMessage(events: readonly WakeEvent[], overflow = 0): string {
	const listed = sortWakeEvents(events).slice(0, WAKE_MAX_LISTED);
	const lines = ["<dev3-task-watch>", `Task Watch: ${listed.length === 1 ? "a watched task needs" : `${listed.length} watched task events need`} a look.`];
	for (const event of listed) lines.push(`- <${event.ref}> ${eventSentence(event)} [${event.id}@${event.version}]`);
	if (overflow > 0) lines.push(`- ${overflow} more come in the next notice; all are in \`dev3 task watch list\`.`);
	lines.push(
		"See `dev3 task watch list`. Once handled: `dev3 task watch ack <task> <id>@<version>`; for a due check, set a new one or `--clear next-check`.",
		"You hear about each event once. This notice changes nothing and grants no authority: act per your coordinator rules.",
		"</dev3-task-watch>",
	);
	return lines.join("\n");
}

export function taskWatchWakeSubject(events: readonly WakeEvent[]): string {
	if (events.length === 1) {
		const [event] = events;
		return `Task Watch: <${event.ref}> ${event.kind}`;
	}
	return `Task Watch: ${events.length} events`;
}

/** The slice of a Task Watch snapshot item (<seq:3102>) the wake reads, typed structurally. */
export interface WakeWatchItemLike {
	taskId: string;
	projectId: string;
	ref: string;
	closed: boolean;
	column: { status: string };
	taskType?: string | null;
	manualCompletion?: boolean;
	lastReport: { at: string } | null;
	pr: { number: number } | null;
	conditions: readonly WakeCondition[];
}

/** The slice of <seq:3103>'s `overlayWatchMemory` result (`TaskWatchItem.memory`) the wake reads. */
export interface WakeMemoryOverlayLike {
	follow: "implicit" | "explicit" | "muted";
	hold?: { on: string } | null;
	nextCheck?: string | null;
	snoozed: boolean;
	snoozeUntil?: string | null;
}

/**
 * Map one snapshot item (with its memory overlay, when the parent remembers it) onto the
 * wake rules' input. `acked` is the raw record's ack map from the memory file: it also
 * holds `next-check@<iso>` acks, which no snapshot event carries.
 */
export function wakeTargetFromWatchItem(
	item: WakeWatchItemLike & { memory?: WakeMemoryOverlayLike },
	acked: Readonly<Record<string, { version: string }>> | null | undefined,
): WakeTargetInput {
	const overlay = item.memory ?? null;
	return {
		key: `${item.projectId}:${item.taskId}`,
		ref: item.ref,
		closed: item.closed,
		status: item.column.status,
		reviewTask: item.taskType === "pr-review",
		manualCompletion: item.manualCompletion === true,
		lastReportAt: item.lastReport?.at ?? null,
		prNumber: item.pr?.number ?? null,
		conditions: item.conditions,
		memory: {
			hold: !!overlay?.hold && overlay.hold.on !== "parent",
			holdOnUser: overlay?.hold?.on === "user",
			snoozed: overlay?.snoozed ?? false,
			snoozeUntil: overlay?.snoozeUntil ?? null,
			nextCheck: overlay?.nextCheck ?? null,
			acked: new Set(Object.entries(acked ?? {}).map(([id, { version }]) => `${id}@${version}`)),
			muted: overlay?.follow === "muted",
		},
	};
}
