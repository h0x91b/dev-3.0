import type { CustomRenderer, CustomRendererProps } from "streamdown";
import { ChartBoundary, ChartFrame } from "./ChartFrame";
import { EChartsBlock } from "./EChartsBlock";
import { ECHARTS_LANGUAGE, MERMAID_LANGUAGE } from "./language";
import { MermaidBlock } from "./MermaidBlock";
import "./inline-charts.css";

// Streamdown hands the fence over with its closing newline; Copy and Source show it as written, like a code frame.
const fenceSource = (code: string) => code.replace(/\n$/, "");

function MermaidFence({ code: raw, isIncomplete }: CustomRendererProps) {
	const code = fenceSource(raw);
	const fallback = <ChartFrame family="diagram" language={MERMAID_LANGUAGE} kind={null} code={code} sourceOpen />;
	return (
		<ChartBoundary fallback={fallback} resetKey={code}>
			<MermaidBlock code={code} isIncomplete={isIncomplete} />
		</ChartBoundary>
	);
}

function EChartsFence({ code: raw, isIncomplete }: CustomRendererProps) {
	const code = fenceSource(raw);
	const fallback = <ChartFrame family="chart" language={ECHARTS_LANGUAGE} kind={null} code={code} sourceOpen />;
	return (
		<ChartBoundary fallback={fallback} resetKey={code}>
			<EChartsBlock code={code} isIncomplete={isIncomplete} />
		</ChartBoundary>
	);
}

/** ```mermaid and ```echarts in a harness reply: drawn inline, each isolated in its own frame and error boundary. */
export const CHART_RENDERERS: CustomRenderer[] = [
	{ language: MERMAID_LANGUAGE, component: MermaidFence },
	{ language: ECHARTS_LANGUAGE, component: EChartsFence },
];
