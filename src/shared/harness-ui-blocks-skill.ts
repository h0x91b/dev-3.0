/**
 * The `dev3-ui-blocks` skill: the full catalog of the ```dev3 inline UI block, for dev3's own harness only (the
 * harness-only skill dir, never `~/.agents/skills`, where terminal agents would print the fence raw). It is in every
 * request of a chat whose response style uses blocks (`skill-lifecycle.ts`), so its size is capped by a test. The
 * renderer's allowlist is `src/mainview/harness/inline-blocks/sanitize.ts`; a test renders every example through it.
 */

export const HARNESS_UI_BLOCKS_SKILL_NAME = "dev3-ui-blocks";

/** The examples, verbatim as an agent writes them inside the fence: each shows nesting the class list cannot. */
export const HARNESS_UI_BLOCK_RECIPES: readonly { title: string; html: string }[] = [
	{
		title: "Status card",
		html: `<div class="card">
  <div class="spread"><span class="title">Release v1.68.0</span><span class="status"><span class="dot"></span>Ready</span></div>
  <dl class="kv"><dt>Tests</dt><dd>4,812 passed · 0 failed</dd><dt>Bundle</dt><dd>14.2 MB <span class="text up">−0.3 MB</span></dd></dl>
  <div class="spread"><span>Coverage</span><span class="num muted">82%</span></div><progress class="success" value="82" max="100"></progress>
</div>`,
	},
	{
		title: "Stats",
		html: `<div class="stats">
  <div class="stat"><span class="stat-label">Cold start</span><span class="stat-value">412 ms</span><span class="stat-delta up">−18% vs main</span></div>
  <div class="stat"><span class="stat-label">Memory</span><span class="stat-value">186 MB</span></div>
</div>`,
	},
	{
		title: "Steps",
		html: `<ol class="steps">
  <li class="done"><strong>Rebase</strong> <span class="muted">· no conflicts</span></li>
  <li class="active"><strong>Open the PR</strong></li>
</ol>`,
	},
	{
		title: "Group",
		html: `<div class="group pair">
  <div class="card">
    <div class="eyebrow">Option A · recommended</div>
    <h3>Dedupe by id</h3>
    <p class="muted">Exactly once, as the user sees it.</p>
    <div class="row"><span class="pill success">Small</span><span class="pill">2 files</span></div>
  </div>
  <div class="callout warning"><strong>Option B</strong><p>Duplicates after a crash.</p></div>
</div>`,
	},
	{
		title: "Comparison",
		html: `<table>
  <thead><tr><th></th><th class="pick">Own renderer</th><th>iframe</th></tr></thead>
  <tbody><tr><th>Follows the theme</th><td class="pick good">Yes</td><td class="bad">No</td></tr></tbody>
</table>`,
	},
];

const examples = HARNESS_UI_BLOCK_RECIPES.map(({ html }) => html).join("\n");

