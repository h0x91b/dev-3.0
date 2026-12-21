/**
 * The main agent keeps the left half of its window, every other pane shares the right half
 * as even rows. Pure: layout string, checksum, the managed-or-manual check, native tree helpers.
 */

import { PANE_SPLIT_MIN_COLS, PANE_SPLIT_MIN_ROWS } from "./pane-split-plan";
import { listPaneIds, type SplitNode, type SplitTree } from "./split-tree";

/** Stored in place of a layout once the user rearranged the window: it stays theirs until only the main pane is left. */
export const MAIN_HALF_MANUAL = "manual";

/** Stored when a pane joined a zoomed window: it is re-cut at the next event, whatever its geometry. */
export const MAIN_HALF_PENDING = "pending";

/** How the panes besides main are arranged in the right half, in the order the Layout button walks them. */
export const MAIN_HALF_ARRANGEMENTS = ["rows", "columns", "grid"] as const;
export type MainHalfArrangement = (typeof MAIN_HALF_ARRANGEMENTS)[number];

export function isMainHalfArrangement(value: unknown): value is MainHalfArrangement {
	return MAIN_HALF_ARRANGEMENTS.some((arrangement) => arrangement === value);
}

/** A stored value, or nothing / anything unknown, as an arrangement: `rows` is the default. */
export function parseMainHalfArrangement(value: unknown): MainHalfArrangement {
	return isMainHalfArrangement(value) ? value : "rows";
}

export interface NativeMainHalfApplied {
	tree: SplitTree;
	grid: { cols: number; rows: number };
	reported: { cols: number; rows: number } | null;
	arrangement?: MainHalfArrangement;
}

/** A pane joined a window dev3 could not re-cut yet; the arrangement it was cut in is kept for the re-cut. */
export interface NativeMainHalfPending {
	pending: true;
	arrangement?: MainHalfArrangement;
}

/** What dev3 remembers of a native window: the tree it cut, for what window size, or a marker. */
export type NativeMainHalfBaseline = NativeMainHalfApplied | NativeMainHalfPending | typeof MAIN_HALF_MANUAL;

export function isNativeMainHalfApplied(baseline: NativeMainHalfBaseline | undefined): baseline is NativeMainHalfApplied {
	return typeof baseline === "object" && "tree" in baseline;
}

export interface CellRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface ParsedLayout {
	width: number;
	height: number;
	panes: Map<string, CellRect>;
}

