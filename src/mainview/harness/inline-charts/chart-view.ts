import type { ECharts } from "echarts";

/** What a reader changed in a drawn chart: series or slices hidden through the legend, and the zoomed range. */
export interface ChartView {
	legends: { selected: Record<string, boolean> }[];
	zooms: { start?: number; end?: number }[];
}

const components = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value : []).map((item) => (item ?? {}) as Record<string, unknown>);

export function readChartView(chart: Pick<ECharts, "getOption">): ChartView {
	const option = (chart.getOption() ?? {}) as Record<string, unknown>;
	return {
		legends: components(option.legend).map((legend) => ({ selected: { ...(legend.selected as Record<string, boolean> | undefined) } })),
		zooms: components(option.dataZoom).map(({ start, end }) => (typeof start === "number" && typeof end === "number" ? { start, end } : {})),
	};
}

/** Merged by position into the components the option already has, so it never adds one. */
export function applyChartView(chart: Pick<ECharts, "setOption">, view: ChartView): void {
	if (view.legends.length === 0 && view.zooms.length === 0) return;
	chart.setOption({ ...(view.legends.length > 0 && { legend: view.legends }), ...(view.zooms.length > 0 && { dataZoom: view.zooms }) });
}
