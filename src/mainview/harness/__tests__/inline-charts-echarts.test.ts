import * as echarts from "echarts";
import { SKILL_INLINE_CHARTS_HARNESS } from "../../../shared/agent-skill-content";
import { HARNESS_ECHARTS_EXAMPLES } from "../../../shared/harness-charts-skill";
import {
	fittedLineAxes,
	chartTheme,
	ECHARTS_SERIES_TYPES,
	escapeTooltipTemplate,
	fittedGrid,
	MAX_ECHARTS_SOURCE_CHARS,
	parseEChartsFence,
	peekHeight,
	relaxJson,
	shellOption,
	UNSUPPORTED_SERIES,
	type ChartLook,
	type ChartPalette,
} from "../inline-charts/echarts-option";

const palette: ChartPalette = {
	"viz-1": "139 184 250", "viz-2": "194 163 250", "viz-3": "251 134 220", "viz-4": "231 169 42", "viz-5": "49 210 177", "viz-6": "250 153 115",
	accent: "68 150 255", success: "63 223 126", warning: "240 210 78", danger: "255 137 135",
	text: "215 212 206", "text-2": "180 176 168", "text-3": "172 167 159", muted: "120 128 140",
	border: "32 38 55", "border-2": "95 107 135", base: "6 9 22", surface: "14 19 33", "surface-2": "27 33 48", elevated: "21 27 43",
};
const look: ChartLook = { palette, scale: 1, reducedMotion: false, fontFamily: "Inter" };

function parsed(source: unknown) {
	const result = parseEChartsFence(typeof source === "string" ? source : JSON.stringify(source), palette);
	if (!result.ok) throw new Error(`expected a chart, got ${JSON.stringify(result.issue)}`);
	return result;
}

/** Draws through the same path the reply does (theme + shell), server-side, and returns what ECharts complained about. */
function drawSsr(option: Record<string, unknown>, chartLook: ChartLook = look): { svg: string; complaints: string[] } {
	const complaints: string[] = [];
	const warn = vi.spyOn(console, "warn").mockImplementation((...args) => void complaints.push(args.join(" ")));
	const error = vi.spyOn(console, "error").mockImplementation((...args) => void complaints.push(args.join(" ")));
	const chart = echarts.init(null, chartTheme(chartLook), { renderer: "svg", ssr: true, width: 640, height: 320 });
	try {
		chart.setOption(shellOption(option, { ...chartLook, reducedMotion: true }));
		return { svg: chart.renderToSVGString(), complaints };
	} finally {
		chart.dispose();
		warn.mockRestore();
		error.mockRestore();
	}
}

const cartesian = { xAxis: { type: "category", data: ["a", "b", "c"] }, yAxis: { type: "value" } };
/** One small, valid option per series type the bundle registers (minus the two JSON cannot feed). */
const INVENTORY: Record<string, Record<string, unknown>> = {
	line: { ...cartesian, series: [{ type: "line", data: [1, 3, 2] }] },
	bar: { ...cartesian, series: [{ type: "bar", data: [1, 3, 2] }] },
	pie: { series: [{ type: "pie", data: [{ name: "a", value: 1 }, { name: "b", value: 2 }] }] },
	scatter: { xAxis: {}, yAxis: {}, series: [{ type: "scatter", data: [[1, 2], [3, 4]] }] },
	effectScatter: { xAxis: {}, yAxis: {}, series: [{ type: "effectScatter", data: [[1, 2], [3, 4]] }] },
	radar: { radar: { indicator: [{ name: "x", max: 5 }, { name: "y", max: 5 }, { name: "z", max: 5 }] }, series: [{ type: "radar", data: [{ value: [1, 2, 3] }] }] },
	tree: { series: [{ type: "tree", data: [{ name: "root", children: [{ name: "leaf" }] }] }] },
	treemap: { series: [{ type: "treemap", data: [{ name: "a", value: 3 }, { name: "b", value: 1 }] }] },
	sunburst: { series: [{ type: "sunburst", data: [{ name: "a", children: [{ name: "b", value: 2 }] }] }] },
	graph: { series: [{ type: "graph", layout: "circular", data: [{ name: "a" }, { name: "b" }], links: [{ source: "a", target: "b" }] }] },
	chord: { series: [{ type: "chord", data: [{ name: "a" }, { name: "b" }], links: [{ source: "a", target: "b", value: 2 }] }] },
	gauge: { series: [{ type: "gauge", data: [{ value: 40 }] }] },
	funnel: { series: [{ type: "funnel", data: [{ name: "a", value: 10 }, { name: "b", value: 5 }] }] },
	parallel: { parallelAxis: [{ dim: 0, name: "x" }, { dim: 1, name: "y" }], series: [{ type: "parallel", data: [[1, 2], [3, 1]] }] },
	sankey: { series: [{ type: "sankey", data: [{ name: "a" }, { name: "b" }], links: [{ source: "a", target: "b", value: 3 }] }] },
	boxplot: { ...cartesian, series: [{ type: "boxplot", data: [[1, 2, 3, 4, 5], [2, 3, 4, 5, 6], [1, 3, 4, 6, 8]] }] },
	candlestick: { ...cartesian, yAxis: { scale: true }, series: [{ type: "candlestick", data: [[2, 3, 1, 4], [3, 2, 1, 4], [2, 4, 1, 5]] }] },
	heatmap: { xAxis: { type: "category", data: ["a", "b"] }, yAxis: { type: "category", data: ["x", "y"] }, visualMap: { min: 0, max: 5 }, series: [{ type: "heatmap", data: [[0, 0, 1], [1, 1, 4]] }] },
	lines: { xAxis: { type: "value", min: 0, max: 5 }, yAxis: { type: "value", min: 0, max: 5 }, series: [{ type: "lines", coordinateSystem: "cartesian2d", data: [{ coords: [[0, 0], [5, 5]] }] }] },
	pictorialBar: { ...cartesian, series: [{ type: "pictorialBar", symbol: "roundRect", data: [1, 3, 2] }] },
	themeRiver: { singleAxis: { type: "time" }, series: [{ type: "themeRiver", data: [["2026-12-01", 2, "a"], ["2026-12-02", 3, "a"], ["2026-12-01", 1, "b"], ["2026-12-02", 4, "b"]] }] },
};

