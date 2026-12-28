/**
 * The ```echarts fence of a harness reply: declarative JSON only, made safe before it reaches ECharts.
 * Untrusted text (the agent reads web pages) must not load anything on view or draw outside its frame
 * (review 2572 B2), so every image, URL, CSS-bearing string and HTML hook is dropped here.
 * See decisions/2026/12/21/inline-charts-in-harness-replies.md.
 */
import { luminance } from "./chart-theme";

/** Past this the fence shows as source: a chart this big belongs in an artifact. */
export const MAX_ECHARTS_SOURCE_CHARS = 256 * 1024;
const MIN_CHART_HEIGHT = 160;
const MAX_CHART_HEIGHT = 720;
const MAX_DEPTH = 24;
const clampHeight = (height: number) => Math.min(MAX_CHART_HEIGHT, Math.max(MIN_CHART_HEIGHT, Math.round(height)));

/** The chart's own `"height": N`, once it has streamed: a slider's or a series' `height` deeper in is not it. */
export function peekHeight(code: string): number | null {
	let depth = 0;
	for (const [token, height] of code.matchAll(/"height"\s*:\s*(\d+(?:\.\d+)?)\s*(?=[,}\n])|"(?:\\.|[^"\\])*"|[{}[\]]/g)) {
		if (height !== undefined && depth === 1) return clampHeight(Number(height));
		if (token === "{" || token === "[") depth++;
		else if (token === "}" || token === "]") depth--;
	}
	return null;
}

/** Every series type the bundled ECharts 6.1.0 registers. */
export const ECHARTS_SERIES_TYPES = [
	"line", "bar", "pie", "scatter", "effectScatter", "radar", "tree", "treemap", "sunburst", "map", "graph", "chord",
	"gauge", "funnel", "parallel", "sankey", "boxplot", "candlestick", "heatmap", "lines", "pictorialBar", "themeRiver", "custom",
] as const;

/** Types JSON cannot feed: `custom` needs a `renderItem` function, `map` needs geographic data no fence carries. */
export const UNSUPPORTED_SERIES: Readonly<Record<string, "function" | "geo">> = { custom: "function", map: "geo" };

export type ChartIssue =
	| { kind: "json"; message: string }
	| { kind: "shape"; message: string }
	| { kind: "unsupported"; type: string; reason: "function" | "geo" }
	| { kind: "too-large" };

export type ParsedChart = { ok: true; option: Record<string, unknown>; /** The fence's own; null leaves it to the frame's width. */ height: number | null; types: string[]; dropped: number } | { ok: false; issue: ChartIssue };

/** Comments and trailing commas, the two things agents add to JSON by habit; everything else stays strict. */
export function relaxJson(source: string): string {
	let out = "";
	let inString = false;
	for (let i = 0; i < source.length; i++) {
		const ch = source[i];
		if (inString) {
			out += ch;
			if (ch === "\\") out += source[++i] ?? "";
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
		} else if (ch === "/" && source[i + 1] === "/") {
			while (i < source.length && source[i] !== "\n") i++;
			out += "\n";
		} else if (ch === "/" && source[i + 1] === "*") {
			const end = source.indexOf("*/", i + 2);
			i = end === -1 ? source.length : end + 1;
		} else out += ch;
	}
	return out.replace(/,(\s*[}\]])/g, "$1");
}

const TOKEN_PATTERN = /^\$(viz-[1-6]|accent|success|warning|danger|text|text-2|text-3|muted|border|border-2|base|surface|surface-2|elevated)(?:\/(0|1|0?\.\d+))?$/;

/** The palette a chart is coloured from, as `r g b` triplets keyed by token name. */
export type ChartPalette = Readonly<Record<string, string>>;

export function resolveToken(value: string, palette: ChartPalette): string | undefined {
	const match = TOKEN_PATTERN.exec(value);
	if (!match) return undefined;
	const triplet = palette[match[1]];
	if (!triplet) return undefined;
	const rgb = triplet.trim().split(/\s+/).join(", ");
	return match[2] === undefined ? `rgb(${rgb})` : `rgba(${rgb}, ${Number(match[2])})`;
}

/** CSS-ish text as a browser would read it: escapes decoded, comments and whitespace gone, lower case. */
function cssFolded(value: string): string {
	return value
		.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff) || 0xfffd))
		.replace(/\\(.)/g, "$1")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/\s+/g, "")
		.toLowerCase();
}

