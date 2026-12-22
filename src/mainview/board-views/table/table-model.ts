import type { BoardColumnSlot, Task } from "../../../shared/types";
import { getTaskTitle, isPinnedCoordinator, priorityRank } from "../../../shared/types";
import { parentTaskIdOf } from "../../../shared/types/task-origin";
import { taskLastActivityMs } from "../../utils/projectActivity";
import { taskShownAgentIds } from "../../../shared/task-running-agent";

/** Every column the Table can show, in canonical display order (spec D18). */
export const TABLE_COLUMNS = [
	"seq", "title", "project", "status", "priority", "labels", "agent", "pr", "activity",
	"parent", "created", "branch", "type",
] as const;
export type TableColumnId = (typeof TABLE_COLUMNS)[number];

export const DEFAULT_TABLE_COLUMNS: readonly TableColumnId[] = [
	"seq", "title", "status", "priority", "labels", "agent", "pr", "activity",
];

export type SortDirection = "asc" | "desc";
export type TableSort = readonly [TableColumnId, SortDirection];

/** What the Table persists through `ctx.board.setLayout("builtin:table", …)`. */
export interface TableLayout {
	columns: TableColumnId[];
	sort: TableSort;
}

export type TableBoardKind = "project" | "space";

const DEFAULT_SORT: TableSort = ["activity", "desc"];
/** Columns whose natural first click is "newest first". */
const DESC_FIRST: ReadonlySet<TableColumnId> = new Set(["activity", "created"]);

function isColumnId(value: unknown): value is TableColumnId {
	return typeof value === "string" && (TABLE_COLUMNS as readonly string[]).includes(value);
}

/** The project column only means something on a space board. */
export function columnAllowedOn(kind: TableBoardKind, column: TableColumnId): boolean {
	return column !== "project" || kind === "space";
}

function canonical(columns: Iterable<TableColumnId>): TableColumnId[] {
	const set = new Set(columns);
	return TABLE_COLUMNS.filter((c) => set.has(c));
}

export function defaultTableLayout(kind: TableBoardKind): TableLayout {
	const columns = kind === "space" ? canonical([...DEFAULT_TABLE_COLUMNS, "project"]) : [...DEFAULT_TABLE_COLUMNS];
	return { columns, sort: DEFAULT_SORT };
}

/** A stored layout made safe: unknown columns dropped, canonical order, the title kept, a broken sort reset. */
export function normalizeTableLayout(raw: unknown, kind: TableBoardKind): TableLayout {
	const fallback = defaultTableLayout(kind);
	if (typeof raw !== "object" || raw === null || !Array.isArray((raw as { columns?: unknown }).columns)) return fallback;
	const stored = raw as { columns: unknown[]; sort?: unknown };

	const columns = canonical([...stored.columns.filter(isColumnId).filter((c) => columnAllowedOn(kind, c)), "title"]);

	const sort = stored.sort;
	const validSort = Array.isArray(sort) && sort.length === 2 && isColumnId(sort[0]) && columnAllowedOn(kind, sort[0])
		&& (sort[1] === "asc" || sort[1] === "desc");
	return { columns, sort: validSort ? [sort[0], sort[1]] as TableSort : DEFAULT_SORT };
}

export function toggleTableSort(layout: TableLayout, column: TableColumnId): TableLayout {
	const [active, direction] = layout.sort;
	if (active === column) return { ...layout, sort: [column, direction === "asc" ? "desc" : "asc"] };
	return { ...layout, sort: [column, DESC_FIRST.has(column) ? "desc" : "asc"] };
}

/** Show or hide one column; shown columns keep the canonical order. The title is never hidden. */
export function toggleTableColumn(layout: TableLayout, column: TableColumnId, kind: TableBoardKind): TableLayout {
	if (column === "title" || !columnAllowedOn(kind, column)) return layout;
	const shown = layout.columns.includes(column);
	const columns = shown ? layout.columns.filter((c) => c !== column) : canonical([...layout.columns, column]);
	return { ...layout, columns };
}

/** A column's width in rem: one fixed number, or elastic between a floor and a cap. */
type TableColumnSize = number | { min: number; max: number };

const COLUMN_SIZE: Record<TableColumnId, TableColumnSize> = {
	seq: 4.5,
	title: { min: 14, max: 36 },
	project: 9,
	status: 8,
	priority: 4.75,
	labels: { min: 8, max: 16 },
	agent: 7,
	pr: 6.5,
	activity: 5.25,
	parent: 5,
	created: 7.25,
	branch: { min: 8, max: 16 },
	type: 7,
};

/** Times and dates read as quantities, so they hug the end edge and line up digit by digit. */
export const END_ALIGNED_COLUMNS: ReadonlySet<TableColumnId> = new Set(["activity", "created"]);

const COLUMN_GAP_REM = 0.75;
const ROW_PADDING_REM = 0.5;