describe("```echarts: every series type the bundled ECharts registers", () => {
	const drawable = ECHARTS_SERIES_TYPES.filter((type) => !UNSUPPORTED_SERIES[type]);

	it("the inventory names exactly the bundle's series: an unknown name is what ECharts would warn about", () => {
		expect(Object.keys(INVENTORY).sort()).toEqual([...drawable].sort());
		expect(drawSsr({ series: [{ type: "bogus" }] }).complaints.join("\n")).toMatch(/Unknown series bogus/);
	});

	it.each(drawable)("draws %s in dev3's theme with no warning", (type) => {
		const chart = parsed(INVENTORY[type]);
		expect(chart.types).toEqual([type]);
		expect(chart.dropped).toBe(0);
		const { svg, complaints } = drawSsr(chart.option);
		expect(complaints).toEqual([]);
		expect(svg).toMatch(/^<svg/);
		expect(svg).toMatch(/ecmeta_series_index="0"/);
		if (chart.option.xAxis) expect(svg).toMatch(/<text/);
	});

	it("fills the bounds a lines-on-a-grid chart left out from its coords, which never reach the axis extent", () => {
		const lines = { ...INVENTORY.lines, xAxis: { type: "value", max: 10 }, yAxis: { type: "value" }, series: [{ type: "lines", coordinateSystem: "cartesian2d", data: [{ coords: [[1.5, -2], [8, 6.2]] }] }] };
		expect(fittedLineAxes(lines)).toEqual({ xAxis: { type: "value", max: 10, min: 0 }, yAxis: { type: "value", min: -2, max: 7 } });
		expect(drawSsr(parsed(lines).option).svg).toMatch(/<text/);
		// Without the fill ECharts draws an empty grid: the gotcha this guards.
		const bare = echarts.init(null, chartTheme(look), { renderer: "svg", ssr: true, width: 640, height: 320 });
		bare.setOption(parsed(lines).option);
		expect(bare.renderToSVGString()).not.toMatch(/<text/);
		bare.dispose();
		// Bounds the author gave, category axes and other series stay as written.
		expect(fittedLineAxes(INVENTORY.lines)).toEqual({});
		expect(fittedLineAxes({ xAxis: { type: "category" }, yAxis: {}, series: [{ type: "line", data: [1] }] })).toEqual({});
	});

	it("refuses custom (needs a function) and map/geo (needs map data) with a reason, not a crash", () => {
		expect(parseEChartsFence(JSON.stringify({ series: [{ type: "custom", renderItem: "x" }] }), palette)).toEqual({ ok: false, issue: { kind: "unsupported", type: "custom", reason: "function" } });
		expect(parseEChartsFence(JSON.stringify({ series: [{ type: "map", map: "world" }] }), palette)).toEqual({ ok: false, issue: { kind: "unsupported", type: "map", reason: "geo" } });
		expect(parseEChartsFence(JSON.stringify({ geo: { map: "world" }, series: [{ type: "scatter", coordinateSystem: "geo" }] }), palette)).toMatchObject({ ok: false, issue: { reason: "geo" } });
	});
});

