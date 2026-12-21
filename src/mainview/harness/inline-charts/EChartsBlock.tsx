import { useEffect, useMemo, useRef, useState } from "react";
import type { ECharts } from "echarts";
import { useT } from "../../i18n";
import { useReducedMotion } from "../../utils/useReducedMotion";
import { ChartFrame, ChartPending } from "./ChartFrame";
import { CHART_FONT, readChartPalette, readTextScale, useChartThemeKey } from "./chart-theme";
import { chartTheme, DEFAULT_CHART_HEIGHT, hasInsideZoom, parseEChartsFence, peekSeriesTypes, shellOption, type ChartIssue, type ChartLook } from "./echarts-option";

type EChartsModule = typeof import("echarts");

let library: Promise<EChartsModule> | null = null;

/** ECharts loads with the first chart and stays: one module, shared by every chart in every reply. */
export function loadECharts(): Promise<EChartsModule> {
	library ??= import("echarts").catch((err) => {
		library = null;
		throw err;
	});
	return library;
}

function issueText(t: ReturnType<typeof useT>, issue: ChartIssue | "load"): string {
	if (issue === "load") return t("harness.chartLoadFailed");
	if (issue.kind === "too-large") return t("harness.chartTooLarge");
	if (issue.kind === "unsupported") return t(issue.reason === "geo" ? "harness.chartNeedsGeo" : "harness.chartNeedsFunction");
	return `${t("harness.chartFailed")} (${issue.message})`;
}

/** A `"height": N` already streamed, so the placeholder can take the chart's own size. */
function peekHeight(code: string): number | undefined {
	const match = /"height"\s*:\s*(\d{2,4})\s*[,}\n]/.exec(code);
	return match ? Math.min(720, Math.max(160, Number(match[1]))) : undefined;
}

/**
 * One ```echarts fence: declarative JSON drawn by Apache ECharts in dev3's look. Nothing is drawn while the fence
 * streams; the placeholder takes the final height. Theme, palette and text size changes redraw it in place.
 */
export function EChartsBlock({ code, isIncomplete }: { code: string; isIncomplete: boolean }) {
	const t = useT();
	const themeKey = useChartThemeKey();
	const reducedMotion = useReducedMotion();
	const palette = useMemo(() => readChartPalette(), [themeKey]);
	const parsed = useMemo(() => (isIncomplete ? null : parseEChartsFence(code, palette)), [code, isIncomplete, palette]);
	const host = useRef<HTMLDivElement>(null);
	const [failure, setFailure] = useState<{ code: string; error: string } | null>(null);
	const [drawn, setDrawn] = useState(false);

	const option = parsed?.ok ? parsed.option : null;
	useEffect(() => {
		const element = host.current;
		if (!element || !option) return;
		let chart: ECharts | null = null;
		let scale = readTextScale(element);
		let cancelled = false;
		let frame = 0;
		const look = (): ChartLook => ({ palette, scale, reducedMotion, fontFamily: CHART_FONT });
		const mount = (echarts: EChartsModule) => {
			chart?.dispose();
			chart = echarts.init(element, chartTheme(look()), { renderer: "svg" });
			chart.setOption(shellOption(option, look()));
		};
		let resizeObserver: ResizeObserver | null = null;
		// ECharts' inside zoom stops every wheel over the plot before it checks for ⌃: only the ⌃-wheel (and a pinch) gets
		// through to it, so a plain wheel keeps scrolling the chat. See decisions/2026/12/21/inline-charts-in-harness-replies.md.
		const passWheel = (event: WheelEvent) => !event.ctrlKey && event.stopPropagation();
		const guardsWheel = hasInsideZoom(option);
		if (guardsWheel) element.addEventListener("wheel", passWheel, { capture: true });
		loadECharts()
			.then((echarts) => {
				if (cancelled) return;
				try {
					mount(echarts);
					setDrawn(true);
				} catch (err) {
					setFailure({ code, error: err instanceof Error ? err.message : String(err) });
					return;
				}
				resizeObserver = new ResizeObserver(() => {
					cancelAnimationFrame(frame);
					frame = requestAnimationFrame(() => {
						if (!chart || cancelled) return;
						const next = readTextScale(element);
						// The text size moved: fonts live in the theme, so draw again rather than only resize.
						if (next !== scale) {
							scale = next;
							mount(echarts);
						} else chart.resize();
					});
				});
				resizeObserver.observe(element);
			})
			.catch(() => !cancelled && setFailure({ code, error: "load" }));
		return () => {
			cancelled = true;
			cancelAnimationFrame(frame);
			resizeObserver?.disconnect();
			if (guardsWheel) element.removeEventListener("wheel", passWheel, { capture: true });
			chart?.dispose();
			chart = null;
		};
	}, [option, palette, reducedMotion, code]);

	const types = parsed?.ok ? parsed.types : peekSeriesTypes(code);
	const kind = types.length ? types.join(" · ") : null;
	const height = parsed?.ok ? parsed.height : (peekHeight(code) ?? DEFAULT_CHART_HEIGHT);
	const failed = failure && failure.code === code ? failure.error : null;

	if (parsed && !parsed.ok) {
		return <ChartFrame family="chart" language="echarts" kind={kind} code={code} sourceOpen note={issueText(t, parsed.issue)} />;
	}
	if (failed) {
		return <ChartFrame family="chart" language="echarts" kind={kind} code={code} sourceOpen note={failed === "load" ? issueText(t, "load") : `${t("harness.chartFailed")} (${failed})`} />;
	}
	const removed = parsed?.ok && parsed.dropped > 0 ? t.plural("harness.chartRemoved", parsed.dropped, { count: parsed.dropped }) : undefined;
	return (
		<ChartFrame family="chart" language="echarts" kind={kind} code={code} note={removed} busy={!drawn}>
			<div className="dev3-chart-body" style={{ ["--dev3-chart-h" as string]: height }}>
				{parsed?.ok ? (
					<>
						<div ref={host} className="dev3-chart-canvas" data-testid="harness-chart-canvas" />
						{!drawn && <div className="dev3-chart-overlay"><ChartPending label={t("harness.chartPending")} /></div>}
					</>
				) : (
					<ChartPending label={t("harness.chartPending")} height={height} />
				)}
			</div>
		</ChartFrame>
	);
}
