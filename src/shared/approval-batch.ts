/**
 * Marks agent approval requests that ONE CLI call made together (`dev3 task move
 * --task a,b,c --status cancelled`). Every request is still its own per-task
 * request with every per-task check; the renderer only shows those sharing an
 * `id` in one checklist dialog. See `decisions/2026/12/16/batch-agent-approvals.md`.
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

/** Spread into a dialog payload: nothing when the request is not part of a batch. */
export function approvalBatchField(params: Record<string, unknown>): { batch?: ApprovalBatch } {
	const batch = approvalBatchFromParams(params);
	return batch ? { batch } : {};
}
