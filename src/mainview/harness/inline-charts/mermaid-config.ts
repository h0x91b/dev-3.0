import type { ChartPalette } from "./echarts-option";
import { luminance, mixTriplets, tripletColor } from "./chart-theme";

/** Diagram text at the chat's default size; the frame scales the drawing with the chat text size. */
export const DIAGRAM_FONT_PX = 14;

const DIAGRAM_SECTIONS = [
	"flowchart", "sequence", "gantt", "journey", "timeline", "class", "state", "er", "pie", "quadrantChart", "xyChart", "requirement",
	"mindmap", "gitGraph", "c4", "sankey", "packet", "block", "architecture", "radar", "kanban", "treemap", "venn", "wardley", "ishikawa",
	"cynefin", "railroad", "treeView", "eventmodeling", "swimlane",
];

/**
 * dev3's look for Mermaid: the `base` theme fed from the app's tokens, so nodes, edges, clusters, notes, actors,
 * Gantt bars and every categorical scale follow dark, light and beige. Mermaid needs opaque colours to derive
 * its own shades, so tints are mixed here rather than written with alpha.
 */
export function mermaidConfig(palette: ChartPalette, fontFamily: string, ganttWidth: number, kind: string | null = null): Record<string, unknown> {
	const p = (name: string) => palette[name] ?? "128 128 128";
	const c = (name: string) => tripletColor(p(name));
	const mix = (to: string, amount: number, from = "surface") => mixTriplets(p(from), p(to), amount);
	const dark = luminance(p("surface")) < 0.2;
	const viz = [1, 2, 3, 4, 5, 6].map((n) => `viz-${n}`);
	// Ink on a full-strength viz fill: the dark ramp is light, the light ramp is dark.
	const onViz = dark ? c("base") : "rgb(255, 255, 255)";
	// The muted scale suits section bands (timeline, journey, kanban); radar curves are data and want the full ramp.
	const scale = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`cScale${i}`, kind === "radar" ? c(viz[i % 6]) : mix(viz[i % 6], i < 6 ? 0.3 : 0.18)]));
	const scaleLabels = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`cScaleLabel${i}`, c("text")]));
	const pies = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`pie${i + 1}`, i < 6 ? c(viz[i]) : mix(viz[i % 6], 0.55)]));
	const gits = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`git${i}`, c(viz[i % 6])]));
	const gitLabels = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`gitBranchLabel${i}`, onViz]));
	const gitInv = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`gitInv${i}`, c("surface")]));
	const fills = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`fillType${i}`, mix(viz[i % 6], 0.2)]));
	const venn = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`venn${i + 1}`, c(viz[i % 6])]));
	const nodeFill = mix("accent", 0.12);
	const nodeBorder = mixTriplets(p("border-2"), p("accent"), 0.45);
	const themeVariables = {
		darkMode: dark,
		fontFamily,
		fontSize: `${DIAGRAM_FONT_PX}px`,
		background: c("surface"),
		primaryColor: nodeFill,
		primaryTextColor: c("text"),
		primaryBorderColor: nodeBorder,
		secondaryColor: mix("viz-2", 0.14),
		secondaryTextColor: c("text"),
		secondaryBorderColor: mixTriplets(p("border-2"), p("viz-2"), 0.4),
		tertiaryColor: c("elevated"),
		tertiaryTextColor: c("text"),
		tertiaryBorderColor: c("border"),
		mainBkg: nodeFill,
		nodeBkg: nodeFill,
		nodeBorder,
		nodeTextColor: c("text"),
		textColor: c("text"),
		titleColor: c("text"),
		lineColor: c("text-3"),
		arrowheadColor: c("text-3"),
		defaultLinkColor: c("text-3"),
		border2: c("border"),
		clusterBkg: mix("elevated", 0.6),
		clusterBorder: c("border-2"),
		edgeLabelBackground: c("surface"),
		noteBkgColor: mix("warning", 0.16),
		noteTextColor: c("text"),
		noteBorderColor: mixTriplets(p("border"), p("warning"), 0.55),
		errorBkgColor: mix("danger", 0.2),
		errorTextColor: c("text"),
		// Sequence
		actorBkg: nodeFill,
		actorBorder: nodeBorder,
		actorTextColor: c("text"),
		actorLineColor: c("border-2"),
		signalColor: c("text-3"),
		signalTextColor: c("text"),
		labelBoxBkgColor: c("elevated"),
		labelBoxBorderColor: c("border-2"),
		labelTextColor: c("text"),
		loopTextColor: c("text-2"),
		activationBkgColor: mix("accent", 0.24),
		activationBorderColor: nodeBorder,
		sequenceNumberColor: c("surface"),
		// Gantt
		sectionBkgColor: mix("accent", 0.06),
		altSectionBkgColor: c("surface"),
		sectionBkgColor2: mix("viz-2", 0.06),
		excludeBkgColor: mix("border", 0.5),
		taskBkgColor: mix("accent", 0.34),
		taskBorderColor: c("accent"),
		activeTaskBkgColor: mix("accent", 0.55),
		activeTaskBorderColor: c("accent"),
		doneTaskBkgColor: mix("muted", 0.28),
		doneTaskBorderColor: c("muted"),
		critBkgColor: mix("danger", 0.34),
		critBorderColor: c("danger"),
		todayLineColor: c("danger"),
		vertLineColor: c("warning"),
		gridColor: c("border"),
		taskTextColor: c("text"),
		taskTextOutsideColor: c("text"),
		taskTextLightColor: c("text"),
		taskTextDarkColor: c("text"),
		taskTextClickableColor: c("accent"),
		// State, class, ER, requirement
		stateBkg: nodeFill,
		stateLabelColor: c("text"),
		labelBackgroundColor: c("surface"),
		compositeBackground: c("surface"),
		compositeTitleBackground: c("elevated"),
		compositeBorder: c("border-2"),
		altBackground: c("elevated"),
		transitionColor: c("text-3"),
		transitionLabelColor: c("text-2"),
		specialStateColor: c("text-2"),
		innerEndBackground: c("text"),
		classText: c("text"),
		rowOdd: c("surface"),
		rowEven: mix("elevated", 0.7),
		attributeBackgroundColorOdd: c("surface"),
		attributeBackgroundColorEven: mix("elevated", 0.7),
		requirementBackground: nodeFill,
		requirementBorderColor: nodeBorder,
		requirementTextColor: c("text"),
		relationColor: c("text-3"),
		relationLabelBackground: c("surface"),
		relationLabelColor: c("text-2"),
		personBkg: nodeFill,
		personBorder: nodeBorder,
		// Categorical scales: mindmap, timeline, journey, kanban, radar, packet
		...scale,
		...scaleLabels,
		scaleLabelColor: c("text"),
		...fills,
		// Pie
		...pies,
		pieStrokeColor: c("surface"),
		pieStrokeWidth: "2px",
		pieOuterStrokeColor: c("border"),
		pieOuterStrokeWidth: "1px",
		pieOpacity: "1",
		pieTitleTextColor: c("text"),
		pieSectionTextColor: onViz,
		pieLegendTextColor: c("text-2"),
		// Git
		...gits,
		...gitLabels,
		...gitInv,
		commitLabelColor: c("text-2"),
		commitLabelBackground: c("elevated"),
		tagLabelColor: c("text"),
		tagLabelBackground: c("elevated"),
		tagLabelBorder: c("border-2"),
		// Quadrant
		quadrant1Fill: mix("viz-1", 0.14),
		quadrant2Fill: mix("viz-2", 0.14),
		quadrant3Fill: mix("viz-5", 0.12),
		quadrant4Fill: mix("viz-4", 0.12),
		quadrant1TextFill: c("text"),
		quadrant2TextFill: c("text"),
		quadrant3TextFill: c("text"),
		quadrant4TextFill: c("text"),
		quadrantPointFill: c("accent"),
		quadrantPointTextFill: c("text"),
		quadrantXAxisTextFill: c("text-2"),
		quadrantYAxisTextFill: c("text-2"),
		quadrantInternalBorderStrokeFill: c("border"),
		quadrantExternalBorderStrokeFill: c("border-2"),
		quadrantTitleFill: c("text"),
		// Architecture, Venn
		archEdgeColor: c("text-3"),
		archEdgeArrowColor: c("text-3"),
		archGroupBorderColor: c("border-2"),
		...venn,
		vennTitleTextColor: c("text"),
		vennSetTextColor: c("text"),
		xyChart: {
			backgroundColor: c("surface"),
			titleColor: c("text"),
			xAxisLabelColor: c("text-2"),
			xAxisTitleColor: c("text-2"),
			xAxisTickColor: c("border"),
			xAxisLineColor: c("border"),
			yAxisLabelColor: c("text-2"),
			yAxisTitleColor: c("text-2"),
			yAxisTickColor: c("border"),
			yAxisLineColor: c("border"),
			plotColorPalette: viz.map(c).join(", "),
		},
		radar: { axisColor: c("border-2"), graticuleColor: c("border"), legendBoxSize: 12, curveOpacity: 0.35, curveStrokeWidth: 2 },
	};
	const sections = Object.fromEntries(DIAGRAM_SECTIONS.map((name) => [name, { useMaxWidth: false }]));
	return {
		startOnLoad: false,
		securityLevel: "strict",
		suppressErrorRendering: true,
		theme: "base",
		look: "classic",
		htmlLabels: true,
		fontFamily,
		maxTextSize: 50_000,
		maxEdges: 800,
		...sections,
		flowchart: { useMaxWidth: false, htmlLabels: true, curve: "basis", padding: 12, nodeSpacing: 44, rankSpacing: 52 },
		// Mermaid sets sequence text at 16px; the chat's diagram basis is 14px, like every other kind.
		sequence: { useMaxWidth: false, wrap: true, mirrorActors: false, boxMargin: 8, noteMargin: 10, messageMargin: 36, actorFontSize: DIAGRAM_FONT_PX, messageFontSize: DIAGRAM_FONT_PX, noteFontSize: DIAGRAM_FONT_PX - 1 },
		gantt: { useMaxWidth: false, useWidth: ganttWidth, axisFormat: "%b %-d", fontSize: 12, sectionFontSize: 12, barHeight: 22, barGap: 6, topPadding: 44, leftPadding: 96, gridLineStartPadding: 32 },
		themeVariables,
	};
}
