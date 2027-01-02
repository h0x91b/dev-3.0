/**
 * The on-disk shape of one delivered message, and the rules that keep the file
 * append-only and safe for two app instances at once.
 *
 * Until this existed, task-to-task traffic left no trace: `dev3 message` types
 * straight into the recipient's pane and the only record was a 30-second toast.
 * A user who stepped away could not reconstruct what the coordinator and its
 * workers said to each other.
 *
 * Pure and shared: the bun writer, the reader and the renderer all speak this
 * type, so a row can never mean two different things at the two ends.
 */

import type { AgentPromptDeliveryStatus } from "./agent-prompt-delivery";

/** Schema version. Bumped only when a reader must branch; readers skip unknown values. */
export const AGENT_MESSAGE_LOG_VERSION = 1;

/**
 * Hard ceiling on one serialised row, including its newline.
 *
 * Load-bearing for concurrency, not for disk. Appends from two processes are
 * interleaving-safe only while each row is a single `write()`; a buffer large
 * enough to be split by a short write could tear a line in half. Bodies over
 * {@link AGENT_MESSAGE_SPILL_THRESHOLD_BYTES} (4 KB) already travel as a
 * spill-file pointer, so a real row sits far below this.
 */
export const AGENT_MESSAGE_LOG_MAX_ROW_BYTES = 8_192;

/** Marker appended to a body clipped by {@link AGENT_MESSAGE_LOG_MAX_ROW_BYTES}. */
export const AGENT_MESSAGE_LOG_TRUNCATION_MARK = "…[truncated by the message log]";

/**
 * What the recipient's pane actually received.
 *
 * - `text` — the body itself, verbatim.
 * - `spill-pointer` — the body was too large to type, so a file was written next
 *   to the task and the pane got a pointer to it. `spillPath` names that file.
 *   It lives in the task directory and dies with the task on cleanup, so an old
 *   row's pointer may name a file that no longer exists — the row then documents
 *   that a large message was sent, and nothing more.
 */
export type AgentMessageBodyKind = "text" | "spill-pointer";

/** Immediate `dev3 message` send versus a queued "Send later" fire. */
export type AgentMessageLogKind = "immediate" | "scheduled";

/**
 * Who submitted the message, on the rows where dev3 can prove it.
 *
 * `"user"` is stamped at the call site by the few paths that are provably a human
 * acting in this app — never derived from a row's shape. A null sender is NOT the
 * user: it is also a dev3 hand-off, a live page in a browser tab, and a `dev3 message`
 * run outside a worktree, which are three different things wearing the same face.
 * Absent therefore means unknown, and a reader must treat it as unknown. `"dev3"` is
 * the app itself speaking on a subscription an agent made (`dev3 pr watch`).
 * `"external-sender"` is a registered outside agent (`dev3 message --as-sender`),
 * named in `fromSender` — self-asserted, so attribution and never proof. It is
 * never stored on a queued message: `--as-sender` refuses `--in`/`--at`.
 */
export type AgentMessageOrigin = "user" | "dev3" | "external-sender";

/**
 * The one place that answers "did the user send this?".
 *
 * A predicate rather than an inline comparison so the rule cannot be re-derived
 * differently in the two renderers and the store — the failure it guards against
 * is one surface quietly deciding a null sender is good enough.
 */
export function isUserOrigin(row: Pick<AgentMessageLogRow, "origin">): boolean {
	return row.origin === "user";
}