describe("the dev3-charts skill examples", () => {
	it.each(HARNESS_ECHARTS_EXAMPLES.map((example) => [example.title, example.json]))("%s parses whole and draws clean", (_title, json) => {
		const chart = parsed(json);
		expect(chart.dropped).toBe(0);
		expect(drawSsr(chart.option).complaints).toEqual([]);
	});

	it("the starter chart in the agent's standing instructions draws clean too: it is what is left once the skill is gone", () => {
		const fence = /```echarts\n([\s\S]*?)\n```/.exec(SKILL_INLINE_CHARTS_HARNESS)?.[1];
		const chart = parsed(fence);
		expect(chart.types).toEqual(["line"]);
		expect(chart.dropped).toBe(0);
		expect(drawSsr(chart.option).complaints).toEqual([]);
	});

	it("show the headline types the skill promises", () => {
		const shown = new Set(HARNESS_ECHARTS_EXAMPLES.flatMap((example) => parsed(example.json).types));
		for (const type of ["line", "bar", "pie", "scatter", "heatmap", "gauge", "sankey", "radar", "sunburst", "tree", "graph", "funnel", "candlestick", "boxplot", "treemap", "parallel", "themeRiver", "chord"]) {
			expect(shown).toContain(type);
		}
	});
});

describe("parsing a fence", () => {
	it("tolerates comments and trailing commas, and nothing else", () => {
		expect(JSON.parse(relaxJson(`{ // note\n "a": [1, 2,], /* x */ "b": "// kept", }`))).toEqual({ a: [1, 2], b: "// kept" });
		expect(parseEChartsFence("{ series: [] }", palette)).toMatchObject({ ok: false, issue: { kind: "json" } });
	});

	it("reports a non-object, a missing series and an oversized fence as source-worthy issues", () => {
		expect(parseEChartsFence("[1,2]", palette)).toMatchObject({ ok: false, issue: { kind: "shape" } });
		expect(parseEChartsFence(`{"xAxis":{}}`, palette)).toMatchObject({ ok: false, issue: { kind: "shape", message: "the option has no series" } });
		expect(parseEChartsFence(" ".repeat(MAX_ECHARTS_SOURCE_CHARS + 1), palette)).toEqual({ ok: false, issue: { kind: "too-large" } });
	});

	it("takes `height` out of the option, clamped to 160–720, and leaves it to the frame without one", () => {
		expect(parsed({ height: 40, series: [{ type: "pie", data: [] }] }).height).toBe(160);
		expect(parsed({ height: 5000, series: [{ type: "pie", data: [] }] }).height).toBe(720);
		const chart = parsed({ series: [{ type: "pie", data: [] }] });
		expect(chart.height).toBeNull();
		expect(chart.option).not.toHaveProperty("height");
	});

	it("reads the chart's own height off a half-streamed fence, never a nested one or one in a string", () => {
		expect(peekHeight(`{"height": 420, "series": [{`)).toBe(420);
		expect(peekHeight(`{"dataZoom": [{"type": "slider", "height": 18}], "title": {"text": "} \\" {"}, "height": 40, "series"`)).toBe(160);
		expect(peekHeight(`{"dataZoom": [{"type": "slider", "height": 18}], "title": {"text": "\\"height\\": 300,"}, "series"`)).toBeNull();
		expect(peekHeight(`{"height": 42`)).toBeNull();
	});
});

