/**
 * Versioned coordinator/layout record for the native multi-pane coordinator
 * (seq 1283).
 *
 * MINIMAL BY DESIGN: the record holds only what a fresh controller cannot
 * rediscover on its own — the coordinator id, its epoch, the serialized shared
 * `SplitTree`, the logical-pane → registry-session binding, and the optional main-half
 * baseline (an older writer drops it, which reads as "no baseline"). Everything else
 * (host pid, shell pid, endpoint, ownership evidence, PTY size) already lives in
 * the per-pane registry record and is read from there, never duplicated here.
 *
 * OWNERSHIP-SAFE WRITES: publication is tmp-write + rename, so a reader never
 * sees a torn file, and removal is a compare-and-swap on `epoch` — a stale
 * controller can never erase a coordinator that was torn down and recreated
 * under the same id.
 *
 * COMPATIBILITY: parse returns null for anything whose schemaVersion is not
 * exactly this build's — a newer record is unreadable-and-not-ours, never
 * migrated in place.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { MAIN_HALF_MANUAL, MAIN_HALF_PENDING, type NativeMainHalfBaseline } from "../../shared/main-half-layout";
import { listPaneIds, restoreSplitTree, serializeSplitTree, type SplitTree } from "../../shared/split-tree";
import { isValidSessionId } from "../native-terminal-registry/paths";
import {
	coordinatorDir,
	coordinatorRecordFile,
	isValidCoordinatorId,
	multipaneRootDir,
	paneSessionId,
} from "./paths";

export const NATIVE_MULTIPANE_SCHEMA_VERSION = 1 as const;

/** One logical pane bound to exactly one registry-owned PTY host. */
export interface MultipanePaneEntry {
	paneId: string;
	sessionId: string;
}

export interface MultipaneCellSize {
	cols: number;
	rows: number;
}

/**
 * What dev3 remembers of the main-half layout, as stored: the cut tree serialized,
 * or a marker. Optional in the record — an older build drops it, which reads as "no baseline".
 */
export type MultipaneMainHalf =
	| { kind: "applied"; layout: string; grid: MultipaneCellSize; reported: MultipaneCellSize | null }
	| { kind: "manual" }
	| { kind: "pending" };

export interface NativeMultipaneRecord {
	schemaVersion: typeof NATIVE_MULTIPANE_SCHEMA_VERSION;
	coordinatorId: string;
	/** Creation stamp; doubles as the compare-and-swap guard for writes/removal. */
	epoch: string;
	updatedAt: string;
	/** Serialized shared SplitTree — membership and geometry, no client overlays. */
	layout: string;
	panes: MultipanePaneEntry[];
	/** The main-half baseline; carried through every rewrite of the record. */
	mainHalf?: MultipaneMainHalf;
}

export function mainHalfToRecord(baseline: NativeMainHalfBaseline): MultipaneMainHalf {
	if (baseline === MAIN_HALF_MANUAL) return { kind: "manual" };
	if (baseline === MAIN_HALF_PENDING) return { kind: "pending" };
	return { kind: "applied", layout: serializeSplitTree(baseline.tree), grid: baseline.grid, reported: baseline.reported };
}

/** The stored baseline as dev3 uses it; `undefined` when the record holds none or one it cannot restore. */
export function mainHalfFromRecord(stored: MultipaneMainHalf | undefined): NativeMainHalfBaseline | undefined {
	if (!stored) return undefined;
	if (stored.kind === "manual") return MAIN_HALF_MANUAL;
	if (stored.kind === "pending") return MAIN_HALF_PENDING;
	const tree = restoreSplitTree(stored.layout);
	return tree ? { tree, grid: stored.grid, reported: stored.reported } : undefined;
}

function parseCellSize(value: unknown): MultipaneCellSize | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const { cols, rows } = value as Record<string, unknown>;
	return Number.isInteger(cols) && Number.isInteger(rows) && (cols as number) > 0 && (rows as number) > 0
		? { cols: cols as number, rows: rows as number }
		: null;
}