export interface TableGrid {
	/** Shared by the header row and every body row, so their columns line up. */
	rowStyle: { gridTemplateColumns: string; columnGap: string; paddingInline: string };
	/** The narrowest the table gets before it scrolls sideways: every elastic column at its floor. */
	minWidth: string;
}

const rem = (value: number) => `${+value.toFixed(3)}rem`;

/**
 * The row grid: the shown columns, then one trailing track for the row's spare room.
 * Elastic columns grow to their caps first and the trailing track takes the rest, so a
 * wide screen never pulls the title away from the columns that describe it.
 */
export function tableGrid(columns: readonly TableColumnId[]): TableGrid {
	const sizes = columns.map((column) => COLUMN_SIZE[column]);
	const tracks = sizes.map((size) => (typeof size === "number" ? rem(size) : `minmax(${rem(size.min)}, ${rem(size.max)})`));
	const narrowest = sizes.reduce<number>((sum, size) => sum + (typeof size === "number" ? size : size.min), 0);
	return {
		rowStyle: {
			gridTemplateColumns: [...tracks, "minmax(0, 1fr)"].join(" "),
			columnGap: rem(COLUMN_GAP_REM),
			paddingInline: rem(ROW_PADDING_REM),
		},
		minWidth: rem(narrowest + columns.length * COLUMN_GAP_REM + ROW_PADDING_REM * 2),
	};
}

/** Index of the board lane a task sits in; -1 when the board does not show that lane. */
export function laneOfTask(task: Task, columns: readonly BoardColumnSlot[]): number {
	if (task.customColumnId) {
		const custom = columns.findIndex((lane) => lane.type === "custom" && lane.members.some((m) => m.columnId === task.customColumnId));
		if (custom >= 0) return custom;
	}
	return columns.findIndex((lane) => lane.type === "builtin" && lane.status === task.status);
}

export function taskPrNumber(task: Task): number | null {
	const history = task.pullRequests ?? [];
	return task.prNumber ?? history[history.length - 1]?.number ?? null;
}

export interface TableSortContext {
	columns: readonly BoardColumnSlot[];
	agentName(agentId: string | null): string;
	projectName(projectId: string): string;
	/** The names of a task's labels, for sorting the labels column alphabetically. */
	labelNames(task: Task): string[];
	taskSeqById(taskId: string): number | null;
}

type SortKey = string | number | null;

function sortKey(task: Task, column: TableColumnId, ctx: TableSortContext): SortKey {
	switch (column) {
		// Variants share a seq; they order by attempt number inside it.
		case "seq": return task.seq + (task.variantIndex ?? 0) / 1000;
		case "title": return getTaskTitle(task).toLocaleLowerCase();
		case "project": return ctx.projectName(task.projectId).toLocaleLowerCase() || null;
		case "status": {
			const lane = laneOfTask(task, ctx.columns);
			return lane >= 0 ? lane : Number.MAX_SAFE_INTEGER;
		}
		case "priority": return priorityRank(task.priority);
		case "labels": return ctx.labelNames(task).map((n) => n.toLocaleLowerCase()).sort().join("\u0000") || null;
		case "agent": return ctx.agentName(taskShownAgentIds(task, (id) => !!ctx.agentName(id)).agentId).toLocaleLowerCase() || null;
		case "pr": return taskPrNumber(task);
		case "activity": return taskLastActivityMs(task) || null;
		case "parent": {
			const parentId = parentTaskIdOf(task);
			return parentId ? ctx.taskSeqById(parentId) : null;
		}
		case "created": return Date.parse(task.createdAt) || null;
		case "branch": return task.branchName || null;
		case "type": return task.taskType ?? null;
	}
}

function compareKeys(a: SortKey, b: SortKey): number {
	if (typeof a === "number" && typeof b === "number") return a - b;
	return String(a).localeCompare(String(b));
}

/** A sorted copy. Live coordinators come first; empty values go last in both directions; ties fall back to newest seq first. */
export function sortTableTasks(tasks: readonly Task[], [column, direction]: TableSort, ctx: TableSortContext): Task[] {
	const sign = direction === "asc" ? 1 : -1;
	const keyed = tasks.map((task) => ({ task, key: sortKey(task, column, ctx) }));
	keyed.sort((x, y) => {
		const byPin = Number(isPinnedCoordinator(y.task)) - Number(isPinnedCoordinator(x.task));
		if (byPin) return byPin;
		const xEmpty = x.key === null;
		const yEmpty = y.key === null;
		if (xEmpty !== yEmpty) return xEmpty ? 1 : -1;
		const byKey = xEmpty ? 0 : sign * compareKeys(x.key, y.key);
		return byKey || y.task.seq - x.task.seq || (x.task.variantIndex ?? 0) - (y.task.variantIndex ?? 0);
	});
	return keyed.map((entry) => entry.task);
}
