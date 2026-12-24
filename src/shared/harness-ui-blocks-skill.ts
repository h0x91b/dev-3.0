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
		title: "Grouped options",
		html: `<div class="group">
  <div class="card">
    <div class="eyebrow">Option A</div>
    <h3>Replay from the acked offset</h3>
    <p class="muted">Resend from the last acked message. Duplicates are possible after a crash, so the worker must skip ids it has seen.</p>
    <div class="row"><span class="pill success">Small</span><span class="pill">2 files</span></div>
  </div>
  <div class="card">
    <div class="eyebrow">Option B · recommended</div>
    <h3>Replay acked, dedupe by id</h3>
    <p class="muted">Option A plus a bounded set of recent ids in the worker: exactly once, as the user sees it.</p>
    <div class="row"><span class="pill accent">Recommended</span><span class="pill">4 files</span></div>
  </div>
  <div class="card">
    <div class="eyebrow">Option C</div>
    <h3>Re-read the inbox on reconnect</h3>
    <p class="muted">Make the inbox the only source of truth. The cleanest model, but it touches every steer path.</p>
    <div class="row"><span class="pill warning">Large</span><span class="pill">11 files</span></div>
  </div>
</div>`,
	},
	{
		title: "Grouped pair",
		html: `<div class="group pair">
  <div class="card">
    <div class="spread"><span class="title">Keep the retry timer</span><span class="pill">For</span></div>
    <ul><li>Recovers when the worker never reconnects</li><li>Already covered by the soak run</li></ul>
  </div>
  <div class="card">
    <div class="spread"><span class="title">Drop the retry timer</span><span class="pill warning">Against</span></div>
    <ul><li>Retries race the reconnect replay and duplicate steers</li><li>One less moving part in every steer path</li></ul>
  </div>
</div>`,
	},
	{
		title: "Grouped findings",
		html: `<div class="group">
  <div class="callout success"><strong>Queue writer is fine</strong><p>412 of 412 steers reached <code>inbox/</code> before the ack.</p></div>
  <div class="callout danger"><strong>Replay skips in-flight messages</strong><p>It resumes from the delivered offset, not the acked one.</p></div>
  <div class="callout warning"><strong>The tray hides the loss</strong><p>Up next clears before the worker confirms.</p></div>
</div>`,
	},
	{
		title: "Grouped workstreams",
		html: `<div class="group">
  <section>
    <h3>Fix the replay</h3>
    <p class="muted">Host side, one module.</p>
    <ul class="checklist"><li class="done">Reproduce with the fake socket</li><li class="active">Replay from the acked offset</li><li>Dedupe in the worker</li></ul>
  </section>
  <section>
    <h3>Make the tray honest</h3>
    <p class="muted">Keep a message in Up next until it is acked.</p>
    <ul class="checklist"><li>Pending state per message</li><li>Retry after reconnect</li></ul>
  </section>
  <section>
    <h3>Prove it stays fixed</h3>
    <p class="muted">A contract test that kills the worker between write and ack.</p>
    <ul class="checklist"><li>200 forced restarts, 0 lost</li></ul>
  </section>
  <div class="wide callout info"><strong>Order</strong><p>The tray work waits on the replay fix; the test can start now.</p></div>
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
		title: "Media gallery",
		html: `<media src="shots/before.png" alt="Settings before the change" />
<media src="shots/after.png" alt="Settings after the change" />
<media src="https://cdn.example.com/runs/812/demo?sig=4f1c" type="video" alt="Screen recording of the new flow" />`,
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
description: "The full catalog of dev3's inline UI blocks: a fenced block tagged dev3 holding static HTML with kit classes, drawn inline in your reply. Read it before writing a block: status summaries, stats, callouts, checklists, steps, key-value facts, pills, groups of side-by-side sections, comparison and data tables, progress bars, and inline pictures, galleries, video and audio from a link or a worktree file."
---

# dev3 inline UI blocks

dev3 draws a fenced block tagged \`dev3\` as real UI inside your reply, in the user's theme. Use one for state a
person takes in at a glance. Reasoning stays prose; anything long, interactive or meant to be kept is a dev3 artifact.
One or two blocks in a reply is plenty.

## Fence rules

- Tag the fence \`dev3\`, put HTML inside, and never put \`\`\` inside the block (it ends the fence early).
- Static only: no \`<script>\`, \`<style>\`, \`style=\`, \`on*=\` handlers, iframes, SVG, forms or buttons. Pictures, video and audio go through \`<media>\` (below), never \`<img>\`, \`<video>\` or \`<audio>\`.
- Anything off the allowlist is removed without a trace: unknown tags keep their text, unknown classes and attributes
  vanish. A block with nothing left, or over ~24 KB, is shown as its source instead.
- Links: \`<a href>\` with \`https:\` or \`http:\` only; they open in a new tab. A link is always plain underlined text (no class, never inside a pill), and its host is shown after it unless the text already names it.
- Write task and PR refs as plain text (\`seq:12\`, \`pr:7\`): they become the usual ref chips. Not inside \`<code>\` or links.
- While the fence streams, each element is drawn as soon as it closes, also inside an outer card, stack, group or list; a table
  appears only once it closes. Put what matters most first.

## Allowed tags

\`div span p br hr section header footer h2 h3 h4 strong b em i u s small sub sup abbr code kbd pre blockquote a ul ol li dl dt dd table caption thead tbody tfoot tr th td progress details summary media\`

Attributes: \`class\`, \`title\`, \`aria-label\`, \`dir\` anywhere; \`href\` on \`a\`; \`start\` on \`ol\`; \`colspan\`/\`rowspan\` on cells;
\`scope\` on \`th\`; \`value\`/\`max\` on \`progress\`; \`open\` on \`details\`; \`src\`, \`alt\`, \`type\` on \`media\`.

## Class catalog

| Class | On | What it draws |
|---|---|---|
| \`card\` | div | Raised panel with padding; the usual outer frame |
| \`title\`, \`eyebrow\`, \`muted\`, \`small\`, \`num\`, \`mono\` | any | Block heading, small caps label, secondary text, small text, tabular figures, monospace |
| \`text success\\|warning\\|danger\\|accent\\|up\\|down\` | span | Coloured inline text (\`up\` green, \`down\` red) |
| \`row\` | div | Wrapping horizontal row with gaps (pills, chips) |
| \`spread\` | div | Two ends of a line: title left, status right |
| \`stack\` | div | Vertical stack with even gaps |
| \`grid\` | div | Responsive columns of many small cards |
| \`group\` | div | 2–3 related sections side by side; dev3 fits 3, 2 or 1 across to the pane. Each direct child is one section |
| \`pair\` | group | Exactly two sections, split in halves on a wide pane: \`group pair\` |
| \`wide\` | group child | Takes the group's whole row (tables and \`pre\` already do) |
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

## Media

One element shows a picture, a video or a sound: \`<media src="…" alt="What it shows" />\`.

- \`src\`, always quoted: an \`https:\` link, or a path relative to the worktree (\`shots/after.png\`). \`alt\` is the name the
  user reads before loading it, under it and in the viewer, so always write it.
- \`type="image|video|audio"\` only when the link's name does not say (a signed or extensionless URL). It is a hint: the
  file's real type wins.
- Neighbouring \`<media>\` elements become one gallery. A picture opens in the viewer with zoom and previous/next; video
  and audio play in place and never start on their own.
- A web file is only a card naming its host until the user clicks Load. Do not say "as you can see" about it, and put
  what matters in words too. A worktree file shows at once, so prefer one when you have the file.
- Give the final address: a link that redirects to another host is refused (a GitHub attachment link does), as are \`http:\`,
  bare IPs, local network names, \`data:\` and \`file:\`. A dev-server page is a link, not media. A signed link stops working
  when it expires; save the file into the worktree if it should last.
- A worktree picture over 4 MB is not shown. At most 24 files in a block. Not inside a link, \`summary\` or a pill.
- \`dev3 show-image\` and \`show-media\` still are how to call the user to a file outside the chat.

## Groups

Put sibling sections of the same kind in one \`<div class="group">\`: two or three options, findings, risks, areas,
workstreams or before/after states, each a \`card\`, \`callout\` or \`section\` with its own heading, text, list or
pills. dev3 sets them three across on a wide chat pane, two plus one on a medium one, and stacks them on a narrow one,
in source order, so never guess the screen size and never repeat the content for a layout. Rules:

- Only independent siblings. Steps, cause and effect, an argument or anything read in order stays prose, \`steps\` or a list.
- Two or three children; for four or more, write two groups or a table. Children read alike: similar kind and length.
- Exactly two (for/against, before/after, two options) is \`<div class="group pair">\`: halves of the row instead of two
  thirds. Name it in the opening tag, never add it later.
- A short answer or one item needs no group. A table, code or a long paragraph goes outside the group, or in a \`wide\` child.
- One section is one child: wrap a heading with its text and list in one \`section\` or \`card\`, never loose siblings.

## Style

- When the point is the pattern in three or more comparable numbers, the Balanced and Rich response styles ask for an
  \`echarts\` chart (\`dev3-charts\` skill), not \`stats\` or a table of them.
- Short labels, numbers in \`stat-value\`, at most four stats in a row, tables of six columns or fewer.
- Colour means something: green done/good, yellow needs attention, red broken. Neutral otherwise.
- Do not wrap a whole answer in a block, and do not repeat in prose what the block already says.

## Recipes

${recipes}
`;