/** One delivered (or attempted) message. Written once, never amended. */
export interface AgentMessageLogRow {
	v: number;
	/** ISO timestamp of the delivery attempt, not of authoring. */
	at: string;
	/** The message's id — what `dev3 message --json` printed. Absent on older rows. */
	messageId?: string;
	/** Sender task, or null when no agent wrote it (a UI button, a dev3 hand-off). */
	fromTaskId: string | null;
	fromSeq: number | null;
	fromTitle?: string;
	fromProjectId?: string;
	/** The external sender id on `origin: "external-sender"` rows; `fromTitle` holds its label. */
	fromSender?: string;
	toTaskId: string;
	toSeq: number;
	toTitle?: string;
	toProjectId: string;
	kind: AgentMessageLogKind;
	/**
	 * Provenance, when it is provable. Absent on every row written before this
	 * existed and on every path that cannot prove who acted — see
	 * {@link AgentMessageOrigin}. Additive and optional: an older app reads the row
	 * and ignores the field.
	 */
	origin?: AgentMessageOrigin;
	/** ISO time the message was queued for, on `scheduled` rows only. */
	scheduledFor?: string;
	/**
	 * The sender's one-line summary — what the traffic surfaces render for this
	 * row. Required on every `dev3 message` since it was introduced; absent on
	 * rows written before that, and on the few internal hand-offs that are not
	 * agent traffic. A reader falls back to the body's head, exactly as it did
	 * before the field existed. Never derived at write time: a guessed subject
	 * would be indistinguishable from one an agent chose.
	 */
	subject?: string;
	body: string;
	bodyKind: AgentMessageBodyKind;
	spillPath?: string;
	/** The pane it went to, and which of the task's agents runs there, when known. Additive. */
	toPaneId?: string;
	toAgentRole?: "main" | "agent" | "review";
	/** The delivery verdict — `unconfirmed` is its own answer, never folded away. */
	status: AgentPromptDeliveryStatus;
	reason?: string;
	detail?: string;
	/** How the message reached the agent, when not by typing. Set by the reader from a receipt. */
	deliveredVia?: AgentMessageReceiptRoute;
	/** When the receipt was written. Set by the reader from a receipt. */
	deliveredAt?: string;
}

/** `hook`: the agent's own tool hook took it. `mod`: dev3's mod in a Claude session handed it over. `turn-end`: it waited for the agent's turn to end. */
export type AgentMessageReceiptRoute = "hook" | "mod" | "turn-end";

const RECEIPT_STATUSES: readonly string[] = ["delivered", "unconfirmed", "not-delivered"];

/**
 * The later word on message `receiptFor`: a hook took it, or what became of it in Claude's own queue. It shares
 * the day-file with the rows but has no recipient, seq or body, so a reader that
 * predates receipts drops it as an untrusted line instead of listing an empty message.
 */
export interface AgentMessageLogReceipt {
	v: typeof AGENT_MESSAGE_LOG_VERSION;
	at: string;
	receiptFor: string;
	status: Exclude<AgentPromptDeliveryStatus, "held">;
	deliveredVia: AgentMessageReceiptRoute;
	detail?: string;
}

/** Everything needed to write a row, minus the version and the clock. */
export type AgentMessageLogInput = Omit<AgentMessageLogRow, "v">;

/**
 * Earliest recorded message timestamp (epoch ms) per same-project recipient -> sender
 * task pair (`toTaskId -> fromTaskId -> earliestAtMs`). Backed by a durable sidecar
 * file beside the day logs so paging, eviction, and retention pruning never change
 * which coordinator first wrote to a task.
 */
export type AgentFirstContactMap = Record<string, Record<string, number>>;

/** Fold one message row into `target`, mutating it and returning true when an earlier contact was recorded. */
export function foldFirstContact(
	target: AgentFirstContactMap,
	row: Pick<AgentMessageLogRow, "fromTaskId" | "fromProjectId" | "toTaskId" | "toProjectId" | "at">,
): boolean {
	if (!row.fromTaskId || row.fromTaskId === row.toTaskId) return false;
	if (row.fromProjectId && row.fromProjectId !== row.toProjectId) return false;
	const at = Date.parse(row.at);
	if (!Number.isFinite(at)) return false;
	const senders = target[row.toTaskId];
	if (senders) {
		const prev = senders[row.fromTaskId];
		if (prev !== undefined && prev <= at) return false;
		senders[row.fromTaskId] = at;
		return true;
	}
	target[row.toTaskId] = { [row.fromTaskId]: at };
	return true;
}

/** Merge two first-contact maps, keeping the earliest timestamp for every `(to, from)` pair. */
export function mergeFirstContacts(
	base: AgentFirstContactMap,
	incoming?: AgentFirstContactMap,
): AgentFirstContactMap {
	if (!incoming) return base;
	let result = base;
	for (const [toId, senders] of Object.entries(incoming)) {
		for (const [fromId, at] of Object.entries(senders)) {
			if (!Number.isFinite(at)) continue;
			const prev = result[toId]?.[fromId];
			if (prev !== undefined && prev <= at) continue;
			if (result === base) {
				result = {};
				for (const [k, v] of Object.entries(base)) result[k] = { ...v };
			}
			(result[toId] ??= {})[fromId] = at;
		}
	}
	return result;
}

