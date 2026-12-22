import { useEffect, useMemo, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useT } from "../../i18n";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { HarnessIcon } from "../HarnessIcon";
import { ChartBoundary } from "./ChartFrame";
import { readChartPalette, useChartThemeKey } from "./chart-theme";
import type { ChartView } from "./chart-view";
import { parseEChartsFence } from "./echarts-option";
import { findExpandTrigger } from "./expand-triggers";
import { expandedLayout } from "./expanded-layout";
import { useEChart } from "./useEChart";

interface ExpandInput {
	code: string;
	/** The series types its header names. */
	kind: string | null;
	trigger: HTMLElement;
	/** The chat's text scale: the overlay sits outside the conversation that sets it. */
	scale: number;
	/** What the reader had hidden or zoomed in the reply, carried over. */
	view: ChartView | null;
}

interface ExpandedState extends ExpandInput {
	/** The conversation it came from (`data-conversation`): leaving that chat closes it. */
	conversation: HTMLElement | null;
	opened: number;
}

// One expanded chart app-wide, held outside the reply: a live row turning into its stored one keeps it open.
let current: ExpandedState | null = null;
let opened = 0;
const listeners = new Set<() => void>();

function set(next: ExpandedState | null): void {
	if (next === current) return;
	current = next;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function openExpandedChart(input: ExpandInput): void {
	set({ ...input, conversation: input.trigger.closest<HTMLElement>("[data-conversation]"), opened: ++opened });
}

export function closeExpandedChart(): void {
	set(null);
}

/** A conversation going away (another chat tab, another task) takes its expanded chart with it. */
export function closeExpandedChartOf(conversation: string): void {
	if (current?.conversation?.dataset.conversation === conversation) closeExpandedChart();
}

/** Mounted once, in App: renders the expanded chart, if any. */
export function ExpandedChartHost() {
	const state = useSyncExternalStore(subscribe, () => current);
	return state && <ExpandedChart key={state.opened} {...state} />;
}

function close({ trigger, conversation, code }: ExpandedState): void {
	closeExpandedChart();
	// After the trap lets go: the same chart's button, wherever its row is now, else the message box.
	requestAnimationFrame(() => {
		const again = trigger.isConnected ? trigger : conversation?.isConnected ? (findExpandTrigger(conversation, code) ?? conversation.querySelector("textarea")) : null;
		again?.focus({ preventScroll: true });
	});
}

function ExpandedChart(state: ExpandedState) {
	const t = useT();
	// WebKit does not focus a clicked button, so the trap's own "what was focused" is not the chart: `close` knows.
	const trapRef = useFocusTrap<HTMLDivElement>({ shouldRestoreFocus: () => false });
	const dismiss = () => close(state);
	useEscapeKey(dismiss);
	// WKWebView paints a terminal's canvas above the DOM: hidden while this covers it (index.css).
	useEffect(() => {
		document.documentElement.setAttribute("data-chart-expanded", "open");
		return () => document.documentElement.removeAttribute("data-chart-expanded");
	}, []);
	const label = state.kind ? t("harness.chartFigure", { kind: state.kind }) : t("harness.chartName");
	const message = <p className="m-auto p-6 text-center text-sm text-fg-2 text-pretty" role="status">{t("harness.chartExpandFailed")}</p>;

	return createPortal(
		<div
			ref={trapRef}
			role="dialog"
			aria-modal="true"
			aria-label={label}
			tabIndex={-1}
			data-full-window=""
			className="dev3-ui dev3-chart-expanded fixed inset-0 z-[100] flex flex-col bg-raised outline-none"
			data-testid="harness-chart-expanded"
		>
			<header className="flex shrink-0 items-center gap-2 border-b border-edge py-1.5 pe-2 ps-4">
				<h2 className="me-auto min-w-0 truncate text-sm font-semibold text-fg">
					{t("harness.chartName")}
					{state.kind && <span className="ms-2 font-normal text-fg-2" translate="no">{state.kind}</span>}
				</h2>
				<button
					type="button"
					onClick={dismiss}
					tabIndex={0}
					aria-label={t("harness.chartExpandedClose")}
					title={t("harness.chartExpandedClose")}
					className="ghost relative flex size-8 shrink-0 items-center justify-center rounded-lg p-0 text-fg-2 after:absolute after:-inset-[7px] after:content-[''] hover:text-fg"
					data-testid="harness-chart-expanded-close"
				>
					<HarnessIcon name="x" className="size-4" />
				</button>
			</header>
			<div className="relative flex min-h-0 flex-1" style={{ ["--dev3-text-scale" as string]: state.scale } as CSSProperties}>
				<ChartBoundary fallback={message} resetKey={state.code}>
					<ExpandedCanvas code={state.code} view={state.view} failure={message} />
				</ChartBoundary>
			</div>
		</div>,
		document.body,
	);
}

function ExpandedCanvas({ code, view, failure }: { code: string; view: ChartView | null; failure: ReactNode }) {
	const themeKey = useChartThemeKey();
	const palette = useMemo(() => readChartPalette(), [themeKey]);
	const option = useMemo(() => {
		const parsed = parseEChartsFence(code, palette);
		return parsed.ok ? parsed.option : null;
	}, [code, palette]);
	const { host, failed } = useEChart({ code, option, palette, view, layoutOf: expandedLayout });
	if (!option || failed) return failure;
	return <div ref={host} className="dev3-chart-expanded-canvas" data-testid="harness-chart-expanded-canvas" />;
}