/** Lenient: anything missing, malformed or of an unknown kind is absent, never a reason to reject the record. */
function parseMainHalf(value: unknown): MultipaneMainHalf | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const { kind, layout, grid, reported } = value as Record<string, unknown>;
	if (kind === "manual" || kind === "pending") return { kind };
	if (kind !== "applied" || typeof layout !== "string" || !restoreSplitTree(layout)) return undefined;
	const parsedGrid = parseCellSize(grid);
	if (!parsedGrid) return undefined;
	if (reported === null) return { kind, layout, grid: parsedGrid, reported: null };
	const parsedReported = parseCellSize(reported);
	return parsedReported ? { kind, layout, grid: parsedGrid, reported: parsedReported } : undefined;
}

export function serializeMultipaneRecord(record: NativeMultipaneRecord): string {
	return `${JSON.stringify(record, null, 2)}\n`;
}

function parsePanes(value: unknown): MultipanePaneEntry[] | null {
	if (!Array.isArray(value) || value.length === 0) return null;
	const panes: MultipanePaneEntry[] = [];
	const sessionIds = new Set<string>();
	for (const entry of value) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
		const { paneId, sessionId } = entry as Record<string, unknown>;
		if (typeof paneId !== "string" || paneId.length === 0) return null;
		if (typeof sessionId !== "string" || !isValidSessionId(sessionId)) return null;
		if (sessionIds.has(sessionId)) return null;
		sessionIds.add(sessionId);
		panes.push({ paneId, sessionId });
	}
	return panes;
}

/**
 * Parse + strictly validate a record. The layout must restore to a valid
 * SplitTree whose pane set is exactly the bound pane set, in the same order —
 * a record that disagrees with itself is unreadable rather than half-adopted.
 */
export function parseMultipaneRecord(text: string): NativeMultipaneRecord | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (r.schemaVersion !== NATIVE_MULTIPANE_SCHEMA_VERSION) return null;
	if (
		typeof r.coordinatorId !== "string" ||
		!isValidCoordinatorId(r.coordinatorId) ||
		typeof r.epoch !== "string" ||
		r.epoch.length === 0 ||
		typeof r.updatedAt !== "string" ||
		typeof r.layout !== "string"
	) {
		return null;
	}
	const tree = restoreSplitTree(r.layout);
	if (!tree) return null;
	const panes = parsePanes(r.panes);
	if (!panes) return null;
	const layoutPaneIds = listPaneIds(tree);
	if (layoutPaneIds.length !== panes.length) return null;
	if (layoutPaneIds.some((paneId, index) => panes[index]?.paneId !== paneId)) return null;
	const mainHalf = parseMainHalf(r.mainHalf);
	return {
		schemaVersion: NATIVE_MULTIPANE_SCHEMA_VERSION,
		coordinatorId: r.coordinatorId,
		epoch: r.epoch,
		updatedAt: r.updatedAt,
		layout: r.layout,
		panes,
		...(mainHalf ? { mainHalf } : {}),
	};
}

/**
 * Whether a record is actually BOUND to the coordinator it was read for. Every
 * field can be valid and the record still describe someone else's processes: it
 * may have been copied from another coordinator, or a pane may have been bound to
 * a session id that coordinator never derives. So the id it carries must be the id
 * we asked for, and each pane's session must be exactly `paneSessionId` of it.
 */
export function isBoundTo(coordinatorId: string, record: NativeMultipaneRecord): boolean {
	if (record.coordinatorId !== coordinatorId) return false;
	try {
		return record.panes.every((pane) => pane.sessionId === paneSessionId(coordinatorId, pane.paneId));
	} catch {
		// A pane id that maps to no valid session id at all is misbound by definition.
		return false;
	}
}

export function readMultipaneRecord(coordinatorId: string): NativeMultipaneRecord | null {
	let record: NativeMultipaneRecord | null;
	try {
		record = parseMultipaneRecord(readFileSync(coordinatorRecordFile(coordinatorId), "utf8"));
	} catch {
		return null;
	}
	return record && isBoundTo(coordinatorId, record) ? record : null;
}