/** A string that could fetch or run wherever ECharts puts it. A plain web address as label text is only text. */
export function isLoadingString(value: string): boolean {
	const folded = cssFolded(value);
	return /url\(|image-set\(|@import|expression\(|image:\/\/|javascript:/.test(folded);
}

// Values ECharts writes into a style attribute (tooltip CSS, its colour markers): no `;`, `:` or quotes.
const STYLE_SAFE = /^[#\w\s().,%+\-/$]*$/;
const STYLE_KEYS = /^(color|.*Color|fill|stroke|fontFamily|fontWeight|fontStyle|align|verticalAlign|position|padding|className|borderType|type)$/;
// Where "$viz-1" names a colour, candlestick's `color0` and `borderColorDoji` included.
const COLOR_KEYS = /color/i;
const SYMBOL_SAFE = /^(path:\/\/[\d\s.,MmLlHhVvCcSsQqTtAaZzEe+-]*|[a-zA-Z]+)$/;
const SYMBOL_KEYS = new Set(["symbol", "icon", "legendIcon"]);
// Keys whose value is a link, an image or raw CSS: never kept. `dataView` writes its title through innerHTML.
// `target` stays: without `link` it opens nothing, and it is how sankey, graph and chord links name a node.
const DROPPED_KEYS = new Set(["image", "backgroundImage", "link", "sublink", "extraCssText", "appendTo", "appendToBody", "dataView", "saveAsImage", "url", "href", "src"]);

/** A tooltip template's own text as text: ECharts encodes the values it fills in, not the template. */
export function escapeTooltipTemplate(template: string): string {
	return template
		.split(/<br\s*\/?>/i)
		.map((part) => part.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"))
		.join("<br/>");
}

interface WalkState {
	palette: ChartPalette;
	dropped: number;
}

function sanitizeString(key: string, value: string, inTooltip: boolean, state: WalkState): string | undefined {
	// Anywhere else a leading "$" is money ("$100", "${value}"): plain text that passes every check below.
	if (value.startsWith("$") && (STYLE_KEYS.test(key) || COLOR_KEYS.test(key))) {
		const color = resolveToken(value, state.palette);
		if (color === undefined) state.dropped++;
		return color;
	}
	if (isLoadingString(value)) {
		state.dropped++;
		return undefined;
	}
	if (inTooltip && key === "formatter") return escapeTooltipTemplate(value);
	if (SYMBOL_KEYS.has(key)) {
		if (SYMBOL_SAFE.test(value)) return value;
		state.dropped++;
		return undefined;
	}
	if ((inTooltip || STYLE_KEYS.test(key)) && !STYLE_SAFE.test(value)) {
		state.dropped++;
		return undefined;
	}
	return value;
}

function sanitizeValue(key: string, value: unknown, depth: number, inTooltip: boolean, state: WalkState): unknown {
	if (value === null || typeof value === "number" || typeof value === "boolean") return value;
	if (typeof value === "string") return sanitizeString(key, value, inTooltip, state);
	if (depth > MAX_DEPTH) {
		state.dropped++;
		return undefined;
	}
	if (Array.isArray(value)) {
		// Data arrays are mostly numbers: skip the walk when there is nothing to clean.
		if (value.every((item) => typeof item === "number" || item === null)) return value;
		return value.map((item) => sanitizeValue(key, item, depth + 1, inTooltip, state)).filter((item) => item !== undefined);
	}
	if (typeof value !== "object") return undefined;
	const out: Record<string, unknown> = {};
	for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
		if (DROPPED_KEYS.has(childKey) || childKey.startsWith("__")) {
			state.dropped++;
			continue;
		}
		// A `graphic` image element draws whatever its style names.
		if (childKey === "type" && child === "image") {
			state.dropped++;
			return undefined;
		}
		const clean = sanitizeValue(childKey, child, depth + 1, inTooltip || childKey === "tooltip", state);
		if (clean !== undefined) out[childKey] = clean;
	}
	return out;
}

function seriesList(option: Record<string, unknown>): Record<string, unknown>[] {
	const series = option.series;
	const list = Array.isArray(series) ? series : series && typeof series === "object" ? [series] : [];
	return list.filter((item): item is Record<string, unknown> => !!item && typeof item === "object");
}

/** Whether the option zooms from inside the plot, whose controller swallows every wheel over it, ⌃ or not. */
export function hasInsideZoom(option: Record<string, unknown>): boolean {
	return asList(option.dataZoom).some((zoom) => zoom.type === "inside" && zoom.disabled !== true);
}

/** Wheel zoom and roam would take the chat's own scroll: zoom asks for a pinch or ⌃-wheel, roam only pans. */
function keepPageScroll(option: Record<string, unknown>): void {
	const zooms = Array.isArray(option.dataZoom) ? option.dataZoom : option.dataZoom ? [option.dataZoom] : [];
	for (const zoom of zooms) {
		if (zoom && typeof zoom === "object" && (zoom as Record<string, unknown>).type === "inside") {
			Object.assign(zoom, { zoomOnMouseWheel: "ctrl", moveOnMouseWheel: false, preventDefaultMouseMove: false });
		}
	}
	for (const holder of [...seriesList(option), ...(["geo", "calendar"] as const).flatMap((key) => (option[key] && typeof option[key] === "object" ? [option[key] as Record<string, unknown>] : []))]) {
		if (holder.roam === true || holder.roam === "scale" || holder.roam === "zoom") holder.roam = "move";
	}
}

/**
 * Parse and clean one fence. `geoAvailable` says whether a map name is registered; none is in dev3, so a
 * `map` series or `geo` component reports itself instead of throwing deep inside ECharts.
 */
export function parseEChartsFence(source: string, palette: ChartPalette): ParsedChart {
	if (source.length > MAX_ECHARTS_SOURCE_CHARS) return { ok: false, issue: { kind: "too-large" } };
	let raw: unknown;
	try {
		raw = JSON.parse(relaxJson(source));
	} catch (err) {
		return { ok: false, issue: { kind: "json", message: err instanceof Error ? err.message : String(err) } };
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, issue: { kind: "shape", message: "expected a JSON object (an ECharts option)" } };
	const state: WalkState = { palette, dropped: 0 };
	const { height: rawHeight, ...rest } = raw as Record<string, unknown>;
	const option = sanitizeValue("", rest, 0, false, state) as Record<string, unknown>;
	const series = seriesList(option);
	if (series.length === 0) return { ok: false, issue: { kind: "shape", message: "the option has no series" } };
	const types = [...new Set(series.map((item) => (typeof item.type === "string" ? item.type : "line")))];
	for (const type of types) {
		const reason = UNSUPPORTED_SERIES[type];
		if (reason) return { ok: false, issue: { kind: "unsupported", type, reason } };
	}
	if (option.geo || series.some((item) => item.coordinateSystem === "geo")) return { ok: false, issue: { kind: "unsupported", type: "geo", reason: "geo" } };
	keepPageScroll(option);
	const height = typeof rawHeight === "number" && Number.isFinite(rawHeight) ? clampHeight(rawHeight) : null;
	return { ok: true, option, height, types, dropped: state.dropped };
}

/** The series types a fence names, for its header, read leniently so a half-streamed fence can say what it draws. */
export function peekSeriesTypes(source: string): string[] {
	const types = new Set<string>();
	for (const match of source.matchAll(/"type"\s*:\s*"([A-Za-z]+)"/g)) {
		if ((ECHARTS_SERIES_TYPES as readonly string[]).includes(match[1])) types.add(match[1]);
	}
	return [...types];
}

// ---- the dev3 look ------------------------------------------------------------------------------------------

export interface ChartLook {
	palette: ChartPalette;
	/** The chat's text scale (`--dev3-text-scale`), 1 by default. */
	scale: number;
	reducedMotion: boolean;
	fontFamily: string;
}

function isOptionBranch(value: unknown): boolean {
	if (Array.isArray(value)) return true;
	if (!value || typeof value !== "object") return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

/** Every `fontSize` the author wrote, at the chat's text scale (the artifact shell does the same). */
export function scaleOptionFonts<T>(value: T, scale: number): T {
	if (scale === 1) return value;
	if (Array.isArray(value)) return (value.some(isOptionBranch) ? value.map((item) => scaleOptionFonts(item, scale)) : value) as T;
	if (!isOptionBranch(value)) return value;
	const scaled: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
		scaled[key] = key === "fontSize" && typeof item === "number" ? Math.round(item * scale * 10) / 10 : scaleOptionFonts(item, scale);
	}
	return scaled as T;
}

function rgb(look: ChartLook, token: string, alpha?: number): string {
	return resolveToken(alpha === undefined ? `$${token}` : `$${token}/${alpha}`, look.palette) ?? "transparent";
}

/** Text that reads on a palette fill: dark on dark theme's pastels, light on the saturated light and beige palettes. */
function paletteInk(look: ChartLook): string {
	return luminance(look.palette["viz-1"] ?? "0 0 0") > 0.35 ? rgb(look, "base") : rgb(look, "surface");
}

/** The registered-theme equivalent of the artifact's `dev3` theme, passed straight to `echarts.init`. */
export function chartTheme(look: ChartLook): Record<string, unknown> {
	const size = (px: number) => Math.round(px * look.scale * 10) / 10;
	const axisLabel = { color: rgb(look, "muted"), fontSize: size(12) };
	const softSplit = { lineStyle: { color: rgb(look, "border", 0.6) } };
	const axisLine = { lineStyle: { color: rgb(look, "border") } };
	return {
		color: [1, 2, 3, 4, 5, 6].map((n) => rgb(look, `viz-${n}`)),
		backgroundColor: "transparent",
		textStyle: { fontFamily: look.fontFamily, color: rgb(look, "text-2"), fontSize: size(12) },
		title: { textStyle: { color: rgb(look, "text"), fontSize: size(14), fontWeight: 600 }, subtextStyle: { color: rgb(look, "muted"), fontSize: size(12) } },
		legend: { textStyle: { color: rgb(look, "text-2"), fontSize: size(12) }, inactiveColor: rgb(look, "border"), itemWidth: 14, itemHeight: 9, pageTextStyle: { color: rgb(look, "muted") }, pageIconColor: rgb(look, "text-2"), pageIconInactiveColor: rgb(look, "border") },
		categoryAxis: { axisLine, axisTick: { show: false }, axisLabel, splitLine: { show: false }, nameTextStyle: { color: rgb(look, "muted"), fontSize: size(12) } },
		valueAxis: { axisLine: { show: false }, axisTick: { show: false }, axisLabel, splitLine: softSplit, nameTextStyle: { color: rgb(look, "muted"), fontSize: size(12) } },
		logAxis: { axisLine: { show: false }, axisTick: { show: false }, axisLabel, splitLine: softSplit },
		timeAxis: { axisLine, axisTick: { show: false }, axisLabel, splitLine: { show: false } },
		radar: { axisName: { color: rgb(look, "text-2"), fontSize: size(11) }, axisLine, splitLine: softSplit, splitArea: { show: false } },
		polar: {},
		angleAxis: { axisLine, axisLabel, splitLine: softSplit },
		radiusAxis: { axisLine, axisLabel, splitLine: softSplit },
		parallelAxis: { axisLine, axisLabel, nameTextStyle: { color: rgb(look, "text-2") } },
		singleAxis: { axisLine, axisLabel, splitLine: softSplit },
		calendar: { itemStyle: { color: rgb(look, "surface"), borderColor: rgb(look, "border") }, splitLine: { lineStyle: { color: rgb(look, "border") } }, dayLabel: { color: rgb(look, "muted") }, monthLabel: { color: rgb(look, "text-2") }, yearLabel: { color: rgb(look, "muted") } },
		visualMap: { textStyle: { color: rgb(look, "text-2") }, inRange: { color: [rgb(look, "viz-1", 0.12), rgb(look, "viz-1"), rgb(look, "viz-2")] } },
		dataZoom: { borderColor: rgb(look, "border"), fillerColor: rgb(look, "accent", 0.14), handleStyle: { color: rgb(look, "surface"), borderColor: rgb(look, "muted") }, moveHandleStyle: { color: rgb(look, "border") }, textStyle: { color: rgb(look, "muted") }, dataBackground: { lineStyle: { color: rgb(look, "border") }, areaStyle: { color: rgb(look, "border", 0.4) } } },
		toolbox: { iconStyle: { borderColor: rgb(look, "muted") }, emphasis: { iconStyle: { borderColor: rgb(look, "accent") } } },
		timeline: { lineStyle: { color: rgb(look, "border") }, itemStyle: { color: rgb(look, "muted") }, label: { color: rgb(look, "muted") }, controlStyle: { color: rgb(look, "text-2"), borderColor: rgb(look, "text-2") } },
		gauge: { axisLine: { lineStyle: { color: [[1, rgb(look, "border", 0.55)]] } }, title: { color: rgb(look, "text-2") }, detail: { color: rgb(look, "text") } },
		// Beside the node, where ECharts' own contrast pick reads against the card; on the node the text overflows its fill.
		graph: { lineStyle: { color: rgb(look, "muted", 0.6) }, label: { position: "right" } },
		// ECharts' defaults: white treemap labels and white box fills, both wrong on a dark card or a pastel tile.
		treemap: { label: { color: paletteInk(look) }, upperLabel: { color: paletteInk(look) } },
		boxplot: { itemStyle: { color: rgb(look, "surface-2") } },
		sankey: { lineStyle: { color: "gradient", opacity: 0.35 }, label: { color: rgb(look, "text") } },
		markLine: { lineStyle: { color: rgb(look, "muted") }, label: { color: rgb(look, "text-2") } },
	};
}

const INSIDE_LABEL = new Set(["inside", "inner", "center"]);

/**
 * Per-series fixes the theme cannot express. FunnelView paints inside labels in the global text colour instead of
 * picking contrast, so they get ink for the palette. Effects ignore `animation: false`: reduced motion turns them off,
 * and the SVG renderer has no line trail.
 */
function fittedSeries(option: Record<string, unknown>, look: ChartLook): unknown {
	const ink = paletteInk(look);
	const fix = (item: unknown) => {
		if (!item || typeof item !== "object") return item;
		const series = item as Record<string, unknown>;
		const label = series.label as Record<string, unknown> | undefined;
		const effect = series.effect && typeof series.effect === "object" ? (series.effect as Record<string, unknown>) : null;
		if (series.type === "effectScatter" && look.reducedMotion) return { ...series, type: "scatter" };
		if (series.type === "lines" && effect) return { ...series, effect: { ...effect, trailLength: 0, ...(look.reducedMotion && { show: false }) } };
		if (series.type !== "funnel" || !label || typeof label !== "object" || label.color !== undefined || !INSIDE_LABEL.has(label.position as string)) return item;
		return { ...series, label: { ...label, color: ink } };
	};
	return Array.isArray(option.series) ? option.series.map(fix) : fix(option.series);
}

const AXIS_SERIES = new Set(["line", "bar", "candlestick", "boxplot", "pictorialBar"]);

/** Cartesian line and bar charts read best with one tooltip per category, unless the author chose otherwise. */
function axisTrigger(option: Record<string, unknown>): boolean {
	const tooltip = option.tooltip as Record<string, unknown> | undefined;
	if (tooltip && typeof tooltip === "object" && "trigger" in tooltip) return false;
	const series = seriesList(option);
	return series.length > 0 && series.every((item) => AXIS_SERIES.has(typeof item.type === "string" ? item.type : "line") && (item.coordinateSystem ?? "cartesian2d") === "cartesian2d");
}

const asList = (value: unknown): Record<string, unknown>[] =>
	(Array.isArray(value) ? value : value && typeof value === "object" ? [value] : []).filter((item): item is Record<string, unknown> => !!item && typeof item === "object");

/**
 * ECharts' own grid leaves 65px above and 80px below the plot, sized for a page. A chart on axes gets one fitted to what
 * it shows instead: room for a title, a legend, axis names and a zoom slider, labels inside, under the author's own sides.
 */
export function fittedGrid(option: Record<string, unknown>): Record<string, unknown> | null {
	if (Array.isArray(option.grid) || (option.xAxis === undefined && option.yAxis === undefined)) return null;
	// The author's single grid wins side by side; the sides it leaves out stay fitted instead of ECharts' page margins.
	const own = option.grid && typeof option.grid === "object" ? (option.grid as Record<string, unknown>) : {};
	const legend = asList(option.legend)[0];
	// ECharts 6 puts a legend with no place of its own at the bottom, over the axis labels unless room is kept.
	const legendAtBottom = !!legend && legend.show !== false && (legend.bottom !== undefined || legend.top === "bottom" || (legend.top === undefined && legend.orient !== "vertical"));
	const legendAtTop = !!legend && legend.show !== false && !legendAtBottom && legend.orient !== "vertical";
	const slider = asList(option.dataZoom).some((zoom) => zoom.type === "slider");
	const titles = asList(option.title).filter((item) => item.show !== false);
	const title = titles.some((item) => typeof item.text === "string" && item.text !== "");
	const subtitle = titles.some((item) => typeof item.subtext === "string" && item.subtext !== "");
	const scaleBelow = asList(option.visualMap).some((map) => map.show !== false && map.orient === "horizontal" && map.top === undefined);
	// "same" + "all": the axis labels AND names are squeezed inside these margins (`containLabel` leaves names out).
	return {
		left: 8,
		right: 16,
		top: 12 + (title ? 32 : 0) + (subtitle ? 20 : 0) + (legendAtTop ? 28 : 0),
		bottom: 8 + (slider ? 36 : 0) + (legendAtBottom ? 28 : 0) + (scaleBelow ? 64 : 0),
		outerBoundsMode: "same",
		outerBoundsContain: "all",
		...own,
	};
}

/**
 * A `lines` series on a grid never feeds its `coords` into the axis extent, so a value axis with no `min`/`max` stays
 * empty and the chart draws nothing. Fill only the missing bounds, from the coords, widened to whole numbers.
 */
export function fittedLineAxes(option: Record<string, unknown>): Record<string, unknown> {
	const extents = { xAxis: new Map<number, [number, number]>(), yAxis: new Map<number, [number, number]>() };
	for (const series of seriesList(option)) {
		if (series.type !== "lines" || series.coordinateSystem !== "cartesian2d" || !Array.isArray(series.data)) continue;
		for (const item of series.data as unknown[]) {
			const coords = Array.isArray(item) ? item : (item as { coords?: unknown } | null)?.coords;
			if (!Array.isArray(coords)) continue;
			for (const point of coords) {
				if (!Array.isArray(point)) continue;
				for (const [key, value, index] of [["xAxis", point[0], series.xAxisIndex], ["yAxis", point[1], series.yAxisIndex]] as const) {
					if (typeof value !== "number" || !Number.isFinite(value)) continue;
					const slot = typeof index === "number" ? index : 0;
					const [low, high] = extents[key].get(slot) ?? [value, value];
					extents[key].set(slot, [Math.min(low, value), Math.max(high, value)]);
				}
			}
		}
	}
	const fitted: Record<string, unknown> = {};
	for (const key of ["xAxis", "yAxis"] as const) {
		if (extents[key].size === 0 || option[key] === undefined) continue;
		const axes = asList(option[key]);
		let touched = false;
		const next = axes.map((axis, index) => {
			const extent = extents[key].get(index);
			if (!extent || axis.type !== "value" || (axis.min !== undefined && axis.max !== undefined)) return axis;
			touched = true;
			const high = Math.max(Math.ceil(extent[1]), Math.floor(extent[0]) + 1);
			// Non-negative coords that start low read best from zero: no stray first tick crowding the next.
			const low = extent[0] >= 0 && extent[0] <= high / 2 ? 0 : Math.floor(extent[0]);
			return { ...axis, ...(axis.min === undefined && { min: low }), ...(axis.max === undefined && { max: high }) };
		});
		if (touched) fitted[key] = Array.isArray(option[key]) ? next : next[0];
	}
	return fitted;
}

/** The shell around the author's option, as the artifact's `chartShellOption`: card surface, aria, tooltip, motion. */
export function shellOption(option: Record<string, unknown>, look: ChartLook): Record<string, unknown> {
	const tooltip = option.tooltip && typeof option.tooltip === "object" && !Array.isArray(option.tooltip) ? (option.tooltip as Record<string, unknown>) : {};
	const aria = option.aria && typeof option.aria === "object" ? (option.aria as Record<string, unknown>) : {};
	const legend = option.legend && typeof option.legend === "object" && !Array.isArray(option.legend) ? (option.legend as Record<string, unknown>) : null;
	const grid = fittedGrid(option);
	return scaleOptionFonts(
		{
			// ECharts picks value-label contrast from the background: name the surface the chart really sits on.
			backgroundColor: rgb(look, "surface"),
			...option,
			...fittedLineAxes(option),
			...(grid && { grid }),
			...(option.series !== undefined && { series: fittedSeries(option, look) }),
			// A long legend pages instead of wrapping over the plot in a narrow pane.
			...(legend && legend.type === undefined && { legend: { ...legend, type: "scroll" } }),
			animation: look.reducedMotion ? false : (option.animation ?? true),
			aria: { enabled: true, ...aria },
			tooltip: {
				confine: true,
				...(axisTrigger(option) && { trigger: "axis" }),
				backgroundColor: rgb(look, "surface-2"),
				borderColor: rgb(look, "border"),
				borderWidth: 1,
				padding: [6, 10],
				textStyle: { color: rgb(look, "text"), fontSize: 12, fontFamily: look.fontFamily },
				...tooltip,
				// dev3's own, after the author's (whose `extraCssText` never survives the sanitizer).
				extraCssText: `border-radius: 8px; box-shadow: 0 8px 24px -8px ${rgb(look, "base", 0.45)};`,
			},
		},
		look.scale,
	);
}
