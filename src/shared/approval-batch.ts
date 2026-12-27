/**
 * Marks agent approval requests that ONE CLI call made together (`dev3 task move
 * --task a,b,c --status cancelled`, `dev3 task hibernate --task a,b`). Never a
 * start or a wake: those ask one at a time ({@link ApprovalQueuePosition}).
 * Every request is still its own per-task request with every per-task check; the
 * renderer only shows those sharing an `id` in one checklist dialog. See `decisions/2026/12/16/batch-agent-approvals.md`.
 */
export interface ApprovalBatch {
	id: string;
	/** How many requests the CLI call made; some may fail before reaching a dialog. */
	size: number;
	/** This request's position in the call, so the dialog lists rows in the order asked. */
	index: number;
}

/** A remote tab or a stray CLI is untrusted input: bounded on every axis. */
export const MAX_APPROVAL_BATCH_SIZE = 200;
const BATCH_ID = /^[A-Za-z0-9-]{8,64}$/;

/** The validated batch marker of a CLI request, or null when there is none or it is malformed. */
export function approvalBatchFromParams(params: Record<string, unknown>): ApprovalBatch | null {
	const raw = params.batch;
	if (!raw || typeof raw !== "object") return null;
	const { id, size, index } = raw as Record<string, unknown>;
	if (typeof id !== "string" || !BATCH_ID.test(id)) return null;
	if (!Number.isInteger(size) || (size as number) < 2 || (size as number) > MAX_APPROVAL_BATCH_SIZE) return null;
	if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= (size as number)) return null;
	return { id, size: size as number, index: index as number };
}

/**
 * The id every move of one bulk CLI call shares, so the call chimes once
 * (`dev3 task move --task a,b,c --status completed`). Every bulk move row sends
 * it, asking or not; an approval batch's id stands in for a CLI that predates it.
 */
export function soundBatchIdFromParams(params: Record<string, unknown>): string | null {
	const raw = params.soundBatchId;
	if (typeof raw === "string" && BATCH_ID.test(raw)) return raw;
	return approvalBatchFromParams(params)?.id ?? null;
}

/** Spread into a move request: nothing when the request is not part of a bulk call. */
export function soundBatchField(params: Record<string, unknown>): { soundBatchId?: string } {
	const soundBatchId = soundBatchIdFromParams(params);
	return soundBatchId ? { soundBatchId } : {};
}

/**
 * A request's place in a bulk call that asks one task at a time
 * (`dev3 task move --task a,b,c --status in-progress`, `dev3 task wake --task a,b`).
 * Anything that launches an agent asks this way: its own ordinary dialog, with
 * its own agent, harness and account pick, the next one only after this one is
 * answered. The dialog shows "Task 2 of 5"; nothing groups the requests.
 */
export interface ApprovalQueuePosition {
	/** Zero-based. */
	index: number;
	size: number;
	/** The tasks asked about after this one, as the call named them. */
	rest?: string[];
}

/** The validated queue position of a CLI request, or null when there is none or it is malformed. */
export function approvalQueuePositionFromParams(params: Record<string, unknown>): ApprovalQueuePosition | null {
	const raw = params.queuePosition;
	if (!raw || typeof raw !== "object") return null;
	const { size, index } = raw as Record<string, unknown>;
	if (!Number.isInteger(size) || (size as number) < 2 || (size as number) > MAX_APPROVAL_BATCH_SIZE) return null;
	if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= (size as number)) return null;
	const { rest } = raw as Record<string, unknown>;
	const named = Array.isArray(rest) && rest.length < (size as number) && rest.every((ref) => typeof ref === "string" && ref.trim()) ? rest as string[] : [];
	return { size: size as number, index: index as number, ...(named.length ? { rest: named } : {}) };
}

/** Spread into a launch request: nothing when the request is not part of a one-at-a-time bulk call. */
export function approvalQueuePositionField(params: Record<string, unknown>): { queuePosition?: ApprovalQueuePosition } {
	const queuePosition = approvalQueuePositionFromParams(params);
	return queuePosition ? { queuePosition } : {};
}

/** Spread into a dialog payload: nothing when the request is not part of a batch. */
export function approvalBatchField(params: Record<string, unknown>): { batch?: ApprovalBatch } {
	const batch = approvalBatchFromParams(params);
	return batch ? { batch } : {};
}
