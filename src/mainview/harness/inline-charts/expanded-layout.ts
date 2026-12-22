import { readTextScale } from "./chart-theme";
import type { ChartLayout } from "./useEChart";

/** The size a chart is laid out for in a reply (`inline-charts.css`): the measure an expanded one grows from. */
const INLINE_WIDTH = 960;
const INLINE_HEIGHT = 440;
const MAX_TEXT_GROWTH = 1.4;
/** Below this, names beside a pie or an axis no longer fit next to the drawing. */
const NARROW_WIDTH = 560;

type Option = Record<string, unknown>;
const isObject = (value: unknown): value is Option => !!value && typeof value === "object" && !Array.isArray(value);
const list = (value: unknown): Option[] => (Array.isArray(value) ? value : [value]).filter(isObject);

/**
 * An expanded chart's text and arrangement. Text grows slower than the drawing (a square root), so the bigger view
 * gives long labels more room as well as bigger letters; steps of 0.05 keep a dragged window from redrawing per pixel.
 */
export function expandedLayout(element: HTMLElement): ChartLayout {
	const { clientWidth: width, clientHeight: height } = element;
	const growth = Math.sqrt(Math.min(width / INLINE_WIDTH, height / INLINE_HEIGHT));
	const scale = Math.round(readTextScale(element) * Math.min(MAX_TEXT_GROWTH, Math.max(1, growth)) * 20) / 20;
	if (width >= NARROW_WIDTH || height <= width) return { scale };
	return { scale, key: `${width}x${height}`, arrange: (option) => narrowOption(option, width, height, scale) };
}

/** A phone's window is tall and narrow: long names move from beside the drawing to under it, or wrap. */
export function narrowOption(option: Option, width: number, height: number, scale: number): Option {
	return narrowPie(option, width, height, scale) ?? wrapCategoryNames(option, width, scale);
}

/** A ring's hole as a share of its outer radius, from the author's own pair (`["38%", "68%"]`); a full pie has none. */
function holeShare(radius: unknown): number {
	if (!Array.isArray(radius) || typeof radius[0] !== typeof radius[1]) return 0;
	const [inner, outer] = radius.map((value) => parseFloat(String(value)));
	return outer > 0 && inner >= 0 && inner < outer ? inner / outer : 0;
}

/** One pie with its names outside: percentages stay at the slices, the names become a list under the pie. */
function narrowPie(option: Option, width: number, height: number, scale: number): Option | null {
	const series = list(option.series);
	const [pie] = series;
	if (series.length !== 1 || pie.type !== "pie" || !Array.isArray(pie.data)) return null;
	const label = isObject(pie.label) ? pie.label : {};
	if (label.show === false || (label.position !== undefined && label.position !== "outside" && label.position !== "outer")) return null;
	const titles = list(option.title).filter((title) => title.show !== false);
	const top = 8 + (titles.some((title) => title.text) ? 32 * scale : 0) + (titles.some((title) => title.subtext) ? 20 * scale : 0);
	const row = 24 * scale;
	const names = Math.min(pie.data.length * row, (height - top) / 2);
	const area = height - top - names - 12;
	// Beside the ring: the guide line and "24.5%".
	const outer = Math.floor(Math.min(width / 2 - 64 * scale, area / 2 - 24 * scale));
	if (outer < 40) return null;
	const legend = list(option.legend)[0] ?? {};
	const { top: _top, right: _right, width: _width, ...look } = legend;
	return {
		...option,
		legend: { ...look, show: true, type: "scroll", orient: "vertical", left: 0, bottom: 0, height: names, itemGap: Math.round(row - 14 * scale), align: "left" },
		series: [{
			...pie,
			center: ["50%", Math.round(top + area / 2)],
			radius: [Math.round(outer * holeShare(pie.radius)), outer],
			label: { ...label, formatter: "{d}%" },
			labelLine: { ...(isObject(pie.labelLine) ? pie.labelLine : {}), length: 8, length2: 8 },
		}],
	};
}

/** Lines of whole words, at most `chars` long where a word allows it. */
function wrapWords(text: string, chars: number): string {
	const lines: string[] = [];
	for (const word of text.split(/\s+/)) {
		const last = lines[lines.length - 1];
		if (last !== undefined && last.length + word.length < chars) lines[lines.length - 1] = `${last} ${word}`;
		else lines.push(word);
	}
	return lines.join("\n");
}

/**
 * Category names up the side of a horizontal bar chart wrap within two fifths of the width instead of running off it.
 * Not ECharts' `overflow: "break"`: it takes every non-Latin letter for a full-width one and splits words halfway.
 */
function wrapCategoryNames(option: Option, width: number, scale: number): Option {
	const wrap = (axis: Option): Option => {
		const label = isObject(axis.axisLabel) ? axis.axisLabel : {};
		if (axis.type !== "category" || label.width !== undefined || label.formatter !== undefined) return axis;
		const size = typeof label.fontSize === "number" ? label.fontSize : 12;
		const chars = Math.floor((width * 0.42) / (size * scale * 0.58));
		return { ...axis, axisLabel: { ...label, formatter: (name: string) => wrapWords(name, chars) } };
	};
	if (Array.isArray(option.yAxis)) return { ...option, yAxis: option.yAxis.map((axis) => (isObject(axis) ? wrap(axis) : axis)) };
	return isObject(option.yAxis) ? { ...option, yAxis: wrap(option.yAxis) } : option;
}
