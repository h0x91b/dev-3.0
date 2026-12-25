/**
 * When the pictures of a dev3 Agent chat go: all of them, 30 days after their task closed, and never while it is open.
 * decisions/2026/12/25/closed-chat-images-go-after-30-days.md
 */
import type { Task } from "./types";
import { SHARED_MEDIA_ROLLOUT_GRACE_DAYS } from "./types/shared-media";

const DAY_MS = 24 * 60 * 60 * 1000;

export const CHAT_IMAGE_RETENTION_DAYS = 30;

type ClosedTask = { status?: Task["status"] | string; movedAt?: string | null; updatedAt?: string | null };

/** When the task closed, in ms; null while it is open, or when nothing says when. */
export function taskClosedAt(task: ClosedTask): number | null {
	if (task.status !== "completed" && task.status !== "cancelled") return null;
	const at = Date.parse(task.movedAt ?? task.updatedAt ?? "");
	return Number.isFinite(at) ? at : null;
}

/** When the task's chat images go, in ms; null means never. `startedAt`: this machine's first run, which gives older tasks a week. */
export function chatImagesRemoveAt(task: ClosedTask, startedAt: number): number | null {
	const closedAt = taskClosedAt(task);
	if (closedAt === null) return null;
	const due = closedAt + CHAT_IMAGE_RETENTION_DAYS * DAY_MS;
	return closedAt >= startedAt ? due : Math.max(due, startedAt + SHARED_MEDIA_ROLLOUT_GRACE_DAYS * DAY_MS);
}

export const daysAfterClose = (closedAt: number, now: number): number => Math.max(0, Math.floor((now - closedAt) / DAY_MS));
