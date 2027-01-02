/** Shared recipient-project log store for the header and live traffic surface. */

import {
	foldFirstContact,
	isUserOrigin,
	mergeFirstContacts,
	type AgentFirstContactMap,
	type AgentMessageLogPage,
	type AgentMessageLogRow,
} from "../shared/agent-message-log";
import type { AgentPromptDeliveryStatus } from "../shared/agent-prompt-delivery";
import { DEFAULT_LOG_RETENTION_DAYS } from "../shared/log-retention";
import { api } from "./rpc";

/**
 * When the user last looked at the traffic.
 *
 * The header pill is UNREAD-driven, not recency-driven: it exists to say "there
 * is something you have not seen", so the only clock that matters is the user's
 * own last look. Per browser, like the theme and the locale — the same person on
 * a phone and on the desktop is reading two different screens.
 */
const SEEN_KEY = "dev3-agent-traffic-seen";

function readSeen(): number {
	try {
		const stored = Number(localStorage.getItem(SEEN_KEY));
		if (Number.isFinite(stored) && stored > 0) return stored;
	} catch {
		// Private mode / storage disabled: fall through to the first-look default.
	}
	return 0;
}

let seenAt: number | null = null;

/**
 * The user has never opened this before, so nothing in 30 days of history counts
 * as unread — "since you last clicked" has no meaning yet. Stamping the first
 * look is what keeps a fresh install from opening on a badge of 400.
 */
export function trafficSeenAt(): number {
	if (seenAt === null) {
		seenAt = readSeen();
		if (seenAt === 0) {
			seenAt = Date.now();
			writeSeen(seenAt);
		}
	}
	return seenAt;
}

function writeSeen(at: number): void {
	try {
		localStorage.setItem(SEEN_KEY, String(at));
	} catch {
		// Unwritable storage just means the badge returns after a reload.
	}
}

/** Called when the user opens either traffic surface. */
export function markTrafficSeen(): void {
	seenAt = Date.now();
	writeSeen(seenAt);
	for (const projectId of states.keys()) emit(projectId);
}

/** Messages that landed after the user's last look. */
export function unreadRows(rows: AgentMessageLogRow[], since = trafficSeenAt()): AgentMessageLogRow[] {
	return rows.filter((row) => {
		const at = Date.parse(row.at);
		// Anything dev3 itself sent is not traffic. A message the user sent is,
		// which is why the sender-less check asks about provenance rather than
		// treating every null sender as dev3.
		if (Number.isNaN(at)) return false;
		if (row.fromSeq === null && row.fromTaskId === null && !isUserOrigin(row)) return false;
		return at > since;
	});
}

/** Test seam: forget the cached last-look stamp. */
export function resetTrafficSeen(): void {
	seenAt = null;
	try {
		localStorage.removeItem(SEEN_KEY);
	} catch {
		// Nothing stored to forget.
	}
}

/** A message whose text never provably reached the receiver's pane. */
export function isUnsettled(status: AgentPromptDeliveryStatus): boolean {
	return status === "unconfirmed" || status === "not-delivered";
}

/** Two tasks and the state their messages add up to. */
export interface TrafficPair {
	/** Stable key: the two task ids, ordered, so direction cannot split a pair. */
	key: string;
	/** Sender of the newest recorded attempt. */
	fromSeq: number | null;
	fromTitle?: string;
	/** Receiver of the newest recorded attempt. */
	toSeq: number;
	toTitle?: string;
	toTaskId: string;
	toProjectId: string;
	count: number;
	/** The newest row, verbatim. */
	last: AgentMessageLogRow;
	/** Epoch ms of the newest row; `0` when its timestamp is unparseable. */
	lastAt: number;
	/** True while any row of the pair has no proof of delivery. */
	unsettled: boolean;
}

export interface TrafficState {
	rows: AgentMessageLogRow[];
	/** Durable earliest `toTaskId -> fromTaskId` timestamps, preserved across page eviction/expansion. */
	firstContacts: AgentFirstContactMap;
	/** Oldest day still on disk, `YYYY-MM-DD`, or null when there is no history. */
	oldestDay: string | null;
	/** Days of history kept; null when everything is kept. */
	retentionDays: number | null;
	/** True when the page was cut short and older rows exist on disk. */
	hasMore: boolean;
	loading: boolean;
	loaded: boolean;
	error?: boolean;
}

const EMPTY: TrafficState = {
	rows: [],
	firstContacts: {},
	oldestDay: null,
	retentionDays: DEFAULT_LOG_RETENTION_DAYS,
	hasMore: false,
	loading: false,
	loaded: false,
};

function rowTime(row: AgentMessageLogRow): number {
	const at = Date.parse(row.at);
	return Number.isNaN(at) ? 0 : at;
}