/**
 * A coordinator record that exists but cannot be interpreted — corrupt bytes, or a
 * schema this build does not know. Distinct from "no record", which is a real
 * answer; this one means the pane set is unknown, and a caller about to open a pane
 * must not read it as "there is nothing here".
 */
export class MultipaneRecordUnreadableError extends Error {
	constructor(
		readonly coordinatorId: string,
		readonly reason: "unreadable-file" | "invalid" | "misbound",
		cause?: unknown,
	) {
		super(
			`the coordinator record of ${coordinatorId} exists but is ${MISBIND_REASONS[reason]}`,
			cause === undefined ? undefined : { cause },
		);
		this.name = "MultipaneRecordUnreadableError";
	}
}

const MISBIND_REASONS = {
	"unreadable-file": "unreadable",
	invalid: "not a record this build understands",
	misbound: "bound to a different coordinator or to panes it does not own",
} as const;

/**
 * {@link readMultipaneRecord} that only reports `null` for a record that is
 * genuinely ABSENT. A file that is there but unparseable throws, so the difference
 * between "this task owns no panes" and "I cannot tell" survives the read.
 */
export function readMultipaneRecordStrict(coordinatorId: string): NativeMultipaneRecord | null {
	let text: string;
	try {
		text = readFileSync(coordinatorRecordFile(coordinatorId), "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
		throw new MultipaneRecordUnreadableError(coordinatorId, "unreadable-file", err);
	}
	const record = parseMultipaneRecord(text);
	if (!record) throw new MultipaneRecordUnreadableError(coordinatorId, "invalid");
	// Structurally valid is not the same as ours: a same-schema record naming another
	// coordinator, or panes whose sessions this coordinator never derives, points at
	// processes we cannot account for — refuse instead of adopting them.
	if (!isBoundTo(coordinatorId, record)) throw new MultipaneRecordUnreadableError(coordinatorId, "misbound");
	return record;
}

/** The restored shared layout of a record; null when it is not this schema. */
export function recordLayout(record: NativeMultipaneRecord): SplitTree | null {
	return restoreSplitTree(record.layout);
}

/** Atomically publish a coordinator record (tmp write + rename). */
export function writeMultipaneRecordAtomic(record: NativeMultipaneRecord): void {
	const dir = coordinatorDir(record.coordinatorId);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const target = coordinatorRecordFile(record.coordinatorId);
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(tmp, serializeMultipaneRecord(record), { mode: 0o600 });
	renameSync(tmp, target);
}

/**
 * Remove a coordinator record, but ONLY when its on-disk epoch still matches
 * `expectedEpoch`. Returns false when the guard rejects the removal (the record
 * belongs to a newer coordinator) and true when the state is gone — including
 * when it was already gone, so repeated cleanup is safe.
 */
export function removeMultipaneRecord(coordinatorId: string, expectedEpoch: string): boolean {
	const current = readMultipaneRecord(coordinatorId);
	if (!current) {
		pruneCoordinatorDir(coordinatorId);
		return true;
	}
	if (current.epoch !== expectedEpoch) return false;
	try {
		unlinkSync(coordinatorRecordFile(coordinatorId));
	} catch {
		// concurrent removal — the post-condition (record gone) still holds
	}
	pruneCoordinatorDir(coordinatorId);
	return !existsSync(coordinatorRecordFile(coordinatorId));
}

/** Drop the coordinator directory once it holds nothing (no-op while locked). */
export function pruneCoordinatorDir(coordinatorId: string): void {
	try {
		rmdirSync(coordinatorDir(coordinatorId));
	} catch {
		// dir not empty (unknown siblings) or already gone — leave it
	}
}

/** Every discoverable coordinator id, sorted; unreadable entries are skipped. */
export function listCoordinatorIds(): string[] {
	try {
		return readdirSync(multipaneRootDir(), { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && isValidCoordinatorId(entry.name))
			.map((entry) => entry.name)
			.sort((a, b) => a.localeCompare(b));
	} catch {
		return [];
	}
}
