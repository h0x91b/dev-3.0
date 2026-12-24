/**
 * The `dev3-charts` skill: how to draw a ```mermaid diagram or an ```echarts chart inline in a reply of dev3's own
 * harness (never `~/.agents/skills`: terminal agents would print the fence raw). The renderer is
 * `src/mainview/harness/inline-charts/`; a test runs every example below through it and fails on anything it drops.
 */

export const HARNESS_CHARTS_SKILL_NAME = "dev3-charts";

/** ECharts examples, verbatim as an agent writes them inside the fence. */
export const HARNESS_ECHARTS_EXAMPLES: readonly { title: string; json: string }[] = [
	{
		title: "Progress towards a target",
		json: `{
  "title": { "text": "Context after each cleanup step, k tokens" },
  "xAxis": { "type": "category", "data": ["start", "step 1", "step 2", "step 3"] },
  "yAxis": { "type": "value" },
  "series": [{ "type": "line", "data": [200, 180, 150, 110],
    "markLine": { "symbol": "none", "data": [{ "yAxis": 120, "name": "target" }], "label": { "formatter": "{b} {c}k", "position": "insideEndTop" } } }]
}`,
	},
	{
		title: "Bars (comparison across categories)",
		json: `{
  "title": { "text": "Test time by suite, s" },
  "xAxis": { "type": "value" },
  "yAxis": { "type": "category", "inverse": true, "data": ["renderer", "backend", "cli"] },
  "series": [{ "type": "bar", "data": [184, 131, 46], "label": { "show": true, "position": "right" } }]
}`,
	},
	{
		title: "Line with area (trend)",
		json: `{
  "title": { "text": "p95 latency, ms", "left": 0 },
  "xAxis": { "type": "category", "data": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] },
  "yAxis": { "type": "value" },
  "series": [{
    "type": "line", "smooth": true, "data": [212, 198, 240, 186, 171, 165, 158],
    "areaStyle": { "color": { "type": "linear", "x": 0, "y": 0, "x2": 0, "y2": 1,
      "colorStops": [{ "offset": 0, "color": "$viz-1/0.3" }, { "offset": 1, "color": "$viz-1/0" }] } }
  }]
}`,
	},
	{
		title: "Stacked bars with a line on a second axis",
		json: `{
  "legend": { "top": 0 },
  "xAxis": { "type": "category", "data": ["W1", "W2", "W3", "W4"] },
  "yAxis": [{ "type": "value", "name": "runs" }, { "type": "value", "name": "pass %", "max": 100 }],
  "series": [
    { "name": "Passed", "type": "bar", "stack": "runs", "data": [120, 132, 141, 150] },
    { "name": "Failed", "type": "bar", "stack": "runs", "data": [12, 9, 14, 4], "itemStyle": { "color": "$danger" } },
    { "name": "Pass rate", "type": "line", "yAxisIndex": 1, "data": [90.9, 93.6, 91, 97.4] }
  ]
}`,
	},
	{
		title: "Donut",
		json: `{
  "legend": { "bottom": 0 },
  "series": [{
    "type": "pie", "radius": ["52%", "76%"], "label": { "show": false },
    "itemStyle": { "borderColor": "$surface", "borderWidth": 3, "borderRadius": 7 },
    "data": [{ "name": "Renderer", "value": 48 }, { "name": "Backend", "value": 31 }, { "name": "CLI", "value": 14 }, { "name": "Docs", "value": 7 }]
  }]
}`,
	},
	{
		title: "Scatter",
		json: `{
  "xAxis": { "type": "value", "name": "files changed" },
  "yAxis": { "type": "value", "name": "review hours" },
  "tooltip": { "formatter": "{c}" },
  "series": [{ "type": "scatter", "symbolSize": 10, "data": [[3, 0.5], [8, 1.2], [14, 2.1], [21, 4.5], [5, 0.7], [30, 6.2]] }]
}`,
	},
	{
		title: "Heatmap",
		json: `{
  "height": 260,
  "xAxis": { "type": "category", "data": ["00", "04", "08", "12", "16", "20"] },
  "yAxis": { "type": "category", "data": ["Mon", "Tue", "Wed"] },
  "visualMap": { "min": 0, "max": 10, "orient": "horizontal", "left": "center", "bottom": 0, "calculable": true },
  "series": [{ "type": "heatmap", "label": { "show": true },
    "data": [[0,0,1],[1,0,2],[2,0,7],[3,0,9],[4,0,6],[5,0,2],[0,1,0],[1,1,1],[2,1,5],[3,1,8],[4,1,10],[5,1,3],[0,2,1],[1,2,1],[2,2,4],[3,2,6],[4,2,7],[5,2,1]] }]
}`,
	},
	{
		title: "Gauge",
		json: `{
  "height": 220,
  "series": [{
    "type": "gauge", "startAngle": 210, "endAngle": -30, "max": 100,
    "progress": { "show": true, "roundCap": true, "width": 14 },
    "axisLine": { "lineStyle": { "width": 14 } },
    "axisTick": { "show": false }, "splitLine": { "show": false }, "axisLabel": { "show": false }, "pointer": { "show": false },
    "detail": { "valueAnimation": true, "fontSize": 28, "offsetCenter": [0, "-8%"], "formatter": "{value}%" },
    "title": { "offsetCenter": [0, "30%"] },
    "data": [{ "value": 82, "name": "Coverage" }]
  }]
}`,
	},
	{
		title: "Sankey (flows)",
		json: `{
  "series": [{
    "type": "sankey", "emphasis": { "focus": "adjacency" },
    "data": [{ "name": "Opened" }, { "name": "Reviewed" }, { "name": "Merged" }, { "name": "Closed" }],
    "links": [{ "source": "Opened", "target": "Reviewed", "value": 80 }, { "source": "Opened", "target": "Closed", "value": 20 },
      { "source": "Reviewed", "target": "Merged", "value": 68 }, { "source": "Reviewed", "target": "Closed", "value": 12 }]
  }]
}`,
	},
	{
		title: "Radar (several dimensions)",
		json: `{
  "legend": { "bottom": 0 },
  "radar": { "indicator": [{ "name": "Speed", "max": 10 }, { "name": "Safety", "max": 10 }, { "name": "Cost", "max": 10 }, { "name": "DX", "max": 10 }, { "name": "Reach", "max": 10 }] },
  "series": [{ "type": "radar", "data": [{ "name": "Option A", "value": [8, 6, 7, 9, 5] }, { "name": "Option B", "value": [5, 9, 6, 6, 8] }] }]
}`,
	},
	{
		title: "Sunburst (hierarchy share)",
		json: `{
  "series": [{
    "type": "sunburst", "radius": ["14%", "92%"], "itemStyle": { "borderColor": "$surface", "borderWidth": 2 },
    "data": [{ "name": "src", "children": [{ "name": "mainview", "value": 61 }, { "name": "bun", "value": 33 }, { "name": "cli", "value": 9 }] },
      { "name": "docs", "value": 12 }, { "name": "tests", "children": [{ "name": "unit", "value": 20 }, { "name": "e2e", "value": 6 }] }]
  }]
}`,
	},
	{
		title: "Tree",
		json: `{
  "height": 280,
  "series": [{
    "type": "tree", "orient": "LR", "symbolSize": 8, "label": { "position": "left" }, "leaves": { "label": { "position": "right" } },
    "data": [{ "name": "App", "children": [{ "name": "Board", "children": [{ "name": "Kanban" }, { "name": "Table" }] }, { "name": "Harness", "children": [{ "name": "Composer" }, { "name": "Replies" }] }] }]
  }]
}`,
	},
	{
		title: "Graph (relations)",
		json: `{
  "series": [{
    "type": "graph", "layout": "force", "roam": true, "label": { "show": true }, "force": { "repulsion": 220, "edgeLength": 90 },
    "data": [{ "name": "api", "symbolSize": 34 }, { "name": "db", "symbolSize": 24 }, { "name": "queue", "symbolSize": 22 }, { "name": "worker", "symbolSize": 26 }],
    "links": [{ "source": "api", "target": "db" }, { "source": "api", "target": "queue" }, { "source": "queue", "target": "worker" }, { "source": "worker", "target": "db" }]
  }]
}`,
	},
	{
		title: "Funnel",
		json: `{
  "series": [{ "type": "funnel", "sort": "descending", "gap": 2, "minSize": "28%", "label": { "position": "inside" },
    "data": [{ "name": "Visited", "value": 100 }, { "name": "Signed up", "value": 46 }, { "name": "Created a task", "value": 31 }, { "name": "Merged a PR", "value": 18 }] }]
}`,
	},
	{
		title: "Candlestick with zoom",
		json: `{
  "xAxis": { "type": "category", "data": ["D1", "D2", "D3", "D4", "D5", "D6"] },
  "yAxis": { "type": "value", "scale": true },
  "dataZoom": [{ "type": "inside" }, { "type": "slider", "height": 18, "bottom": 6 }],
  "series": [{ "type": "candlestick", "data": [[20, 34, 10, 38], [40, 35, 30, 50], [31, 38, 33, 44], [38, 15, 5, 42], [15, 22, 12, 26], [22, 31, 20, 33]] }]
}`,
	},
	{
		title: "Box plot",
		json: `{
  "xAxis": { "type": "category", "data": ["main", "branch"] },
  "yAxis": { "type": "value", "name": "build s" },
  "series": [{ "type": "boxplot", "data": [[310, 340, 362, 390, 455], [280, 301, 322, 350, 398]] }]
}`,
	},
	{
		title: "Treemap",
		json: `{
  "series": [{ "type": "treemap", "breadcrumb": { "show": false }, "roam": false,
    "data": [{ "name": "node_modules", "value": 412 }, { "name": "dist", "value": 96 }, { "name": "src", "value": 41 }, { "name": "docs", "value": 12 }] }]
}`,
	},
	{
		title: "Calendar heatmap",
		json: `{
  "height": 200,
  "visualMap": { "min": 0, "max": 8, "show": false },
  "calendar": { "range": ["2026-11-01", "2026-12-31"], "cellSize": ["auto", 16], "top": 32, "left": 32, "right": 8 },
  "series": [{ "type": "heatmap", "coordinateSystem": "calendar", "data": [["2026-11-03", 2], ["2026-11-10", 5], ["2026-11-18", 8], ["2026-12-02", 3], ["2026-12-15", 7], ["2026-12-21", 4]] }]
}`,
	},
	{
		title: "Parallel coordinates",
		json: `{
  "parallelAxis": [{ "dim": 0, "name": "CPU" }, { "dim": 1, "name": "Memory" }, { "dim": 2, "name": "Latency" }],
  "series": [{ "type": "parallel", "lineStyle": { "width": 2 }, "data": [[42, 512, 120], [65, 768, 95], [30, 384, 180]] }]
}`,
	},
	{
		title: "Theme river",
		json: `{
  "singleAxis": { "type": "time", "bottom": 24 },
  "series": [{ "type": "themeRiver", "data": [["2026-12-01", 10, "bugs"], ["2026-12-08", 14, "bugs"], ["2026-12-15", 8, "bugs"], ["2026-12-01", 6, "features"], ["2026-12-08", 9, "features"], ["2026-12-15", 15, "features"]] }]
}`,
	},
	{
		title: "Chord",
		json: `{
  "series": [{ "type": "chord", "label": { "show": true },
    "data": [{ "name": "board" }, { "name": "harness" }, { "name": "cli" }],
    "links": [{ "source": "board", "target": "harness", "value": 12 }, { "source": "harness", "target": "cli", "value": 7 }, { "source": "cli", "target": "board", "value": 4 }] }]
}`,
	},
];

