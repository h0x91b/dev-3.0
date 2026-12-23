import { useMemo } from "react";
import { useT } from "../../i18n";
import { ChartFrame, ChartPending } from "./ChartFrame";
import { readChartPalette, readTextScale, useChartThemeKey } from "./chart-theme";
import { readChartView } from "./chart-view";
import { parseEChartsFence, peekHeight, peekSeriesTypes, type ChartIssue } from "./echarts-option";
import { openExpandedChart } from "./ExpandedChart";
import { useEChart } from "./useEChart";

function issueText(t: ReturnType<typeof useT>, issue: ChartIssue | "load"): string {
	if (issue === "load") return t("harness.chartLoadFailed");
	if (issue.kind === "too-large") return t("harness.chartTooLarge");
	if (issue.kind === "unsupported") return t(issue.reason === "geo" ? "harness.chartNeedsGeo" : "harness.chartNeedsFunction");
	return `${t("harness.chartFailed")} (${issue.message})`;
}

/**
 * One ```echarts fence: declarative JSON drawn by Apache ECharts in dev3's look. Nothing is drawn while the fence
 * streams; the placeholder takes the final height. Theme, palette and text size changes redraw it in place.
 */
export function EChartsBlock({ code, isIncomplete }: { code: string; isIncomplete: boolean }) {
	const t = useT();
	const themeKey = useChartThemeKey();
	const palette = useMemo(() => readChartPalette(), [themeKey]);
	const parsed = useMemo(() => (isIncomplete ? null : parseEChartsFence(code, palette)), [code, isIncomplete, palette]);
	const { host, chart, drawn, failed } = useEChart({ code, option: parsed?.ok ? parsed.option : null, palette });

	const types = parsed?.ok ? parsed.types : peekSeriesTypes(code);
	const kind = types.length ? types.join(" · ") : null;
	const height = parsed?.ok ? parsed.height : peekHeight(code);

	if (parsed && !parsed.ok) {
		return <ChartFrame family="chart" language="echarts" kind={kind} code={code} sourceOpen note={issueText(t, parsed.issue)} />;
	}
	if (failed) {
		return <ChartFrame family="chart" language="echarts" kind={kind} code={code} sourceOpen note={failed === "load" ? issueText(t, "load") : `${t("harness.chartFailed")} (${failed})`} />;
	}
	const expand = (trigger: HTMLElement) =>
		openExpandedChart({ code, kind, trigger, scale: host.current ? readTextScale(host.current) : 1, view: chart.current && readChartView(chart.current) });
	const removed = parsed?.ok && parsed.dropped > 0 ? t.plural("harness.chartRemoved", parsed.dropped, { count: parsed.dropped }) : undefined;
	return (
		<ChartFrame family="chart" language="echarts" kind={kind} code={code} note={removed} busy={!drawn} onExpand={drawn ? expand : undefined}>
			<div className="dev3-chart-body" data-sized={height === null ? undefined : ""} style={height === null ? undefined : { ["--dev3-chart-h" as string]: height }}>
				{parsed?.ok ? (
					<>
						<div ref={host} className="dev3-chart-canvas" data-testid="harness-chart-canvas" />
						{!drawn && <div className="dev3-chart-overlay"><ChartPending label={t("harness.chartPending")} /></div>}
					</>
				) : (
					<ChartPending label={t("harness.chartPending")} />
				)}
			</div>
		</ChartFrame>
	);
}