/** Cells split evenly; the remainder goes to the first ones. */
export function evenShares(total: number, count: number): number[] {
	const base = Math.floor(total / count);
	const extra = total - base * count;
	return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

/** tmux's `layout_checksum`: a 16-bit rotate-and-add over the layout body. */
export function layoutChecksum(body: string): string {
	let checksum = 0;
	for (let i = 0; i < body.length; i++) {
		checksum = (checksum >> 1) + ((checksum & 1) << 15);
		checksum = (checksum + body.charCodeAt(i)) & 0xffff;
	}
	return checksum.toString(16).padStart(4, "0");
}

/** `checksum,WxH,X,Y<tree>` → the window size and the cell of every leaf, keyed by pane id (`%N`). */
export function parseLayoutCells(layout: string): ParsedLayout | null {
	const root = /^[0-9a-f]{4},(\d+)x(\d+),/.exec(layout);
	if (!root) return null;
	const panes = new Map<string, CellRect>();
	for (const match of layout.matchAll(/(\d+)x(\d+),(\d+),(\d+),(\d+)/g)) {
		panes.set(`%${match[5]}`, { left: Number(match[3]), top: Number(match[4]), width: Number(match[1]), height: Number(match[2]) });
	}
	return { width: Number(root[1]), height: Number(root[2]), panes };
}

export interface MainHalfGridInput {
	cols: number;
	rows: number;
	/** Panes besides main. */
	others: number;
	/** The cells one divider takes: 1 in tmux, 0 in the native SplitTree. */
	separator: number;
	arrangement?: MainHalfArrangement;
}

export interface MainHalfGrid {
	mainCols: number;
	/** Left to right; `rows` are the row heights of the column, top to bottom. */
	columns: { width: number; rows: number[] }[];
}

/**
 * Columns of the right half: `rows` the fewest that keep every row tall enough, `columns` the widest
 * cut, `grid` `ceil(sqrt(others))` capped by it. `null` when a pane would get less than one cell.
 */
export function planMainHalfGrid(input: MainHalfGridInput): MainHalfGrid | null {
	const { cols, rows, others, separator, arrangement = "rows" } = input;
	const rightCols = Math.floor((cols - separator) / 2);
	const maxColumns = Math.max(1, Math.floor((rightCols + separator) / (PANE_SPLIT_MIN_COLS + separator)));
	const rowsFit = (columnCount: number) => {
		const tallest = Math.ceil(others / columnCount);
		return Math.floor((rows - (tallest - 1) * separator) / tallest) >= PANE_SPLIT_MIN_ROWS;
	};
	const widest = Math.max(1, Math.min(maxColumns, others));
	let count = 1;
	if (arrangement === "columns") count = widest;
	else if (arrangement === "grid") count = Math.min(widest, Math.ceil(Math.sqrt(others)));
	else while (count < widest && !rowsFit(count)) count++;
	const widths = evenShares(rightCols - (count - 1) * separator, count);
	const sizes = evenShares(others, count);
	const mainCols = cols - separator - rightCols;
	const columns = sizes.map((size, i) => ({ width: widths[i], rows: evenShares(rows - (size - 1) * separator, size) }));
	const smallest = Math.min(mainCols, ...columns.map((column) => Math.min(column.width, ...column.rows)));
	return smallest >= 1 ? { mainCols, columns } : null;
}

export interface MainHalfCycleInput extends Omit<MainHalfGridInput, "arrangement"> {
	/** `managed`: dev3's shape; `pending`: a pane joined that dev3 could not cut yet; `outside`: the user rearranged it. */
	window: "managed" | "pending" | "outside";
	remembered: MainHalfArrangement;
	/** A zoomed window shows its unzoomed layout, so a click on it still has the zoom to undo. */
	zoomed: boolean;
	/** Whether the screen shows exactly the cut this arrangement would make now. */
	onScreen: (arrangement: MainHalfArrangement) => boolean;
}

/**
 * What a click on the Layout button applies: `rows` outside dev3's shape; the remembered arrangement
 * while the screen does not show it; else the next one that fits and changes the screen. `unchanged`
 * when nothing would (the remembered one again while zoomed), `tooSmall` when the window cannot hold
 * the cut (the caller falls back).
 */
export function chooseCycleArrangement(input: MainHalfCycleInput): MainHalfArrangement | "unchanged" | "tooSmall" {
	const { window, remembered, zoomed, onScreen, ...grid } = input;
	const nothing = zoomed ? remembered : "unchanged";
	if (grid.others === 0) return nothing;
	const fits = (arrangement: MainHalfArrangement) => !!planMainHalfGrid({ ...grid, arrangement });
	if (window === "outside") return fits("rows") ? "rows" : "tooSmall";
	if (!fits(remembered)) return "tooSmall";
	if (window === "pending" || !onScreen(remembered)) return remembered;
	const start = MAIN_HALF_ARRANGEMENTS.indexOf(remembered);
	for (let step = 1; step < MAIN_HALF_ARRANGEMENTS.length; step++) {
		const candidate = MAIN_HALF_ARRANGEMENTS[(start + step) % MAIN_HALF_ARRANGEMENTS.length];
		if (fits(candidate) && !onScreen(candidate)) return candidate;
	}
	return nothing;
}

export interface MainHalfLayoutInput {
	width: number;
	height: number;
	/** Main first, then the others in the order they fill the columns. Pane ids as `%N`. */
	paneIds: readonly string[];
	arrangement?: MainHalfArrangement;
}

/** A full tmux layout string, `checksum,WxH,X,Y…`. */
export type TmuxCustomLayout = `${string},${number}x${number},${number},${number}${string}`;

export interface MainHalfLayout {
	/** The string `select-layout` takes, checksum included. */
	layout: TmuxCustomLayout;
	rects: Map<string, CellRect>;
}

const SEPARATOR = 1;

function describeCell(width: number, height: number, left: number, top: number): string {
	return `${width}x${height},${left},${top}`;
}

/** The tmux layout for main on the left half and the rest arranged on the right; `null` when they do not fit. */
export function planMainHalfLayout(input: MainHalfLayoutInput): MainHalfLayout | null {
	const { width, height, paneIds, arrangement } = input;
	const [mainId, ...others] = paneIds;
	const rects = new Map<string, CellRect>();
	const leaf = (id: string, rect: CellRect) => {
		rects.set(id, rect);
		return `${describeCell(rect.width, rect.height, rect.left, rect.top)},${id.slice(1)}`;
	};
	if (others.length === 0) return { layout: finish(leaf(mainId, { left: 0, top: 0, width, height })), rects };

	const grid = planMainHalfGrid({ cols: width, rows: height, others: others.length, separator: SEPARATOR, arrangement });
	if (!grid) return null;
	const main = leaf(mainId, { left: 0, top: 0, width: grid.mainCols, height });
	let left = grid.mainCols + SEPARATOR;
	let next = 0;
	const columns = grid.columns.map((column) => {
		const cells = [];
		let top = 0;
		for (const rowHeight of column.rows) {
			cells.push(leaf(others[next++], { left, top, width: column.width, height: rowHeight }));
			top += rowHeight + SEPARATOR;
		}
		const text = cells.length === 1 ? cells[0] : `${describeCell(column.width, height, left, 0)}[${cells.join(",")}]`;
		left += column.width + SEPARATOR;
		return text;
	});
	const rightWidth = width - grid.mainCols - SEPARATOR;
	const right = columns.length === 1 ? columns[0] : `${describeCell(rightWidth, height, grid.mainCols + SEPARATOR, 0)}{${columns.join(",")}}`;
	return { layout: finish(`${describeCell(width, height, 0, 0)}{${main},${right}}`), rects };
}

function finish(body: string): TmuxCustomLayout {
	return `${layoutChecksum(body)},${body}` as TmuxCustomLayout;
}

type LayoutNode = { id: string } | { orientation: "row" | "column"; children: LayoutNode[] };

/** The nesting, orientation and pane order of a tmux layout string; sizes are dropped. */
function parseLayoutTree(layout: string): LayoutNode | null {
	let position = layout.indexOf(",") + 1;
	const node = (): LayoutNode | null => {
		const head = /^\d+x\d+,\d+,\d+/.exec(layout.slice(position));
		if (!head) return null;
		position += head[0].length;
		const open = layout[position];
		if (open === ",") {
			const id = /^,(\d+)/.exec(layout.slice(position));
			if (!id) return null;
			position += id[0].length;
			return { id: `%${id[1]}` };
		}
		if (open !== "{" && open !== "[") return null;
		position++;
		const children: LayoutNode[] = [];
		for (;;) {
			const child = node();
			if (!child) return null;
			children.push(child);
			const next = layout[position++];
			if (next === ",") continue;
			if (next === (open === "{" ? "}" : "]")) return { orientation: open === "{" ? "row" : "column", children };
			return null;
		}
	};
	return node();
}

/** Keeps `keep`, collapses what is left alone and merges same-direction nesting, the way tmux does when panes close. */
function simplify(node: LayoutNode, keep: ReadonlySet<string>): LayoutNode | null {
	if ("id" in node) return keep.has(node.id) ? node : null;
	const children = node.children.flatMap((child) => {
		const kept = simplify(child, keep);
		if (!kept) return [];
		return "orientation" in kept && kept.orientation === node.orientation ? kept.children : [kept];
	});
	return children.length > 1 ? { orientation: node.orientation, children } : (children[0] ?? null);
}

function sameLayoutNode(a: LayoutNode, b: LayoutNode): boolean {
	if ("id" in a || "id" in b) return "id" in a && "id" in b && a.id === b.id;
	return a.orientation === b.orientation && a.children.length === b.children.length && a.children.every((child, i) => sameLayoutNode(child, b.children[i]));
}

/** Whether `current` is `stored` with the closed panes collapsed away, ignoring every size. */
function sameTopology(stored: string, current: string, ids: ReadonlySet<string>): boolean {
	const was = parseLayoutTree(stored);
	const now = parseLayoutTree(current);
	const wasSimple = was && simplify(was, ids);
	const nowSimple = now && simplify(now, ids);
	return !!wasSimple && !!nowSimple && sameLayoutNode(wasSimple, nowSimple);
}

/**
 * Whether the window still has the shape dev3 gave it, so a pane change may re-cut it. Without a
 * stored layout, or after the user dragged, picked a preset or split by hand, it is theirs. A resized
 * window is compared by topology: tmux hands the whole delta to one column, so cells say nothing.
 */
export function mainHalfLayoutManaged(input: { stored: string; current: string }): boolean {
	const current = parseLayoutCells(input.current);
	if (!current) return false;
	if (current.panes.size <= 1 || input.stored === MAIN_HALF_PENDING) return true;
	const stored = input.stored === MAIN_HALF_MANUAL ? null : parseLayoutCells(input.stored);
	if (!stored) return false;

	for (const id of current.panes.keys()) if (!stored.panes.has(id)) return false;
	const gone = [...stored.panes].filter(([id]) => !current.panes.has(id)).map(([, rect]) => rect);
	const widthSame = stored.width === current.width;
	const heightSame = stored.height === current.height;
	if (!widthSame || !heightSame) {
		if (!sameTopology(input.stored, input.current, new Set(current.panes.keys()))) return false;
		// An axis that did not resize must still match cell for cell.
		const axes = [...(widthSame ? (["x"] as const) : []), ...(heightSame ? (["y"] as const) : [])];
		return axes.every((axis) => [...current.panes].every(([id, now]) => axisUnchanged(stored.panes.get(id)!, now, gone, axis)));
	}

	for (const [id, now] of current.panes) {
		const was = stored.panes.get(id)!;
		if (now.left === was.left && now.top === was.top && now.width === was.width && now.height === was.height) continue;
		if (gone.length === 0 || !grewIntoGone(was, now, gone, "x") || !grewIntoGone(was, now, gone, "y")) return false;
	}
	return true;
}

/** A survivor may only have grown, within the span of the panes that left, along one axis. */
function grewIntoGone(was: CellRect, now: CellRect, gone: readonly CellRect[], axis: "x" | "y"): boolean {
	const start = axis === "x" ? "left" : "top";
	const size = axis === "x" ? "width" : "height";
	const area = [was, ...gone];
	const low = Math.min(...area.map((rect) => rect[start]));
	const high = Math.max(...area.map((rect) => rect[start] + rect[size]));
	const grew = now[start] <= was[start] && now[start] + now[size] >= was[start] + was[size];
	return grew && now[start] >= low && now[start] + now[size] <= high;
}

function axisUnchanged(was: CellRect, now: CellRect, gone: readonly CellRect[], axis: "x" | "y"): boolean {
	const start = axis === "x" ? "left" : "top";
	const size = axis === "x" ? "width" : "height";
	if (now[start] === was[start] && now[size] === was[size]) return true;
	return gone.length > 0 && grewIntoGone(was, now, gone, axis);
}

function prune(node: SplitNode, keep: ReadonlySet<string>): SplitNode | null {
	if (node.type === "pane") return keep.has(node.id) ? node : null;
	const first = prune(node.first, keep);
	const second = prune(node.second, keep);
	if (first && second) return { ...node, first, second };
	return first ?? second;
}

function sameNodeShape(a: SplitNode, b: SplitNode): boolean {
	if (a.type === "pane" || b.type === "pane") return a.type === "pane" && b.type === "pane" && a.id === b.id;
	return a.orientation === b.orientation && Math.abs(a.ratio - b.ratio) <= 1e-9 && sameNodeShape(a.first, b.first) && sameNodeShape(a.second, b.second);
}

/** The same panes in the same splits at the same ratios (split ids, focus and zoom do not count). */
export function sameSplitShape(a: SplitTree, b: SplitTree): boolean {
	return sameNodeShape(a.root, b.root);
}

/**
 * The native twin of {@link mainHalfLayoutManaged}: the current tree is the stored one
 * with the closed panes collapsed away (closing a pane removes its parent split).
 */
export function nativeMainHalfManaged(input: { stored: SplitTree | typeof MAIN_HALF_MANUAL | typeof MAIN_HALF_PENDING | undefined; current: SplitTree }): boolean {
	const ids = listPaneIds(input.current);
	if (ids.length <= 1 || input.stored === MAIN_HALF_PENDING) return true;
	if (!input.stored || input.stored === MAIN_HALF_MANUAL) return false;
	const storedIds = new Set(listPaneIds(input.stored));
	if (ids.some((id) => !storedIds.has(id))) return false;
	const was = prune(input.stored.root, new Set(ids));
	return was !== null && sameNodeShape(was, input.current.root);
}