/** Mermaid examples, verbatim. */
export const HARNESS_MERMAID_EXAMPLES: readonly { title: string; source: string }[] = [
	{
		title: "Flowchart",
		source: `flowchart LR
  A[Request] --> B{Cached?}
  B -- yes --> C[Serve cache]
  B -- no --> D[Render] --> E[(Store)] --> C`,
	},
	{
		title: "Sequence",
		source: `sequenceDiagram
  participant UI
  participant Host
  participant Agent
  UI->>Host: send(prompt)
  Host->>Agent: run turn
  Agent-->>Host: streamed reply
  Note over Host,Agent: tool calls wait for approval
  Host-->>UI: render chunks`,
	},
	{
		title: "State",
		source: `stateDiagram-v2
  [*] --> Todo
  Todo --> InProgress: start
  InProgress --> Review: turn ends
  Review --> InProgress: changes asked
  Review --> Done: merged
  Done --> [*]`,
	},
	{
		title: "Entity relationship",
		source: `erDiagram
  PROJECT ||--o{ TASK : has
  TASK ||--o{ NOTE : keeps
  TASK }o--o{ LABEL : tagged`,
	},
	{
		title: "Gantt",
		source: `gantt
  dateFormat YYYY-MM-DD
  section Build
  Renderer      :done, r1, 2026-12-14, 3d
  Sanitizer     :active, s1, after r1, 2d
  section Ship
  QA            :q1, after s1, 2d
  Release       :milestone, after q1, 0d`,
	},
];

