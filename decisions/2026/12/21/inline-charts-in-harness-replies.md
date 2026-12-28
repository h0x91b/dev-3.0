# Inline Mermaid and ECharts in harness replies

## Context

Users asked for real diagrams and charts in dev3's own harness chat, matching what an Artifact can draw, with no
extra click. Until now a ```mermaid fence in a reply stayed code (review 2572 B2): Streamdown's Mermaid renders
labels in the app's document, where an `<img>` in a label or an `img` shape fetches the moment it is parsed, and a
reply's text is untrusted (the agent reads web pages). The Artifact starter draws charts with Apache ECharts 6.1.0
from declarative options; the chat had nothing comparable.

## Investigation

- Mermaid has to measure text in a live, laid-out document, so a DOMParser document cannot host it. Its
  `securityLevel: "strict"` still emits `foreignObject` HTML labels and honours `%%{init}%%` (theme CSS, fonts).
- ECharts never runs strings as code, but it does load `image://` symbols, `graphic` images and CSS `url()` in
  colours, writes `tooltip.extraCssText` and a tooltip template into HTML, and `toolbox.dataView` uses `innerHTML`.
- happy-dom drops every node after a `<style>` or `<script>` inside an `<svg>` (browsers do not), so the SVG cleaner's
  unit tests put those last and the real proof is the browser QA.
- ECharts' inside `dataZoom` hands its roam controller `zoomOnMouseWheel: true` whatever the option says, and the
  controller stops the wheel before the option's `"ctrl"` is checked, so the plot ate every page scroll. ECharts only
  lets a JSON option fit labels and axis names through `grid.outerBoundsMode`; `containLabel` ignores names. Effects
  (`rippleEffect`, line `effect`) ignore `animation: false`, and the SVG renderer cannot draw a line trail. A `lines`
  series never feeds its `coords` into the axis extent, so value axes without bounds draw an empty grid.
- Map and custom in the Artifact: the starter's `echarts.min.js` 6.1.0 ships no map geometry (the package has had no
  `map/` folder since v5), and neither `app.js` nor `report.js` calls `registerMap` or uses a `custom` series. Both
  are reachable there only by writing JavaScript (`registerMap` with fetched GeoJSON, a `renderItem` function); the
  starter has no declarative variant of either.

## Decision

- **Mermaid** (`src/mainview/harness/inline-charts/mermaid-*.ts`): the fence loses init directives, front-matter
  `config` and `click`/`link`/`callback` lines (`mermaid-source.ts`); Mermaid's IIFE build runs inside a hidden
  same-origin iframe whose own CSP is `default-src 'none'` with a nonce for the one script (`mermaid-host.ts`), and the
  frame is removed after a minute idle. Its SVG is parsed in an inert DOMParser document, walked against a drop list
  (anything that loads, runs, navigates or takes input; `a` is unwrapped; every stylesheet rule must be scoped to the
  drawing's own id), and the kept nodes are imported, never re-serialized (`mermaid-svg.ts`). dev3 owns the theme:
  `base` fed from the app tokens (`mermaid-config.ts`). Drawings are cached by theme + source, so a streamed reply
  becoming the stored one, or a theme flipped back, never redraws or jumps.
- **ECharts** (`echarts-option.ts`, `EChartsBlock.tsx`): a ```echarts fence holds one JSON option (comments and
  trailing commas tolerated). The walk drops images, links, CSS-bearing strings, `extraCssText`, `dataView` and
  `saveAsImage`, escapes a tooltip template's own markup, resolves `$viz-1`-style colour tokens under colour and style keys (elsewhere `$100` is text), and makes inside
  zoom and roam leave the chat's wheel alone: zoom waits for ⌃ and `EChartsBlock` stops a plain wheel in capture
  before ECharts sees it. Without an array of grids, the chart's grid is fitted (`fittedGrid`) under the author's
  own sides; reduced motion turns effects off; `fittedLineAxes` fills the bounds a `lines` grid left out. Figures are
  set in the Artifact's `CHART_FONT`, not the reply's mono face. `custom` (needs a function) and `map`/`geo` (needs map
  data dev3 does not ship) show their source with the reason. The theme mirrors the Artifact's `dev3` theme and shell
  (`chartTheme`, `shellOption`), at the chat text scale, with motion off under reduced motion. ECharts loads lazily
  on the first chart and stays as one shared module; each chart disposes with its reply.
- A chart takes the lane's width up to 60rem, and without a `height` one in proportion to it (300–440px at 100% text).
  Both come from CSS, so the placeholder already has the final size. It cannot be fitted to its content like a code
  frame: the canvas is absolute, and a wide pane's reply grid resets `min-width`, which left it as wide as its header.
- **Expand** opens a chart over the whole window (`ExpandedChart.tsx`): a second live ECharts instance from the same
  fence and the same `useEChart`, not a moved node or a picture, so the inline one never resizes. What the reader hid in
  the legend or zoomed is carried in (`chart-view.ts`), not back. It is held app-wide, outside the reply, so it survives
  a live row becoming the stored one, and it closes with its chat. In-app, not OS full screen: that API is missing on
  iPhone. Text grows with the square root of the drawing, so long labels gain room too. In a tall narrow window
  (`expanded-layout.ts`) a pie's names move to a list under it and category names wrap by whole words; ECharts' own
  `overflow: "break"` counts Cyrillic as full-width and splits words. Mermaid has no Expand yet.
- Both sit in one frame (`ChartFrame.tsx`: name, Source toggle, Copy) under their own error boundary. They are not
  reserved languages: `useHarnessCodeRenderers` makes them the end of the chain, so an extension the user installed
  and trusted for `mermaid`/`echarts` draws first, and a pass or crash lands on the built-in chart, not plain code.
  Installing and trusting that extension is the user's explicit choice of renderer; the contract stays additive.
- The agent learns it from a short harness-prompt section (`SKILL_INLINE_CHARTS_HARNESS`), the response styles, and
  the harness-only `dev3-charts` skill (`src/shared/harness-charts-skill.ts`); a test draws every skill example
  through the real sanitizer and ECharts SSR, and another draws every registered series type.

## Risks

- A Mermaid or ECharts upgrade can add a new loading vector (a new image-bearing key or SVG element). The drop lists
  are deny-lists over a known version; the CSP frame and the inert parse are the backstops for Mermaid, none exists for
  ECharts beyond the walk. Re-read both on an upgrade.
- A trusted extension that takes `mermaid`/`echarts` is full trust (docs/extensions.md) and bypasses the sanitizers
  above for the fences it draws; that is the existing extension trust model, not a new hole.
- The full ECharts bundle (~1 MB) and Mermaid (~3 MB) load on the first chart of a session.

## Alternatives considered

- Streamdown's own Mermaid plugin: renders in the app document; rejected by review 2572 B2.
- A sandboxed iframe per chart (`sandbox="allow-scripts"`, opaque origin): strongest isolation, but each chart then
  needs its own copy of the library, postMessage sizing, and loses the app's theme tokens and text scale; too heavy
  for several charts per reply.
- Reserving `mermaid`/`echarts` like `dev3`: simplest, but it would refuse registration of existing extensions and
  need a major `EXTENSION_API_VERSION` bump for no user gain.
- A Vega-Lite or Chart.js fence: a second chart grammar next to the Artifact's ECharts would split what agents learn.