describe("untrusted options (review 2572 B2)", () => {
	it("drops everything that could load, link or inject, and counts it", () => {
		const chart = parsed({
			backgroundColor: "url(https://evil.example/bg.png)",
			graphic: [{ type: "image", style: { image: "https://evil.example/x.png" } }, { type: "text", style: { text: "kept" } }],
			title: { text: "T", link: "https://evil.example", subtext: "s", sublink: "javascript:alert(1)" },
			toolbox: { feature: { saveAsImage: {}, dataView: {}, restore: {} } },
			tooltip: { extraCssText: "background:url(//evil.example)", backgroundColor: "red;background-image:x" },
			series: [{ type: "scatter", symbol: "image://https://evil.example/s.png", data: [[1, 2]], itemStyle: { color: "\\75 rl(//evil.example)" }, __proto__x: 1 }],
		});
		const json = JSON.stringify(chart.option);
		expect(json).not.toMatch(/evil\.example|javascript:|image:\/\/|extraCssText|saveAsImage|dataView|"link"|sublink/);
		expect(json).toContain("kept");
		expect(json).toContain("restore");
		expect(chart.dropped).toBeGreaterThanOrEqual(10);
	});

	it("keeps a plain web address as label text: it is only text", () => {
		expect(JSON.stringify(parsed({ title: { text: "see https://example.com" }, series: [{ type: "pie", data: [] }] }).option)).toContain("https://example.com");
	});

	it("escapes a tooltip template's own markup but keeps ECharts placeholders and line breaks", () => {
		expect(escapeTooltipTemplate(`<img src=x onerror=alert(1)>{b}<br/>{c}%`)).toBe("&lt;img src=x onerror=alert(1)&gt;{b}<br/>{c}%");
		const chart = parsed({ tooltip: { formatter: "<b>{b}</b>" }, series: [{ type: "pie", data: [] }] });
		expect((chart.option.tooltip as Record<string, unknown>).formatter).toBe("&lt;b&gt;{b}&lt;/b&gt;");
	});

	it("resolves colour tokens from the palette, with alpha, and drops unknown ones", () => {
		const chart = parsed({ series: [{ type: "bar", data: [1], itemStyle: { color: "$danger", borderColor: "$viz-2/0.5", shadowColor: "$nope" } }] });
		const style = (chart.option.series as Record<string, Record<string, unknown>>[])[0].itemStyle;
		expect(style).toEqual({ color: "rgb(255, 137, 135)", borderColor: "rgba(194, 163, 250, 0.5)" });
		expect(chart.dropped).toBe(1);
	});

	it("never takes the chat's scroll: inside zoom wants ⌃-wheel, roam only pans", () => {
		const chart = parsed({ dataZoom: [{ type: "inside" }, { type: "slider" }], series: [{ type: "graph", roam: true, data: [] }] });
		expect((chart.option.dataZoom as Record<string, unknown>[])[0]).toMatchObject({ zoomOnMouseWheel: "ctrl", moveOnMouseWheel: false });
		expect((chart.option.dataZoom as Record<string, unknown>[])[1]).not.toHaveProperty("zoomOnMouseWheel");
		expect((chart.option.series as Record<string, unknown>[])[0].roam).toBe("move");
	});
});

describe("the dev3 shell around an option", () => {
	it("adds aria, a confined tooltip in dev3 colours, the card surface and a paging legend", () => {
		const shell = shellOption({ legend: {}, series: [{ type: "line", data: [1] }] }, look);
		expect(shell.aria).toEqual({ enabled: true });
		expect(shell.backgroundColor).toBe("rgb(14, 19, 33)");
		expect(shell.legend).toEqual({ type: "scroll" });
		expect(shell.tooltip).toMatchObject({ confine: true, trigger: "axis", backgroundColor: "rgb(27, 33, 48)" });
		expect(shell.animation).toBe(true);
	});

	it("keeps the author's trigger and legend type, and puts dev3's tooltip chrome last", () => {
		const shell = shellOption({ legend: { type: "plain" }, tooltip: { trigger: "item", extraCssText: "x" }, series: [{ type: "line", data: [1] }] }, look);
		expect(shell.legend).toEqual({ type: "plain" });
		expect((shell.tooltip as Record<string, unknown>).trigger).toBe("item");
		expect((shell.tooltip as Record<string, unknown>).extraCssText).toMatch(/^border-radius: 8px/);
		expect(shellOption({ series: [{ type: "pie", data: [] }] }, look).tooltip).not.toHaveProperty("trigger");
	});

	it("turns motion off for reduced-motion users and scales every font with the chat text size", () => {
		const shell = shellOption({ title: { textStyle: { fontSize: 20 } }, series: [{ type: "pie", data: [], label: { fontSize: 10 } }] }, { ...look, scale: 1.25, reducedMotion: true });
		expect(shell.animation).toBe(false);
		expect((shell.title as { textStyle: { fontSize: number } }).textStyle.fontSize).toBe(25);
		expect((shell.series as { label: { fontSize: number } }[])[0].label.fontSize).toBe(12.5);
		expect((shell.tooltip as { textStyle: { fontSize: number } }).textStyle.fontSize).toBe(15);
		expect(((chartTheme({ ...look, scale: 1.25 }).textStyle as { fontSize: number }).fontSize)).toBe(15);
	});

	it("colours series from the viz ramp of the palette it is given, so a theme change recolours", () => {
		const light = { ...palette, "viz-1": "19 106 219" };
		expect((chartTheme(look).color as string[])[0]).toBe("rgb(139, 184, 250)");
		expect((chartTheme({ ...look, palette: light }).color as string[])[0]).toBe("rgb(19, 106, 219)");
	});
});

