/**
 * The main agent keeps the left half of its window; every other pane shares the
 * right half as equal rows, cut into columns only when the rows would get too
 * short. Pure: the tmux layout string, its checksum, the "did the user rearrange
 * this?" check and the native split-tree helpers. IO lives in `src/bun/main-half-layout.ts`.
 */

import { PANE_SPLIT_MIN_COLS, PANE_SPLIT_MIN_ROWS } from "./pane-split-plan";
import { listPaneIds, type SplitNode, type SplitTree } from "./split-tree";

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
	let csum = 0;
	for (let i = 0; i < body.length; i++) {
		csum = (csum >> 1) + ((csum & 1) << 15);
		csum = (csum + body.charCodeAt(i)) & 0xffff;
	}
	return csum.toString(16).padStart(4, "0");
}

/** `checksum,WxH,X,Y<tree>` → the window size and the cell of every leaf, keyed by pane id (`%N`). */
export function parseLayoutCells(layout: string): ParsedLayout | null {
	const root = /^[0-9a-f]{4},(\d+)x(\d+),/.exec(layout);
	if (!root) return null;
	const panes = new Map<string, CellRect>();
	for (const m of layout.matchAll(/(\d+)x(\d+),(\d+),(\d+),(\d+)/g)) {
		panes.set(`%${m[5]}`, { left: Number(m[3]), top: Number(m[4]), width: Number(m[1]), height: Number(m[2]) });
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
}

export interface MainHalfGrid {
	mainCols: number;
	/** Left to right; `rows` are the row heights of the column, top to bottom. */
	columns: { width: number; rows: number[] }[];
}

/**
 * Columns for the right half: the fewest that give every row the minimum height;
 * when even the widest cut cannot, the widest cut (at least one column) with short rows.
 */
export function planMainHalfGrid(input: MainHalfGridInput): MainHalfGrid {
	const { cols, rows, others, separator } = input;
	const rightCols = Math.floor((cols - separator) / 2);
	const maxColumns = Math.max(1, Math.floor((rightCols + separator) / (PANE_SPLIT_MIN_COLS + separator)));
	const rowsFit = (columnCount: number) => {
		const tallest = Math.ceil(others / columnCount);
		return Math.floor((rows - (tallest - 1) * separator) / tallest) >= PANE_SPLIT_MIN_ROWS;
	};
	const widest = Math.max(1, Math.min(maxColumns, others));
	let count = 1;
	while (count < widest && !rowsFit(count)) count++;
	const widths = evenShares(rightCols - (count - 1) * separator, count);
	const sizes = evenShares(others, count);
	return {
		mainCols: cols - separator - rightCols,
		columns: sizes.map((size, i) => ({ width: widths[i], rows: evenShares(rows - (size - 1) * separator, size) })),
	};
}

export interface MainHalfLayoutInput {
	width: number;
	height: number;
	/** Main first, then the others in the order they fill the columns. Pane ids as `%N`. */
	paneIds: readonly string[];
}

export interface MainHalfLayout {
	/** The string `select-layout` takes, checksum included. */
	layout: string;
	rects: Map<string, CellRect>;
}

const SEPARATOR = 1;

function cell(width: number, height: number, left: number, top: number): string {
	return `${width}x${height},${left},${top}`;
}

/** The tmux layout for main on the left half and the rest as even rows in as few columns as fit. */
export function planMainHalfLayout(input: MainHalfLayoutInput): MainHalfLayout {
	const { width, height, paneIds } = input;
	const [mainId, ...others] = paneIds;
	const rects = new Map<string, CellRect>();
	const leaf = (id: string, rect: CellRect) => {
		rects.set(id, rect);
		return `${cell(rect.width, rect.height, rect.left, rect.top)},${id.slice(1)}`;
	};
	if (others.length === 0) return { layout: finish(leaf(mainId, { left: 0, top: 0, width, height })), rects };

	const grid = planMainHalfGrid({ cols: width, rows: height, others: others.length, separator: SEPARATOR });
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
		const text = cells.length === 1 ? cells[0] : `${cell(column.width, height, left, 0)}[${cells.join(",")}]`;
		left += column.width + SEPARATOR;
		return text;
	});
	const rightWidth = width - grid.mainCols - SEPARATOR;
	const right = columns.length === 1 ? columns[0] : `${cell(rightWidth, height, grid.mainCols + SEPARATOR, 0)}{${columns.join(",")}}`;
	return { layout: finish(`${cell(width, height, 0, 0)}{${main},${right}}`), rects };
}

function finish(body: string): string {
	return `${layoutChecksum(body)},${body}`;
}

/** Cells of a window that may differ by this much after a proportional resize. */
const RESIZE_TOLERANCE = 2;

function scaled(rect: CellRect, sx: number, sy: number): CellRect {
	return { left: Math.round(rect.left * sx), top: Math.round(rect.top * sy), width: Math.round(rect.width * sx), height: Math.round(rect.height * sy) };
}

/**
 * Whether the window still has the shape dev3 gave it, so a pane change may re-cut it.
 * A pane the user dragged, a preset they picked or a pane they split by hand makes it theirs.
 */
export function mainHalfLayoutManaged(input: { stored: string; current: string }): boolean {
	const current = parseLayoutCells(input.current);
	if (!current) return false;
	if (current.panes.size <= 1 || !input.stored) return true;
	const stored = parseLayoutCells(input.stored);
	if (!stored) return true;

	for (const id of current.panes.keys()) if (!stored.panes.has(id)) return false;

	const resized = stored.width !== current.width || stored.height !== current.height;
	const tolerance = resized ? RESIZE_TOLERANCE : 0;
	const sx = current.width / stored.width;
	const sy = current.height / stored.height;
	const storedRects = new Map([...stored.panes].map(([id, rect]) => [id, resized ? scaled(rect, sx, sy) : rect]));

	const gone = [...storedRects].filter(([id]) => !current.panes.has(id)).map(([, rect]) => rect);
	const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
	for (const [id, now] of current.panes) {
		const was = storedRects.get(id);
		if (!was) continue;
		const sameEdges =
			near(now.left, was.left) && near(now.top, was.top) && near(now.left + now.width, was.left + was.width) && near(now.top + now.height, was.top + was.height);
		if (sameEdges) continue;
		// A survivor may only have grown into the room of panes that left.
		const area = [was, ...gone];
		const left = Math.min(...area.map((r) => r.left));
		const top = Math.min(...area.map((r) => r.top));
		const right = Math.max(...area.map((r) => r.left + r.width));
		const bottom = Math.max(...area.map((r) => r.top + r.height));
		const grew = now.left <= was.left + tolerance && now.top <= was.top + tolerance && now.left + now.width >= was.left + was.width - tolerance && now.top + now.height >= was.top + was.height - tolerance;
		const inside = now.left >= left - tolerance && now.top >= top - tolerance && now.left + now.width <= right + tolerance && now.top + now.height <= bottom + tolerance;
		if (gone.length === 0 || !grew || !inside) return false;
	}
	return true;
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
export function nativeMainHalfManaged(input: { stored: SplitTree | undefined; current: SplitTree }): boolean {
	const ids = listPaneIds(input.current);
	if (ids.length <= 1 || !input.stored) return true;
	const storedIds = new Set(listPaneIds(input.stored));
	if (ids.some((id) => !storedIds.has(id))) return false;
	const was = prune(input.stored.root, new Set(ids));
	return was !== null && sameNodeShape(was, input.current.root);
}
