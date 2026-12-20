/**
 * The `dev3-ui-blocks` skill: the full catalog of the ```dev3 inline UI block, for dev3's own harness only (the
 * harness-only skill dir, never `~/.agents/skills`, where terminal agents would print the fence raw). The
 * renderer's allowlist is `src/mainview/harness/inline-blocks/sanitize.ts`; a test renders every recipe below
 * through it and fails on anything it strips.
 */

export const HARNESS_UI_BLOCKS_SKILL_NAME = "dev3-ui-blocks";

/** The recipes, verbatim as an agent writes them inside the fence. */
export const HARNESS_UI_BLOCK_RECIPES: readonly { title: string; html: string }[] = [
	{
		title: "Status summary",
		html: `<div class="card">
  <div class="spread">
    <span class="title">Release v1.68.0</span>
    <span class="status"><span class="dot"></span>Ready to ship</span>
  </div>
  <p class="muted">All checks green on <code>main@f64200b</code>. One flaky suite retried once.</p>
  <dl class="kv">
    <dt>Build</dt><dd>Passed in 6m 12s</dd>
    <dt>Tests</dt><dd>4,812 passed · 0 failed · 3 skipped</dd>
    <dt>Bundle</dt><dd>14.2 MB <span class="text up">−0.3 MB</span></dd>
  </dl>
</div>`,
	},
	{
		title: "Stat row",
		html: `<div class="stats">
  <div class="stat"><span class="stat-label">Cold start</span><span class="stat-value">412 ms</span><span class="stat-delta up">−18% vs main</span></div>
  <div class="stat"><span class="stat-label">Memory</span><span class="stat-value">186 MB</span><span class="stat-delta">±0</span></div>
  <div class="stat"><span class="stat-label">Frame time p95</span><span class="stat-value">21 ms</span><span class="stat-delta down">+4 ms</span></div>
</div>`,
	},
	{
		title: "Callouts",
		html: `<div class="callout warning">
  <strong>Migration needs a restart</strong>
  <p>The new socket path is read at launch. Running sessions keep the old one until the app restarts.</p>
</div>
<div class="callout success">
  <strong>Root cause confirmed</strong>
  <p>The resize lands before the PTY exists. Reproduced 10/10, fixed 0/10.</p>
</div>`,
	},
	{
		title: "Steps",
		html: `<ol class="steps">
  <li class="done"><strong>Rebase on origin/main</strong> <span class="muted">· no conflicts</span></li>
  <li class="done"><strong>Lint and touched suites</strong> <span class="muted">· 312 tests</span></li>
  <li class="active"><strong>Push and open the PR</strong> <span class="muted">· waiting for CI</span></li>
  <li><strong>Reviewer pass</strong></li>
  <li class="skipped"><strong>Auto-merge</strong> <span class="muted">· not requested</span></li>
</ol>`,
	},
	{
		title: "Checklist card",
		html: `<div class="card">
  <div class="spread"><span class="title">PR readiness</span><span class="pill accent">4 of 6</span></div>
  <ul class="checklist">
    <li class="done">Changelog entry</li>
    <li class="done">i18n keys in all four locales</li>
    <li class="active">Screenshots in both themes</li>
    <li class="failed">Command-line budget <span class="muted">— 212 chars over</span></li>
    <li>Decision record</li>
  </ul>
</div>`,
	},
	{
		title: "Key-value card",
		html: `<div class="card">
  <div class="eyebrow">Dev server</div>
  <dl class="kv">
    <dt>Status</dt><dd><span class="status"><span class="dot"></span>Listening</span></dd>
    <dt>URL</dt><dd><a href="http://localhost:16037">http://localhost:16037</a></dd>
    <dt>Branch</dt><dd><code>feat/inline-blocks</code></dd>
    <dt>Waiting on</dt><dd>seq:2980 and pr:2713</dd>
  </dl>
</div>`,
	},
	{
		title: "Pill row",
		html: `<div class="row">
  <span class="pill success">lint ✓</span>
  <span class="pill warning">renderer · 2 flaky</span>
  <span class="pill danger">cli ✕</span>
  <span class="pill">e2e skipped</span>
</div>`,
	},
	{
		title: "Comparison table",
		html: `<table>
  <thead><tr><th></th><th>A · allowlist</th><th class="pick">B · own renderer</th><th>C · iframe</th></tr></thead>
  <tbody>
    <tr><th>Follows the theme</th><td class="good">Yes</td><td class="pick good">Yes</td><td class="bad">No</td></tr>
    <tr><th>Effort</th><td>Small</td><td class="pick">Medium</td><td>Large</td></tr>
  </tbody>
</table>`,
	},
	{
		title: "Progress bars",
		html: `<div class="card stack">
  <div><div class="spread"><span>Line coverage</span><span class="num muted">82%</span></div><progress class="success" value="82" max="100"></progress></div>
  <div><div class="spread"><span>Branch coverage</span><span class="num muted">64%</span></div><progress class="warning" value="64" max="100"></progress></div>
</div>`,
	},
	{
		title: "Data table",
		html: `<table>
  <caption>Slowest suites this week</caption>
  <thead><tr><th>Suite</th><th class="num">Runs</th><th class="num">p95</th><th class="num">Fails</th></tr></thead>
  <tbody>
    <tr><td><code>turn.test.ts</code></td><td class="num">214</td><td class="num">19.4 s</td><td class="num bad">3</td></tr>
    <tr><td><code>pty-server.test.ts</code></td><td class="num">198</td><td class="num">11.0 s</td><td class="num">0</td></tr>
  </tbody>
</table>`,
	},
];