export const HARNESS_UI_BLOCKS_SKILL_CONTENT = `---
name: ${HARNESS_UI_BLOCKS_SKILL_NAME}
description: "The catalog of dev3's inline UI blocks: tags, classes, limits and examples for a fenced dev3 block, with pictures, video and audio. dev3 keeps it in your context while the response style is Balanced or Rich; under Minimal, load it before your first block."
---

# dev3 inline UI blocks

dev3 draws a fenced block tagged \`dev3\` as real UI in your reply, in the user's theme. Use it for state a person takes in at a glance. Reasoning stays prose. One or two blocks in a reply is plenty. A report may take more.

A report for the user stays in the reply. A dev3 artifact is only for other people, on request, or for a page with filters, a form or live data; if off here, only on request. Never repeat a reply in one.

## Fence rules

- Static HTML only, and never \`\`\` inside (it ends the fence). No \`<script>\`, \`<style>\`, \`style=\`, \`on*=\`, iframes, SVG, forms or buttons; \`<media>\`, never \`<img>\`, \`<video>\` or \`<audio>\`.
- Anything not listed here is removed without a trace: unknown tags keep their text, unknown classes and attributes vanish. A block with nothing left, or over ~24 KB, shows as its source.
- Links: \`<a href>\`, \`https:\` or \`http:\` only, opening in a new tab. Always plain underlined text (no class, never in a pill), with the host shown after it unless the text names it.
- Write task and PR refs as plain text (\`seq:12\`, \`pr:7\`), not in \`<code>\` or links: they become ref chips.
- Each element is drawn as soon as it closes, a table only when whole: put what matters most first.

Tags: \`div span p br hr section header footer h2 h3 h4 strong b em i u s small sub sup abbr code kbd pre blockquote a ul ol li dl dt dd table caption thead tbody tfoot tr th td progress details summary media\`

Attributes: \`class\`, \`title\`, \`aria-label\`, \`dir\` anywhere; \`href\` on \`a\`; \`start\` on \`ol\`; \`colspan\`/\`rowspan\` on cells; \`scope\` on \`th\`; \`value\`/\`max\` on \`progress\`; \`open\` on \`details\`; \`src\`, \`alt\`, \`type\` on \`media\`.

## Classes

- Any element: \`title\` block heading, \`eyebrow\` small caps label, \`muted\` secondary, \`small\`, \`num\` tabular figures, \`mono\`
- div: \`card\` raised panel, the usual frame; \`row\` wrapping line of pills; \`spread\` title left, status right; \`stack\` even vertical gaps; \`grid\` columns of many small cards; \`group\` 2–3 sections side by side
- div \`callout info|success|warning|danger\`: tinted note, a first \`<strong>\` is its heading
- div \`stats\` > \`stat\`: metric tiles of \`stat-label\`, \`stat-value\`, \`stat-delta up|down\`
- span \`text success|warning|danger|accent|up|down\`: coloured text (\`up\` green, \`down\` red)
- span \`pill success|warning|danger|accent\`: rounded label, neutral when plain
- span \`status warning|danger|accent|neutral\`: chip, green when plain, starting with \`<span class="dot"></span>\`; \`dot\` takes a tone too
- dl \`kv\`: \`dt\`/\`dd\` facts with dividers
- ul \`checklist\` (check marks), ol \`steps\` (numbered timeline): \`li\` takes \`done|active|failed|skipped\`
- th, td: \`num\` right-aligned figure (on its header too), \`pick\` highlighted column, \`good\` green, \`bad\` red, \`muted\`
- progress: \`success|warning|danger\`, accent when plain

A plain \`<table>\` gets a frame and scrolls sideways when too wide.

## Media

\`<media src="…" alt="What it shows" />\` shows one picture, video, sound or 3D model (GLB, glTF, FBX, OBJ, STL, PLY, USDZ, DAE, 3MF).

- \`src\`, always quoted: a worktree path (\`shots/after.png\`), shown at once and so preferred, or an \`https:\` link, only a card naming its host until the user clicks Load: never say "as you can see" about it, and put what matters in words too.
- Always write \`alt\`: the user reads it before loading, under the file and in the viewer.
- \`type="image|video|audio|model"\` only when the name does not say (a signed or extensionless URL). A hint: the file's real type wins.
- Neighbouring \`<media>\` form one gallery. Pictures and videos open in the task's media viewer, where the user can mark them and comment to you; video and audio play in place, never on their own. A 3D model shows its picture and opens there; it must be a worktree file, with its .bin, .mtl and textures beside it.
- Refused: a link that redirects to another host (GitHub attachments do), \`http:\`, bare IPs, local network names, \`data:\`, \`file:\`. A dev-server page is a link, not media. A signed link expires: save the file into the worktree if it should last.
- A worktree picture over 4 MB is not shown. At most 24 files in a block. Not inside a link, \`summary\` or pill.
- A worktree file you show is also kept in the task's Media: no \`dev3 show-image\` or \`show-media\` for it, except to call the user from outside the chat.

## Groups

\`<div class="group">\` holds two or three independent siblings of one kind and similar length (options, findings, risks, areas, workstreams, states), each one \`card\`, \`callout\` or \`section\` wrapping its own heading, text, list and pills, never loose siblings. dev3 fits 3, 2 or 1 across to the pane, in source order: never guess the screen size or repeat content for a layout.

- Exactly two (for/against, before/after): \`<div class="group pair">\`, halves of the row; write it in the opening tag, never later. Four or more: two groups or a table. One item or a short answer: no group.
- Steps, cause and effect, an argument or anything read in order stays prose, \`steps\` or a list.
- A table, code or a long paragraph goes outside, or in a child with \`wide\` (the whole row; tables and \`pre\` take it anyway).

## Style

- The pattern in three or more comparable numbers is an \`echarts\` chart (\`dev3-charts\` skill) under Balanced and Rich, not \`stats\` or a table.
- Short labels, numbers in \`stat-value\`, at most four stats in a row, tables of six columns or fewer.
- Colour means something: green done/good, yellow needs attention, red broken, else neutral.
- Never wrap a whole answer in a block or repeat in prose what it says.

## Examples

\`\`\`\`
\`\`\`dev3
${examples}
\`\`\`
\`\`\`\`
`;