/** One page of history, as the reader returns it and the renderer receives it. */
export interface AgentMessageLogPage {
	/** Newest first. */
	rows: AgentMessageLogRow[];
	/**
	 * The oldest day still on disk (`YYYY-MM-DD`), or null when there is no history
	 * at all. A reader shows this so trimmed history reads as trimmed, not as
	 * silence: everything before this day was deleted by the retention policy.
	 */
	oldestDay: string | null;
	/** Days of history the retention policy keeps; null when it keeps everything. */
	retentionDays: number | null;
	/** True when `limit` cut the answer short and older rows still exist on disk. */
	hasMore: boolean;
	/** Durable earliest `toTaskId -> fromTaskId` timestamps across the full log, independent of `limit`. */
	firstContacts?: AgentFirstContactMap;
}

function utf8Bytes(text: string): number {
	return new TextEncoder().encode(text).length;
}

/** Clip `body` so the whole row fits the ceiling. Returns the body to store. */
export function clampLogBody(body: string, overheadBytes: number): string {
	const budget = AGENT_MESSAGE_LOG_MAX_ROW_BYTES - overheadBytes - utf8Bytes(AGENT_MESSAGE_LOG_TRUNCATION_MARK);
	if (utf8Bytes(body) <= AGENT_MESSAGE_LOG_MAX_ROW_BYTES - overheadBytes) return body;
	if (budget <= 0) return AGENT_MESSAGE_LOG_TRUNCATION_MARK;
	// Walk back from the byte budget so a multi-byte character is never cut in half.
	let end = Math.min(body.length, budget);
	while (end > 0 && utf8Bytes(body.slice(0, end)) > budget) end -= 1;
	return body.slice(0, end) + AGENT_MESSAGE_LOG_TRUNCATION_MARK;
}

/**
 * Serialise one row into exactly one line, guaranteed to fit the ceiling.
 *
 * The body is clamped against the size of everything else in the row, so a long
 * body shrinks and the metadata always survives — a row whose recipient or
 * outcome had been dropped would be worthless to a traffic graph.
 */
export function serializeAgentMessageLogRow(input: AgentMessageLogInput): string {
	const row: AgentMessageLogRow = { v: AGENT_MESSAGE_LOG_VERSION, ...input };
	const line = `${JSON.stringify(row)}\n`;
	if (utf8Bytes(line) <= AGENT_MESSAGE_LOG_MAX_ROW_BYTES) return line;
	const overhead = utf8Bytes(`${JSON.stringify({ ...row, body: "" })}\n`);
	return `${JSON.stringify({ ...row, body: clampLogBody(row.body, overhead) })}\n`;
}

export function serializeAgentMessageLogReceipt(input: Omit<AgentMessageLogReceipt, "v">): string {
	return `${JSON.stringify({ v: AGENT_MESSAGE_LOG_VERSION, ...input })}\n`;
}

/** A receipt line, or null for anything else (rows included). */
export function parseAgentMessageLogReceipt(line: string): AgentMessageLogReceipt | null {
	let parsed: Partial<AgentMessageLogReceipt> | null;
	try {
		parsed = JSON.parse(line.trim()) as Partial<AgentMessageLogReceipt> | null;
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || typeof parsed.receiptFor !== "string" || typeof parsed.at !== "string") return null;
	const known = parsed.deliveredVia === "hook" ? parsed.status === "delivered" : (parsed.deliveredVia === "mod" || parsed.deliveredVia === "turn-end") && RECEIPT_STATUSES.includes(parsed.status ?? "");
	return known ? parsed as AgentMessageLogReceipt : null;
}

/**
 * Parse one line, or null when it cannot be trusted.
 *
 * A torn or half-written line is expected rather than exceptional: the app can be
 * killed mid-append, and a reader that threw on one bad byte would lose the whole
 * day. Anything without a recipient and a timestamp is discarded.
 */
export function parseAgentMessageLogRow(line: string): AgentMessageLogRow | null {
	const trimmed = line.trim();
	if (!trimmed) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const row = parsed as Partial<AgentMessageLogRow>;
	if (typeof row.at !== "string" || typeof row.toTaskId !== "string" || typeof row.body !== "string") return null;
	if (typeof row.toSeq !== "number" || typeof row.status !== "string") return null;
	return row as AgentMessageLogRow;
}
