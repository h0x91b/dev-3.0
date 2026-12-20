/** The most effort buttons one row holds. */
const MAX_COLUMNS = 4;

/**
 * Columns for the effort buttons: one row when it fits, else the fewest balanced rows (7 → 4 + 3, 6 → 3 + 3), never more
 * than four across. `fits(columns)` says whether the widest label fits a cell at that many columns.
 */
export function effortColumns(count: number, fits: (columns: number) => boolean): number {
	for (let rows = 1; rows <= count; rows++) {
		const columns = Math.ceil(count / rows);
		if (columns <= MAX_COLUMNS && fits(columns)) return columns;
	}
	return 1;
}

/**
 * Whether the widest label fits a cell of `grid` at a given column count, measured in the buttons' own font at the
 * checked (medium) weight, so a pick never changes the layout. With no layout to measure, everything fits.
 */
export function labelFit(grid: HTMLElement, labels: readonly string[]): (columns: number) => boolean {
	const button = grid.querySelector("button");
	const context = button && grid.clientWidth ? document.createElement("canvas").getContext("2d") : null;
	if (!button || !context) return () => true;
	const style = getComputedStyle(button);
	context.font = `500 ${style.fontSize} ${style.fontFamily}`;
	const chrome = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((sum, key) => sum + (parseFloat(style[key as "paddingLeft"]) || 0), 0);
	const widest = Math.max(...labels.map((label) => context.measureText(label).width)) + chrome;
	const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
	return (columns) => (grid.clientWidth - (columns - 1) * gap) / columns >= widest;
}
