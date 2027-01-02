import { ACTIVE_STATUSES, type MemoryPressure, type Task } from "./types";

export const DEFAULT_AUTO_HIBERNATE_MINUTES = 1440;
export const MAX_AUTO_HIBERNATE_MINUTES = 43_200;

export const DEFAULT_AUTO_HIBERNATE_CONFIRM_MINUTES = 30;

/** Only `idle` is proven quiet; every other state is offered unticked, with its reason. */
export type PressureTaskState = "idle" | "recent" | "unverified" | "background" | "working";

export interface HibernateSuggestionTask {
	taskId: string;
	projectId: string;
	seq?: number;
	title: string;
	projectName: string;
	lastActivityAt: number;
	timeoutMinutes: number;
	/** Set on a memory-pressure suggestion. `program` names the job behind `background`. */
	memory?: { bytes: number; state: PressureTaskState; program?: string };
}

export interface MemoryConsumer { name: string; bytes: number }

export interface PressureContext {
	level: MemoryPressure;
	/** A program outside dev3 that holds more than all dev3 tasks together. */
	mainConsumer: MemoryConsumer | null;
	/** Live tasks left out because of Keep alive or a custom column. */
	excluded: { count: number; bytes: number } | null;
}

export interface AutoHibernateSuggestion {
	id: string;
	tasks: HibernateSuggestionTask[];
	/** Always null on a memory-pressure suggestion: only the user confirms that one. */
	autoConfirmAt: number | null;
	held: boolean;
	/** Set when memory pressure, not the inactivity timer, opened it. */
	pressure?: PressureContext;
}

export type HibernateSuggestionAction = "hibernate" | "snooze" | "dismiss" | "hold";

/** What a confirmed memory-pressure suggestion achieved: at once, then after the memory settles. */
export type MemoryPressureRelief =
	| { phase: "hibernated"; count: number; skipped: number }
	| { phase: "settled"; count: number; freedBytes: number; level: MemoryPressure; mainConsumer: MemoryConsumer | null };

/** Missing values use the default; zero explicitly disables suggestions. */
export function normalizeAutoHibernateMinutes(value: unknown): number {
	if (value === undefined) return DEFAULT_AUTO_HIBERNATE_MINUTES;
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_AUTO_HIBERNATE_MINUTES
		? value : 0;
}

export function normalizeAutoHibernateConfirmMinutes(value: unknown): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_AUTO_HIBERNATE_MINUTES
		? value : DEFAULT_AUTO_HIBERNATE_CONFIRM_MINUTES;
}

function hasLiveSession(task: Task): boolean {
	return !!task.worktreePath && !task.hibernated && !task.draft && !task.preparing && ACTIVE_STATUSES.includes(task.status)
		&& (!task.runtimeState || task.runtimeState.runtime === "running");
}

/** Keep alive and a custom column are the user's own word that a task stays up. */
const isKeptUp = (task: Task) => !!task.keepAlive?.enabled || task.customColumnId != null;

export function canAutoHibernate(task: Task): boolean {
	return hasLiveSession(task) && !isKeptUp(task)
		&& (task.status === "user-questions" || task.status === "review-by-user" || task.status === "review-by-colleague");
}

/** Under memory pressure a working task is offered too, never ticked for the user. */
export function canPressureHibernate(task: Task): boolean {
	return hasLiveSession(task) && !isKeptUp(task);
}

export function isExcludedFromPressure(task: Task): boolean {
	return hasLiveSession(task) && isKeptUp(task);
}

/** Metadata refreshes also write updatedAt; only lifecycle changes restart idleness. */
export function taskInactivityStateAt(task: Task): number {
	return Date.parse(task.movedAt ?? task.createdAt) || 0;
}

export function autoHibernateStillIdle(task: Task, lastActivityAt: number, timeoutMinutes: number, configured: unknown, activityAt: number, now: number): boolean {
	return normalizeAutoHibernateMinutes(configured) === timeoutMinutes && timeoutMinutes > 0
		&& canAutoHibernate(task) && activityAt <= lastActivityAt
		&& taskInactivityStateAt(task) <= lastActivityAt && now - lastActivityAt >= timeoutMinutes * 60_000;
}
