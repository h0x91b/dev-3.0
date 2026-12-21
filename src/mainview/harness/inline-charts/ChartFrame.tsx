import { Component, useId, useState, type ErrorInfo, type ReactNode } from "react";
import { CodeBlock } from "streamdown";
import { useT } from "../../i18n";
import { ReplyCodeCopy } from "../../components/pr-review/reply-blocks";

export type ChartFamily = "diagram" | "chart";

interface ChartFrameProps {
	family: ChartFamily;
	/** The fence language (`mermaid`, `echarts`): Copy names it, the source view highlights it. */
	language: string;
	/** What it draws (`flowchart`, `line · bar`), when known. */
	kind: string | null;
	code: string;
	/** A note above the drawing: a failure, or what was removed. */
	note?: ReactNode;
	/** The source replaces nothing: it opens under the drawing. Failures show it open and without a toggle. */
	sourceOpen?: boolean;
	busy?: boolean;
	children?: ReactNode;
}

/**
 * The frame of a diagram or chart in a reply: the code frame's header (what it is, Source, Copy) over the drawing.
 * The header is skipped by reply quoting, like the code frame's.
 */
export function ChartFrame({ family, language, kind, code, note, sourceOpen, busy, children }: ChartFrameProps) {
	const t = useT();
	const [showSource, setShowSource] = useState(false);
	const sourceId = useId();
	const name = t(family === "diagram" ? "harness.diagramName" : "harness.chartName");
	const forced = sourceOpen === true;
	const open = forced || showSource;
	return (
		<figure
			className="dev3-reply-code dev3-chart"
			data-testid={family === "diagram" ? "harness-diagram" : "harness-chart"}
			data-family={family}
			data-kind={kind ?? undefined}
			aria-label={kind ? t(family === "diagram" ? "harness.diagramFigure" : "harness.chartFigure", { kind }) : name}
			aria-busy={busy || undefined}
		>
			<div className="dev3-ui dev3-reply-code-head" data-quote-skip="">
				<span className="dev3-reply-code-lang dev3-chart-kind">
					<span>{name}</span>
					{kind && <span className="dev3-chart-kind-detail" translate="no">{kind}</span>}
				</span>
				{!forced && (
					<button
						type="button"
						className="dev3-reply-code-copy dev3-chart-source-toggle"
						aria-pressed={showSource}
						aria-controls={showSource ? sourceId : undefined}
						aria-label={t("harness.chartSourceAria")}
						onClick={() => setShowSource((value) => !value)}
						data-testid="harness-chart-source-toggle"
					>
						<span className="dev3-reply-code-icon" aria-hidden="true">
							<svg viewBox="0 0 16 16" data-icon="source"><path d="M6 4.5 2.5 8 6 11.5M10 4.5 13.5 8 10 11.5" /></svg>
						</span>
						<span>{t("harness.chartSource")}</span>
					</button>
				)}
				<ReplyCodeCopy code={code} language={language} />
			</div>
			{note && <p className="dev3-chart-note" data-quote-skip="">{note}</p>}
			{children}
			{open && (
				<div id={sourceId} className="dev3-chart-source" data-testid="harness-chart-source">
					<CodeBlock code={code} language={language === "echarts" ? "json" : language} lineNumbers={false} />
				</div>
			)}
		</figure>
	);
}

/** The placeholder a chart holds while its fence streams or its library loads: the size it will take, so nothing jumps. */
export function ChartPending({ label, height }: { label: string; height?: number }) {
	return (
		<div className="dev3-chart-pending" style={height ? { ["--dev3-chart-h" as string]: height } : undefined} data-testid="harness-chart-pending" data-sized={height ? "" : undefined}>
			<span role="status">{label}</span>
		</div>
	);
}

/**
 * One chart's crash stays in its frame: the reply, and every other chart in it, keep drawing. The fallback is the
 * fence's source with Copy.
 */
export class ChartBoundary extends Component<{ fallback: ReactNode; children: ReactNode; resetKey: string }, { failed: boolean; key: string }> {
	state = { failed: false, key: this.props.resetKey };

	static getDerivedStateFromError(): Partial<{ failed: boolean }> {
		return { failed: true };
	}

	static getDerivedStateFromProps(props: { resetKey: string }, state: { failed: boolean; key: string }) {
		return props.resetKey === state.key ? null : { failed: false, key: props.resetKey };
	}

	componentDidCatch(error: Error, info: ErrorInfo): void {
		console.warn("[harness] an inline chart failed to render", error, info.componentStack);
	}

	render(): ReactNode {
		return this.state.failed ? this.props.fallback : this.props.children;
	}
}