const recipes = HARNESS_UI_BLOCK_RECIPES.map(({ title, html }) => `### ${title}\n\n\`\`\`\`\n\`\`\`dev3\n${html}\n\`\`\`\n\`\`\`\``).join("\n\n");

export const HARNESS_UI_BLOCKS_SKILL_CONTENT = `---
name: ${HARNESS_UI_BLOCKS_SKILL_NAME}
description: "The full catalog of dev3's inline UI blocks: a fenced block tagged dev3 holding static HTML with kit classes, drawn inline in your reply. Read it before writing a block: status summaries, stats, callouts, checklists, steps, key-value facts, pills, comparison and data tables, progress bars."
---

# dev3 inline UI blocks

dev3 draws a fenced block tagged \`dev3\` as real UI inside your reply, in the user's theme. Use one for state a
person takes in at a glance. Reasoning stays prose; anything long, interactive or meant to be kept is a dev3 artifact.
One or two blocks in a reply is plenty.

## Fence rules

- Tag the fence \`dev3\`, put HTML inside, and never put \`\`\` inside the block (it ends the fence early).
- Static only: no \`<script>\`, \`<style>\`, \`style=\`, \`on*=\` handlers, images, iframes, SVG, forms or buttons.
- Anything off the allowlist is removed without a trace: unknown tags keep their text, unknown classes and attributes
  vanish. A block with nothing left, or over ~24 KB, is shown as its source instead.
- Links: \`<a href>\` with \`https:\` or \`http:\` only; they open in a new tab. A link is always plain underlined text (no class, never inside a pill), and its host is shown after it unless the text already names it.
- Write task and PR refs as plain text (\`seq:12\`, \`pr:7\`): they become the usual ref chips. Not inside \`<code>\` or links.
- While the fence streams, each top-level element is drawn as soon as it closes, with a placeholder below for the rest:
  put what matters most first, and split a long block into several top-level elements rather than one wrapper.

## Allowed tags

\`div span p br hr section header footer h2 h3 h4 strong b em i u s small sub sup abbr code kbd pre blockquote a ul ol li dl dt dd table caption thead tbody tfoot tr th td progress details summary\`

Attributes: \`class\`, \`title\`, \`aria-label\`, \`dir\` anywhere; \`href\` on \`a\`; \`start\` on \`ol\`; \`colspan\`/\`rowspan\` on cells;
\`scope\` on \`th\`; \`value\`/\`max\` on \`progress\`; \`open\` on \`details\`.

## Class catalog

| Class | On | What it draws |
|---|---|---|
| \`card\` | div | Raised panel with padding; the usual outer frame |
| \`title\`, \`eyebrow\`, \`muted\`, \`small\`, \`num\`, \`mono\` | any | Block heading, small caps label, secondary text, small text, tabular figures, monospace |
| \`text success\\|warning\\|danger\\|accent\\|up\\|down\` | span | Coloured inline text (\`up\` green, \`down\` red) |
| \`row\` | div | Wrapping horizontal row with gaps (pills, chips) |
| \`spread\` | div | Two ends of a line: title left, status right |
| \`stack\` | div | Vertical stack with even gaps |
| \`grid\` | div | Responsive columns of cards |
| \`pill\` + \`success\\|warning\\|danger\\|accent\` | span | Small rounded label; plain \`pill\` is neutral |
| \`status\` + \`warning\\|danger\\|accent\\|neutral\` | span | Status chip (green by default); put \`<span class="dot"></span>\` first |
| \`dot\` + tone | span | Small status dot |
| \`stats\` > \`stat\` | div | Row of metric tiles; inside: \`stat-label\`, \`stat-value\`, \`stat-delta up\\|down\` |
| \`callout\` + \`info\\|success\\|warning\\|danger\` | div | Tinted note with an accent bar; a first \`<strong>\` is its heading |
| \`kv\` | dl | Key-value list of \`dt\`/\`dd\` pairs with dividers |
| \`checklist\` | ul | Check marks; \`li\` takes \`done\\|active\\|failed\\|skipped\` |
| \`steps\` | ol | Numbered timeline; \`li\` takes \`done\\|active\\|failed\\|skipped\` |
| \`num\`, \`pick\`, \`good\`, \`bad\`, \`muted\` | th, td | Right-aligned figure, highlighted column, green, red, dim |
| tones on \`progress\` | progress | \`success\\|warning\\|danger\`; default accent |

A plain \`<table>\` gets a frame and scrolls sideways when it is wider than the reply.

## Style

- Short labels, numbers in \`stat-value\`, at most four stats in a row, tables of six columns or fewer.
- Colour means something: green done/good, yellow needs attention, red broken. Neutral otherwise.
- Do not wrap a whole answer in a block, and do not repeat in prose what the block already says.

## Recipes

${recipes}
`;