const echarts = HARNESS_ECHARTS_EXAMPLES.map(({ title, json }) => `### ${title}\n\n\`\`\`\`\n\`\`\`echarts\n${json}\n\`\`\`\n\`\`\`\``).join("\n\n");
const mermaid = HARNESS_MERMAID_EXAMPLES.map(({ title, source }) => `### ${title}\n\n\`\`\`\`\n\`\`\`mermaid\n${source}\n\`\`\`\n\`\`\`\``).join("\n\n");

export const HARNESS_CHARTS_SKILL_CONTENT = `---
name: ${HARNESS_CHARTS_SKILL_NAME}
description: "Draw charts and diagrams inline in a dev3 reply. For a reply whose point is a trend, a comparison across categories, a distribution, proportions, progress over several observations, or dependencies and branching: a fenced mermaid block (flowchart, sequence, state, class, ER, Gantt, timeline, mindmap and more) or a fenced echarts block holding one Apache ECharts option as JSON (line, bar, pie, scatter, heatmap, gauge, sankey, radar, sunburst, tree, graph, funnel, candlestick, treemap, calendar). Read it before any chart beyond a plain line or bar."
---

# Charts and diagrams in a dev3 reply

dev3 draws two fences as real, interactive graphics inside your reply, in the user's theme and text size:

- \`\`\`mermaid — any Mermaid 11 diagram.
- \`\`\`echarts — one Apache ECharts 6.1 option, written as JSON.

## When to use which

- The point is the pattern in three or more comparable values (**trend, comparison across categories, distribution,
  proportions, correlation, flow, progress over several observations**): one \`echarts\` chart instead of a table or list.
- **Structure or behaviour** (dependencies, branching, calls, states, entities, schedule): a \`mermaid\` diagram.
- One or two numbers, a routine status or tally, or values to look up exactly: text or a \`dev3\` block, not a chart.
- Plot only values you have. Never invent, guess or fill in a point: leave a gap (\`null\`) and say what is
  missing. If the values are estimates, say so in the title.
- The numbers in the examples below are made up: copy the shape, never the data.
- A report with several charts stays in the reply, one chart per finding.
- Filters, a form or live data, a page for other people, or an artifact the user asked for: a dev3 artifact, unless this project turned them off.
- One legible chart is usually enough. Say the takeaway in one sentence; never repeat its numbers in prose or a table.
- How visual to be is the user's response style (\`[dev3] Response style\`, newest wins).

## Mermaid rules

- dev3 themes every diagram: no \`%%{init}%%\`, no front-matter \`config\`, no \`classDef\`/\`style\` colours.
  \`click\`, links and callbacks are removed; images in labels never load.
- Keep it legible in a chat column: at most ~15 nodes, labels of a few words, \`flowchart LR\` for short chains and
  \`TD\` for tall ones. Split a big diagram in two rather than shrinking it.
- Not available: ELK layout, icon packs (\`architecture\` icons show as placeholders), \`zenuml\`.

## ECharts rules

- The fence holds **one JSON object**: an ECharts option. Comments and trailing commas are tolerated; functions are not
  possible, so formatters are template strings (\`"{b}: {c}"\`, \`"{value}%"\`). No \`custom\` series (needs a function)
  and no \`map\`/\`geo\` (needs map data dev3 does not ship).
- Optional \`"height": 160–720\` (px at 100% text size). Left out, it follows the width (300–440). The width is the reply's, up to 960.
- Colours: leave series uncoloured; dev3 applies the viz ramp. Write a colour only when it means something, as a token:
  \`"$viz-1"\`…\`"$viz-6"\`, \`"$accent"\`, \`"$success"\`, \`"$warning"\`, \`"$danger"\`, \`"$text"\`, \`"$muted"\`,
  \`"$border"\`, \`"$surface"\`, with alpha as \`"$viz-1/0.3"\`. Hex colours work but do not follow the theme.
- dev3 adds a tooltip, the card background, aria, and drops motion for reduced-motion users. A legend pages when
  it is long. Inside \`dataZoom\` zooms with a pinch or ⌃-wheel, and \`roam\` only pans, so the chat keeps scrolling.
- Leave \`grid\` out: dev3 fits it to the title, legend, axis names and zoom slider. Long category labels get thinned:
  shorten them.
- \`lines\` on a grid: use \`"type": "value"\` axes; dev3 sizes a missing \`min\`/\`max\` from the \`coords\`.
- Removed without a trace: images (\`image://\`, \`graphic\` images), links, \`extraCssText\`, \`url(…)\`, the toolbox's
  \`saveAsImage\` and \`dataView\`.

## ECharts examples

${echarts}

## Mermaid examples

${mermaid}
`;