describe("labels on filled shapes", () => {
	it("gives inside funnel labels ink that reads on the palette, and keeps the author's colour", () => {
		const funnel = (label: Record<string, unknown>) => ({ series: [{ type: "funnel", label, data: [{ name: "a", value: 1 }] }] });
		const ink = (option: Record<string, unknown>, at: ChartLook = look) => ((shellOption(option, at).series as Record<string, Record<string, unknown>>[])[0].label as Record<string, unknown>).color;
		expect(ink(funnel({ position: "inside" }))).toBe("rgb(6, 9, 22)");
		const light = { ...look, palette: { ...palette, "viz-1": "19 106 219", surface: "255 255 255" } };
		expect(ink(funnel({ position: "inside" }), light)).toBe("rgb(255, 255, 255)");
		expect(ink(funnel({ position: "inside", color: "#123" }))).toBe("#123");
		expect(ink(funnel({ position: "left" }))).toBeUndefined();
		const theme = chartTheme(look) as Record<string, Record<string, Record<string, unknown>>>;
		expect(theme.graph.label).toEqual({ position: "right" });
		expect(theme.treemap.label.color).toBe("rgb(6, 9, 22)");
		expect(theme.boxplot.itemStyle.color).toBe("rgb(27, 33, 48)");
	});

	it("stops effects under reduced motion and never asks SVG for a line trail", () => {
		const option = { xAxis: {}, yAxis: {}, series: [{ type: "effectScatter", data: [[1, 1]] }, { type: "lines", coordinateSystem: "cartesian2d", effect: { show: true }, data: [] }] };
		const series = (at: ChartLook) => shellOption(option, at).series as Record<string, unknown>[];
		expect(series(look).map((item) => item.type)).toEqual(["effectScatter", "lines"]);
		expect(series(look)[1].effect).toEqual({ show: true, trailLength: 0 });
		const still = series({ ...look, reducedMotion: true });
		expect(still[0].type).toBe("scatter");
		expect(still[1].effect).toEqual({ show: false, trailLength: 0 });
	});
});

describe("the fitted grid", () => {
	it("fits a chart on axes to what it shows under the author's own sides, and leaves multi-grid and axis-free charts alone", () => {
		expect(fittedGrid({ xAxis: {}, yAxis: {}, series: [] })).toEqual({ left: 8, right: 16, top: 12, bottom: 8, outerBoundsMode: "same", outerBoundsContain: "all" });
		expect(fittedGrid({ title: { text: "T" }, legend: {}, yAxis: { name: "runs" }, xAxis: {}, dataZoom: [{ type: "slider" }], visualMap: { orient: "horizontal" }, series: [] })).toMatchObject({ top: 44, bottom: 136 });
		expect(fittedGrid({ legend: { top: 0 }, xAxis: {}, series: [] })).toMatchObject({ top: 40, bottom: 8 });
		expect(fittedGrid({ legend: { bottom: 0 }, xAxis: { name: "files" }, yAxis: {}, series: [] })).toMatchObject({ top: 12, bottom: 36, right: 16 });
		expect(fittedGrid({ title: { text: "T", subtext: "why" }, xAxis: {}, series: [] })).toMatchObject({ top: 64 });
		expect(fittedGrid({ grid: { top: 56 }, xAxis: {}, series: [] })).toEqual({ left: 8, right: 16, top: 56, bottom: 8, outerBoundsMode: "same", outerBoundsContain: "all" });
		expect(fittedGrid({ grid: [{ top: 4 }, { top: 200 }], xAxis: [{}, {}], series: [] })).toBeNull();
		expect(fittedGrid({ series: [{ type: "pie" }] })).toBeNull();
		expect(shellOption({ xAxis: {}, yAxis: {}, series: [{ type: "line", data: [1] }] }, look).grid).toMatchObject({ outerBoundsContain: "all" });
	});
});
