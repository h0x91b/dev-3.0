import { useSyncExternalStore } from "react";
import type { ApprovalBatch } from "../shared/approval-batch";
import type { ApprovalReason } from "../shared/approval-reason";
import type { AgentLaunchRequest, ApprovalRequester, TaskDialogSubject } from "../shared/types";

/**
 * Agent requests that ONE CLI call made together (`dev3 task move --task a,b,c
 * --status cancelled`). Each is still its own request on the server, answered one
 * by one; this store only groups them so `AgentBatchRequestModal` can show them as
 * one checklist. Starts and wakes never land here: they launch agents, so each asks
 * in its own launch dialog, one at a time.
 * See `decisions/2026/12/16/batch-agent-approvals.md`.
 */

export type BatchRowKind = "complete" | "cancel" | "reset" | "launch";

/** What the dialog asks about, for its copy. The only launch-kind request a batch takes is a hibernate. */
export type BatchAction = "complete" | "cancel" | "reset" | "hibernate";

export interface BatchRow {
	requestId: string;
	kind: BatchRowKind;
	batch: ApprovalBatch;
	taskId: string;
	projectId: string;
	taskTitle: string;
	subject?: TaskDialogSubject;
	requester?: ApprovalRequester;
	reason?: ApprovalReason;
	/** A destructive request whose task has neither a session nor a worktree: approving deletes nothing. */
	nothingToDestroy?: boolean;
	/** The full launch-kind request (a hibernate), for its countdown. */
	launch?: AgentLaunchRequest;
	/** Epoch ms the row arrived; rows that arrive while the dialog is up start unticked. */
	arrivedAt: number;
}

export interface Batch {
	id: string;
	size: number;
	action: BatchAction;
	rows: BatchRow[];
}

/** One answer per row; the kind decides which RPC carries it. */
export type BatchAnswer = (row: BatchRow, approved: boolean, extra: { attachedRepo: string | null }) => void;

let batches: Batch[] = [];
const listeners = new Set<() => void>();
/** Rows answered or resolved here: a late replay of one must not bring it back. */
const settled = new Set<string>();
const SETTLED_LIMIT = 500;

function emit(): void {
	for (const listener of [...listeners]) listener();
}

/** Null for a launch-kind request that is not a hibernate: it starts an agent, so it is never bundled. */
export function batchActionOf(row: Pick<BatchRow, "kind" | "launch">): BatchAction | null {
	if (row.kind !== "launch") return row.kind;
	return row.launch?.sessionAction?.kind === "hibernate" ? "hibernate" : null;
}

/**
 * Add a request to its batch; a request already listed or already answered is ignored.
 * False when it does not belong in a batch (it starts an agent, or another action under the
 * same id): the caller must show it in its own single dialog, or it would wait out its timeout unseen.
 */
export function addBatchRow(row: Omit<BatchRow, "arrivedAt">, now: number = Date.now()): boolean {
	if (settled.has(row.requestId)) return true;
	if (batches.some((b) => b.rows.some((r) => r.requestId === row.requestId))) return true;
	const action = batchActionOf(row);
	if (!action) return false;
	const existing = batches.find((b) => b.id === row.batch.id);
	const entry: BatchRow = { ...row, arrivedAt: now };
	if (existing) {
		// One CLI call asks one thing; a row of another kind under the same id is not part of it.
		if (existing.action !== action) return false;
		batches = batches.map((b) => b === existing
			? { ...b, rows: [...b.rows, entry].sort((x, y) => x.batch.index - y.batch.index) }
			: b);
	} else {
		batches = [...batches, { id: row.batch.id, size: row.batch.size, action, rows: [entry] }];
	}
	emit();
	return true;
}

/** Drop rows that were answered (here or on another client); a batch with no rows left closes. */
export function removeBatchRows(requestIds: readonly string[]): void {
	if (requestIds.length === 0) return;
	for (const id of requestIds) settled.add(id);
	// Only a late replay needs these, and it comes within seconds: keep the newest few hundred.
	for (const old of settled) {
		if (settled.size <= SETTLED_LIMIT) break;
		settled.delete(old);
	}
	const next = batches
		.map((b) => ({ ...b, rows: b.rows.filter((r) => !requestIds.includes(r.requestId)) }))
		.filter((b) => b.rows.length > 0);
	if (next.length === batches.length && next.every((b, i) => b.rows.length === batches[i]!.rows.length)) return;
	batches = next;
	emit();
}

export function isBatchRequest(requestId: string): boolean {
	return batches.some((b) => b.rows.some((r) => r.requestId === requestId));
}

/** Launch-kind rows waiting in a batch, for the heartbeat's held list. */
export function batchLaunchRequestIds(): string[] {
	return batches.flatMap((b) => b.rows.filter((r) => r.kind === "launch").map((r) => r.requestId));
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useAgentBatches(): Batch[] {
	return useSyncExternalStore(subscribe, () => batches, () => batches);
}

/** Test seam. */
export function resetAgentBatches(): void {
	batches = [];
	settled.clear();
	emit();
}

if (typeof window !== "undefined") {
	window.addEventListener("rpc:agentRequestResolved", (e: Event) => {
		const id = (e as CustomEvent<{ requestId?: string }>).detail?.requestId;
		if (id) removeBatchRows([id]);
	});
}
