import { useEffect, useRef, useState, type RefObject } from "react";
import type { ECharts } from "echarts";
import { useReducedMotion } from "../../utils/useReducedMotion";
import { CHART_FONT, readTextScale } from "./chart-theme";
import { applyChartView, readChartView, type ChartView } from "./chart-view";
import { chartTheme, hasInsideZoom, shellOption, type ChartLook, type ChartPalette } from "./echarts-option";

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

/** How a chart sits in the size its host has now. */
export interface ChartLayout {
	/** The text scale. */
	scale: number;
	/** Re-arranges the author's option for that size; `key` says which arrangement, so a new one redraws. */
	arrange?: (option: Record<string, unknown>) => Record<string, unknown>;
	key?: string;
}

const inlineLayout = (element: HTMLElement): ChartLayout => ({ scale: readTextScale(element) });
const layoutKey = (layout: ChartLayout) => `${layout.scale} ${layout.key ?? ""}`;

interface EChartInput {
	/** The fence: a failure belongs to the code it happened in. */
	code: string;
	option: Record<string, unknown> | null;
	palette: ChartPalette;
	/** The reply's own layout by default. Must be stable. */
	layoutOf?: (element: HTMLElement) => ChartLayout;
	/** What the reader had already changed, applied to the first drawing. */
	view?: ChartView | null;
}

/**
 * Draws one parsed option into `host` and keeps it live: a resize, a theme, a palette or a text size change redraws it
 * in place. The inline chart and its expanded copy both come from here.
 */
export function useEChart({ code, option, palette, layoutOf = inlineLayout, view = null }: EChartInput): {
	host: RefObject<HTMLDivElement | null>;
	chart: RefObject<ECharts | null>;
	drawn: boolean;
	failed: string | null;
} {
	const reducedMotion = useReducedMotion();
	const host = useRef<HTMLDivElement>(null);
	const live = useRef<ECharts | null>(null);
	/** The reader's hidden series and zoom, kept for the same fence through every redraw. */
	const kept = useRef({ code, view });
	const [failure, setFailure] = useState<{ code: string; error: string } | null>(null);
	const [drawn, setDrawn] = useState(false);

	useEffect(() => {
		const element = host.current;
		if (!element || !option) return;
		let layout = layoutOf(element);
		let cancelled = false;
		let frame = 0;
		const look = (): ChartLook => ({ palette, scale: layout.scale, reducedMotion, fontFamily: CHART_FONT });
		const release = () => {
			if (!live.current) return;
			kept.current = { code, view: readChartView(live.current) };
			live.current.dispose();
			live.current = null;
		};
		const mount = (echarts: EChartsModule) => {
			const redraw = live.current !== null;
			release();
			const chart = echarts.init(element, chartTheme(look()), { renderer: "svg" });
			live.current = chart;
			const full = shellOption(layout.arrange?.(option) ?? option, look());
			// A redraw at another text size is not an entrance: only the first drawing animates in.
			chart.setOption(redraw ? { ...full, animation: false } : full);
			if (kept.current.code === code && kept.current.view) applyChartView(chart, kept.current.view);
			if (redraw) chart.setOption({ animation: full.animation !== false });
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
						if (!live.current || cancelled) return;
						const next = layoutOf(element);
						// Another text size or arrangement: fonts live in the theme, so draw again rather than only resize.
						if (layoutKey(next) !== layoutKey(layout)) {
							layout = next;
							mount(echarts);
						} else live.current.resize();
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
			release();
		};
	}, [option, palette, reducedMotion, code, layoutOf]);

	return { host, chart: live, drawn, failed: failure && failure.code === code ? failure.error : null };
}
