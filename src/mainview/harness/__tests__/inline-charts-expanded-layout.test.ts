import * as echarts from "echarts";
import { applyChartView, readChartView } from "../inline-charts/chart-view";
import { expandedLayout, narrowOption } from "../inline-charts/expanded-layout";

const host = (width: number, height: number) => {
	const element = document.createElement("div");
	Object.defineProperties(element, { clientWidth: { value: width }, clientHeight: { value: height } });
	return element;
};
const pie = (extra: Record<string, unknown> = {}) => ({
	legend: { type: "scroll", bottom: 0, top: 4 },
	series: [{ type: "pie", radius: ["38%", "68%"], center: ["50%", "41%"], label: { formatter: "{b}" }, data: Array.from({ length: 12 }, (_, i) => ({ name: `n${i}`, value: i + 1 })), ...extra }],
});

describe("the expanded chart's layout", () => {
	it("grows text slower than the drawing, never below the chat's size or past 1.4", () => {
		expect(expandedLayout(host(1256, 651)).scale).toBe(1.15);
		expect(expandedLayout(host(2536, 1371)).scale).toBe(1.4);
		expect(expandedLayout(host(700, 300)).scale).toBe(1);
	});

	it("re-arranges only a tall narrow window", () => {
		expect(expandedLayout(host(1256, 651)).arrange).toBeUndefined();
		expect(expandedLayout(host(500, 300)).arrange).toBeUndefined();
		expect(expandedLayout(host(366, 775))).toMatchObject({ key: "366x775", arrange: expect.any(Function) });
	});

	it("moves a pie's names into a list under it, keeping its ring and the percentages", () => {
		const option = narrowOption(pie(), 366, 775, 1);
		const [series] = option.series as Record<string, unknown>[];
		const [inner, outer] = series.radius as [number, number];
		expect(option.legend).toMatchObject({ orient: "vertical", bottom: 0, height: 288 });
		expect(option.legend).not.toHaveProperty("top");
		expect(series.label).toEqual({ formatter: "{d}%" });
		expect(inner / outer).toBeCloseTo(38 / 68, 1);
		expect(outer).toBeLessThan(366 / 2 - 60);
		expect(((series.center as [string, number])[1]) + outer).toBeLessThan(775 - 288);
	});

	it("leaves a pie alone when its labels are inside or off, or when it is not the only series", () => {
		for (const option of [pie({ label: { position: "inside" } }), pie({ label: { show: false } }), { series: [...pie().series, ...pie().series] }]) {
			expect(narrowOption(option, 366, 775, 1)).toBe(option);
		}
	});

	it("wraps category names between words, and never over the author's own formatter", () => {
		const wrapped = narrowOption({ yAxis: { type: "category", data: [] }, series: [{ type: "bar" }] }, 366, 775, 1);
		const { formatter } = (wrapped.yAxis as { axisLabel: { formatter: (name: string) => string } }).axisLabel;
		expect(formatter("Производительность и оптимизация памяти")).toBe("Производительность и\nоптимизация памяти");
		const own = { type: "category", axisLabel: { formatter: "{value}!" } };
		expect(narrowOption({ yAxis: own, series: [] }, 366, 775, 1).yAxis).toBe(own);
	});
});

it("carries hidden slices and the zoom from one real chart to another", () => {
	const option = { animation: false, legend: {}, dataZoom: [{ type: "inside" }], xAxis: { type: "category", data: ["a", "b", "c", "d"] }, yAxis: {}, series: [{ name: "one", type: "line", data: [1, 2, 3, 4] }, { name: "two", type: "line", data: [4, 3, 2, 1] }] };
	const make = () => {
		const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width: 400, height: 300 });
		chart.setOption(option);
		return chart;
	};
	const from = make();
	from.dispatchAction({ type: "legendUnSelect", name: "two" });
	from.dispatchAction({ type: "dataZoom", start: 25, end: 75 });
	const to = make();
	applyChartView(to, readChartView(from));
	expect(readChartView(to)).toEqual({ legends: [{ selected: expect.objectContaining({ two: false }) }], zooms: [{ start: 25, end: 75 }] });
	from.dispose();
	to.dispose();
});
