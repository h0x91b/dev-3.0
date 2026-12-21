import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n";
import { ChartFrame, ChartPending } from "./ChartFrame";
import { CHART_FONT, readChartPalette, readTextScale, useChartThemeKey } from "./chart-theme";
import { mermaidConfig } from "./mermaid-config";
import { renderMermaid, type MermaidRenderResult } from "./mermaid-host";
import { MAX_MERMAID_SOURCE_CHARS, prepareMermaidSource } from "./mermaid-source";
import { sanitizeMermaidSvg } from "./mermaid-svg";

interface Drawn {
	result: MermaidRenderResult;
	/** The id Mermaid drew under; each placement swaps it for its own, so two copies never share ids. */
	renderId: string;
}

// The same fence drawn again (the streamed reply becoming the stored one, a reload of the view, a theme flip back)
// comes from here at once, so it never waits, flashes or shifts the conversation.
const CACHE_LIMIT = 64;
const drawings = new Map<string, Promise<Drawn>>();
const settled = new Map<string, Drawn>();
let renderCount = 0;
let placementCount = 0;

function remember(key: string, drawn: Drawn): void {
	settled.delete(key);
	settled.set(key, drawn);
	while (settled.size > CACHE_LIMIT) {
		const oldest = settled.keys().next().value as string;
		settled.delete(oldest);
		drawings.delete(oldest);
	}
}

function draw(key: string, source: string, config: Record<string, unknown>): Promise<Drawn> {
	let drawing = drawings.get(key);
	if (!drawing) {
		// Ends in a letter, so no id is the prefix of another (`dm1z` vs `dm12z`).
		const renderId = `dm${++renderCount}z`;
		drawing = renderMermaid(renderId, source, config).then((result) => {
			const drawn = { result, renderId };
			remember(key, drawn);
			return drawn;
		});
		drawings.set(key, drawing);
	}
	return drawing;
}

/** The chat column's width in diagram pixels, rounded, for Gantt: the one diagram that sizes itself to its box. */
function ganttWidthFor(element: HTMLElement | null): number {
	if (!element) return 760;
	const width = element.clientWidth / readTextScale(element);
	return Math.min(1200, Math.max(480, Math.round(width / 40) * 40));
}

/**
 * One ```mermaid fence: drawn by Mermaid in an isolated frame (`mermaid-host.ts`), cleaned (`mermaid-svg.ts`) and
 * placed here. While the fence streams it holds a placeholder; a theme or palette change redraws it while the
 * previous drawing stays up, so nothing jumps.
 */
export function MermaidBlock({ code, isIncomplete }: { code: string; isIncomplete: boolean }) {
	const t = useT();
	const themeKey = useChartThemeKey();
	const prepared = useMemo(() => prepareMermaidSource(code), [code]);
	const label = prepared.kind ? t("harness.diagramFigure", { kind: prepared.kind }) : t("harness.diagramName");
	const frameRef = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLDivElement>(null);
	const [ganttWidth, setGanttWidth] = useState<number | null>(null);
	const tooLarge = code.length > MAX_MERMAID_SOURCE_CHARS;
	const ready = !isIncomplete && !tooLarge && prepared.source.length > 0;
	const isGantt = prepared.kind === "gantt";

	useLayoutEffect(() => {
		if (ready && isGantt && ganttWidth === null) setGanttWidth(ganttWidthFor(frameRef.current));
	}, [ready, isGantt, ganttWidth]);

	const key = ready && (!isGantt || ganttWidth !== null) ? `${themeKey}|${isGantt ? ganttWidth : 0}|${prepared.source}` : null;
	const [shown, setShown] = useState<Drawn | null>(() => (key ? (settled.get(key) ?? null) : null));
	const cached = key ? settled.get(key) : undefined;
	const current = cached ?? shown;

	useEffect(() => {
		if (!key || settled.has(key)) return;
		let live = true;
		const config = mermaidConfig(readChartPalette(), CHART_FONT, ganttWidth ?? 760, prepared.kind);
		void draw(key, prepared.source, config).then((drawn) => live && setShown(drawn));
		return () => {
			live = false;
		};
	}, [key]);

	// Each placement gets its own ids, then the cleaned nodes are imported: the markup is never re-serialized.
	const [size, setSize] = useState<{ width: number; height: number } | null>(null);
	useLayoutEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || !current?.result.ok) return;
		const placementId = `${current.renderId}p${++placementCount}z`;
		const safe = sanitizeMermaidSvg(current.result.svg.split(current.renderId).join(placementId), placementId);
		if (!safe) return;
		const svg = document.importNode(safe.svg, true);
		// role="img" needs a name: Mermaid gives one only for an accTitle, so the frame's own label stands in.
		const titled = svg.getAttribute("aria-labelledby")?.split(/\s+/).some((id) => svg.querySelector(`[id="${CSS.escape(id)}"]`));
		if (!titled) svg.setAttribute("aria-label", label);
		canvas.replaceChildren(svg);
		setSize((previous) => (previous && previous.width === safe.width && previous.height === safe.height ? previous : { width: safe.width, height: safe.height }));
	}, [current, label]);

	// A diagram wider than the reply scrolls in its frame; WebKit only lets the keyboard scroll a focusable region.
	const [scrolls, setScrolls] = useState(false);
	useLayoutEffect(() => {
		const body = frameRef.current;
		if (!body || !size) return;
		const measure = () => setScrolls(body.scrollWidth > body.clientWidth + 1);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(body);
		return () => observer.disconnect();
	}, [size]);

	if (tooLarge) return <ChartFrame family="diagram" language="mermaid" kind={prepared.kind} code={code} sourceOpen note={t("harness.chartTooLarge")} />;
	if (current && !current.result.ok) {
		return <ChartFrame family="diagram" language="mermaid" kind={prepared.kind} code={code} sourceOpen note={`${t("harness.diagramFailed")} ${current.result.error.split("\n")[0]}`} />;
	}
	const drawn = current?.result.ok === true;
	return (
		<ChartFrame family="diagram" language="mermaid" kind={prepared.kind} code={code} busy={!drawn}>
			<div
				ref={frameRef}
				className="dev3-diagram-body"
				data-testid="harness-diagram-body"
				{...(scrolls && { tabIndex: 0, role: "region", "aria-label": label })}
			>
				<div
					ref={canvasRef}
					className="dev3-diagram-canvas"
					data-testid="harness-diagram-canvas"
					hidden={!drawn}
					style={size ? { ["--dev3-diagram-w" as string]: size.width, ["--dev3-diagram-h" as string]: size.height } : undefined}
				/>
				{!drawn && <ChartPending label={t("harness.diagramPending")} />}
			</div>
		</ChartFrame>
	);
}
