import { useCallback, useMemo } from "react";
import { KANBAN_VIEW_ID } from "../../../shared/board-view-state";
import type { BoardService } from "../board-service";

export const DEFAULT_COLUMN_WIDTH = 304; // 19rem
export const MIN_COLUMN_WIDTH = 220;
export const MAX_COLUMN_WIDTH = 560;
export const COLUMN_WIDTH_STEP = 16;

export const COLUMN_WIDTH_PRESETS = [
	{ id: "compact", width: 256 },
	{ id: "default", width: DEFAULT_COLUMN_WIDTH },
	{ id: "wide", width: 384 },
] as const;

export interface KanbanLayout {
	/** Base width in px for expanded columns without a per-column override. */
	defaultWidth?: number;
	/** Per-column width overrides in px, keyed by laneKey (status or custom column id). */
	columnWidths?: Record<string, number>;
}

export function clampColumnWidth(width: number): number {
	return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));
}

function isFinitePositive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Tolerates corrupt or partial persisted layout data without failing the board. */
export function readKanbanLayout(raw: unknown): KanbanLayout {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const record = raw as Record<string, unknown>;
	const result: KanbanLayout = {};
	if (isFinitePositive(record.defaultWidth)) {
		const clamped = clampColumnWidth(record.defaultWidth);
		if (clamped !== DEFAULT_COLUMN_WIDTH) result.defaultWidth = clamped;
	}
	if (record.columnWidths && typeof record.columnWidths === "object" && !Array.isArray(record.columnWidths)) {
		const widths: Record<string, number> = {};
		const base = result.defaultWidth ?? DEFAULT_COLUMN_WIDTH;
		const entries = Object.entries(record.columnWidths as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
		for (const [key, value] of entries) {
			if (!key || !isFinitePositive(value)) continue;
			const clamped = clampColumnWidth(value);
			if (clamped !== base) widths[key] = clamped;
		}
		if (Object.keys(widths).length > 0) result.columnWidths = widths;
	}
	return result;
}

export function baseColumnWidth(layout: KanbanLayout): number {
	return layout.defaultWidth ?? DEFAULT_COLUMN_WIDTH;
}

export function effectiveColumnWidth(layout: KanbanLayout, columnId: string): number {
	return layout.columnWidths?.[columnId] ?? baseColumnWidth(layout);
}

export function hasCustomWidths(layout: KanbanLayout): boolean {
	return layout.defaultWidth !== undefined || (layout.columnWidths !== undefined && Object.keys(layout.columnWidths).length > 0);
}

function layoutsEqual(a: KanbanLayout, b: KanbanLayout): boolean {
	if (a.defaultWidth !== b.defaultWidth) return false;
	const keysA = a.columnWidths ? Object.keys(a.columnWidths) : [];
	const keysB = b.columnWidths ? Object.keys(b.columnWidths) : [];
	if (keysA.length !== keysB.length) return false;
	return keysA.every((key) => a.columnWidths?.[key] === b.columnWidths?.[key]);
}

/** Sets a per-column override, or clears it when `width` is null or matches the base width. */
export function withColumnWidth(layout: KanbanLayout, columnId: string, width: number | null): KanbanLayout {
	const base = baseColumnWidth(layout);
	const nextWidths: Record<string, number> = { ...(layout.columnWidths ?? {}) };
	if (width === null) {
		delete nextWidths[columnId];
	} else {
		const clamped = clampColumnWidth(width);
		if (clamped === base) delete nextWidths[columnId];
		else nextWidths[columnId] = clamped;
	}
	const next: KanbanLayout = {};
	if (layout.defaultWidth !== undefined) next.defaultWidth = layout.defaultWidth;
	if (Object.keys(nextWidths).length > 0) next.columnWidths = nextWidths;
	return next;
}

/** Updates the base width for all columns and drops any per-column override equal to it. */
export function withDefaultColumnWidth(layout: KanbanLayout, width: number): KanbanLayout {
	const clamped = clampColumnWidth(width);
	const nextWidths: Record<string, number> = {};
	for (const [key, value] of Object.entries(layout.columnWidths ?? {})) {
		if (value !== clamped) nextWidths[key] = value;
	}
	const next: KanbanLayout = {};
	if (clamped !== DEFAULT_COLUMN_WIDTH) next.defaultWidth = clamped;
	if (Object.keys(nextWidths).length > 0) next.columnWidths = nextWidths;
	return next;
}

export function withoutCustomColumnWidths(): KanbanLayout {
	return {};
}

export type KanbanLayoutUpdater = KanbanLayout | ((current: KanbanLayout) => KanbanLayout);

export function useKanbanLayout(board: BoardService): [KanbanLayout, (update: KanbanLayoutUpdater) => void] {
	const raw = board.layout(KANBAN_VIEW_ID);
	const layout = useMemo(() => readKanbanLayout(raw), [raw]);
	const setLayout = useCallback(
		(update: KanbanLayoutUpdater) => {
			// Read live layout at commit time so drags never overwrite concurrent updates.
			const current = readKanbanLayout(board.layout(KANBAN_VIEW_ID));
			const next = readKanbanLayout(typeof update === "function" ? update(current) : update);
			if (layoutsEqual(current, next)) return;
			// Persist undefined when empty so resetting to default matches an untouched Saved View.
			board.setLayout(KANBAN_VIEW_ID, hasCustomWidths(next) ? next : undefined);
		},
		[board],
	);
	return [layout, setLayout];
}