function pairKey(row: AgentMessageLogRow): string {
	const from = row.fromTaskId ?? (isUserOrigin(row) ? "dev3:user" : `seq:${row.fromSeq ?? "?"}`);
	return [JSON.stringify([row.fromProjectId ?? row.toProjectId, from]), JSON.stringify([row.toProjectId, row.toTaskId])].sort().join("|");
}

/** Fold recorded attempts into pairs, newest first; direction does not imply a reply obligation. */
export function derivePairs(rows: AgentMessageLogRow[]): TrafficPair[] {
	const byKey = new Map<string, TrafficPair>();
	for (const row of rows) {
		// A row with no sender AND no proven origin is a hand-off from dev3 itself,
		// not traffic. A row the user sent is traffic and keeps its pair.
		if (row.fromSeq === null && row.fromTaskId === null && !isUserOrigin(row)) continue;
		const key = pairKey(row);
		const at = rowTime(row);
		const existing = byKey.get(key);
		if (!existing) {
			byKey.set(key, {
				key,
				fromSeq: row.fromSeq,
				fromTitle: row.fromTitle,
				toSeq: row.toSeq,
				toTitle: row.toTitle,
				toTaskId: row.toTaskId,
				toProjectId: row.toProjectId,
				count: 1,
				last: row,
				lastAt: at,
				unsettled: isUnsettled(row.status),
			});
			continue;
		}
		existing.count += 1;
		existing.unsettled = existing.unsettled || isUnsettled(row.status);
		if (at > existing.lastAt) {
			existing.fromSeq = row.fromSeq;
			existing.fromTitle = row.fromTitle;
			existing.toSeq = row.toSeq;
			existing.toTitle = row.toTitle;
			existing.toTaskId = row.toTaskId;
			existing.toProjectId = row.toProjectId;
			existing.last = row;
			existing.lastAt = at;
		}
	}
	return [...byKey.values()].sort((a, b) => b.lastAt - a.lastAt);
}

/* ── store ──────────────────────────────────────────────────────────────── */

const states = new Map<string, TrafficState>();
const listeners = new Set<(projectId: string) => void>();
const refetchTimers = new Map<string, ReturnType<typeof setTimeout>[]>();

/** Durable append notifications coalesce bursts without polling or guessing delivery timing. */
const REFETCH_DEBOUNCE_MS = 100;
const requestedLimits = new Map<string, number>();
const loadVersions = new Map<string, number>();

export function getTrafficState(projectId: string | null | undefined): TrafficState {
	if (!projectId) return EMPTY;
	return states.get(projectId) ?? EMPTY;
}

export function subscribeTraffic(listener: (projectId: string) => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function emit(projectId: string): void {
	for (const listener of listeners) listener(projectId);
}

function patch(projectId: string, next: Partial<TrafficState>): void {
	states.set(projectId, { ...getTrafficState(projectId), ...next });
	emit(projectId);
}

export async function loadTraffic(projectId: string, limit = 500): Promise<void> {
	if (!projectId) return;
	const retainedLimit = Math.max(limit, requestedLimits.get(projectId) ?? 0);
	requestedLimits.set(projectId, retainedLimit);
	const version = (loadVersions.get(projectId) ?? 0) + 1;
	loadVersions.set(projectId, version);
	patch(projectId, { loading: true, error: false });
	try {
		const page: AgentMessageLogPage = await api.request.readAgentMessageLog({ projectId, limit: retainedLimit });
		if (loadVersions.get(projectId) !== version) return;
		const existing = getTrafficState(projectId).firstContacts;
		let merged = mergeFirstContacts(existing, page.firstContacts);
		// Fold returned rows too so mocks or older hosts without `firstContacts` still stay monotonic across eviction.
		const rowContacts: AgentFirstContactMap = {};
		for (const row of page.rows) foldFirstContact(rowContacts, row);
		merged = mergeFirstContacts(merged, rowContacts);
		patch(projectId, {
			rows: page.rows,
			firstContacts: merged,
			oldestDay: page.oldestDay,
			retentionDays: page.retentionDays,
			hasMore: page.hasMore,
			loading: false,
			loaded: true,
		});
	} catch {
		// A project with no traffic answers with an empty page, so a throw here is a
		// transport failure: keep whatever was already shown rather than blanking it.
		if (loadVersions.get(projectId) !== version) return;
		patch(projectId, { loading: false, loaded: true, error: true });
	}
}

/** Called after a durable append in this recipient project. */
export function noteTrafficArrival(projectId: string): void {
	if (!projectId) return;
	for (const timer of refetchTimers.get(projectId) ?? []) clearTimeout(timer);
	refetchTimers.set(projectId, [
		setTimeout(() => void loadTraffic(projectId), REFETCH_DEBOUNCE_MS),
	]);
}

/** Test seam: drop every cached page, listener and pending refetch. */
export function resetTrafficStore(): void {
	for (const timers of refetchTimers.values()) for (const timer of timers) clearTimeout(timer);
	refetchTimers.clear();
	states.clear();
	requestedLimits.clear();
	loadVersions.clear();
	listeners.clear();
}
