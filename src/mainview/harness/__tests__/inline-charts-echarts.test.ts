import { escapeTooltipTemplate, parseEChartsFence, type ChartPalette } from "../inline-charts/echarts-option";

const palette: ChartPalette = {
	"viz-1": "139 184 250", "viz-2": "194 163 250", "viz-3": "251 134 220", "viz-4": "231 169 42", "viz-5": "49 210 177", "viz-6": "250 153 115",
	accent: "68 150 255", success: "63 223 126", warning: "240 210 78", danger: "255 137 135",
	text: "215 212 206", "text-2": "180 176 168", "text-3": "172 167 159", muted: "120 128 140",
	border: "32 38 55", "border-2": "95 107 135", base: "6 9 22", surface: "14 19 33", "surface-2": "27 33 48", elevated: "21 27 43",
};

function parsed(source: unknown) {
	const result = parseEChartsFence(typeof source === "string" ? source : JSON.stringify(source), palette);
	if (!result.ok) throw new Error(`expected a chart, got ${JSON.stringify(result.issue)}`);
	return result;
}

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

	it("keeps a label template that starts with a dollar sign, still checked like any other", () => {
		const chart = parsed({
			tooltip: { formatter: "${c}<img src=x>" },
			yAxis: { axisLabel: { formatter: "${value}" } },
			series: [{ type: "bar", data: [8166], label: { show: true, formatter: "${c}" }, itemStyle: { color: "${c}" } }, { type: "bar", data: [1], label: { formatter: "$url(//evil.example)" } }],
		});
		expect(chart.option).toEqual({
			tooltip: { formatter: "${c}&lt;img src=x&gt;" },
			yAxis: { axisLabel: { formatter: "${value}" } },
			series: [{ type: "bar", data: [8166], label: { show: true, formatter: "${c}" }, itemStyle: {} }, { type: "bar", data: [1], label: {} }],
		});
		expect(chart.dropped).toBe(2);
	});

	it("keeps categories and names that start with a dollar sign in place, and still refuses code behind one", () => {
		const chart = parsed({
			title: { text: "$M by price", subtext: "$javascript:alert(1)" },
			xAxis: { data: ["Free", "$100", "$text"] },
			series: [
				{ type: "bar", name: "$M", data: [1, 2, 3], itemStyle: { color: "$100" } },
				{ type: "candlestick", name: "$image://https://evil.example/x.png", symbol: "$100", data: [], itemStyle: { color0: "$viz-1", borderColor0: "$nope" } },
			],
		});
		expect(chart.option).toEqual({
			title: { text: "$M by price" },
			xAxis: { data: ["Free", "$100", "$text"] },
			series: [
				{ type: "bar", name: "$M", data: [1, 2, 3], itemStyle: {} },
				{ type: "candlestick", data: [], itemStyle: { color0: expect.stringMatching(/^rgb\(/) } },
			],
		});
		expect(chart.dropped).toBe(5);
	});

	it("escapes a tooltip template's own markup but keeps ECharts placeholders and line breaks", () => {
		expect(escapeTooltipTemplate(`<img src=x onerror=alert(1)>{b}<br/>{c}%`)).toBe("&lt;img src=x onerror=alert(1)&gt;{b}<br/>{c}%");
		const chart = parsed({ tooltip: { formatter: "<b>{b}</b>" }, series: [{ type: "pie", data: [] }] });
		expect((chart.option.tooltip as Record<string, unknown>).formatter).toBe("&lt;b&gt;{b}&lt;/b&gt;");
	});
});

