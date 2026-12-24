import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import { harnessSkillBodyFor, SKILL_INLINE_UI_BLOCKS_HARNESS } from "../../../shared/agent-skill-content";
import { HARNESS_UI_BLOCK_RECIPES, HARNESS_UI_BLOCKS_SKILL_CONTENT } from "../../../shared/harness-ui-blocks-skill";
import { responseStyleInstruction } from "../../../shared/harness-response-style";
import { BLOCK_CLASSES, sanitizeBlock } from "../inline-blocks/sanitize";

const cwd = process.cwd();
const mainviewRoot = cwd.endsWith(join("src", "mainview")) ? cwd : resolve(cwd, "src/mainview");
const blockCss = readFileSync(resolve(mainviewRoot, "harness/inline-blocks/inline-blocks.css"), "utf8");

/** Class-like tokens in backticks: `card`, `stat-delta up|down`, `li.done|active` (the part after the dot). */
function taughtClasses(text: string): string[] {
	const tokens = [...text.matchAll(/`([^`]+)`/g)].flatMap((m) => m[1].startsWith("<media") ? [] : m[1].split(/[\s|>/]+/));
	return tokens
		.map((token) => token.replace(/^(?:ul|ol|li|dl|div|span)\./, ""))
		.filter((token) => /^[a-z][a-z0-9-]*$/.test(token) && !["dev3", "table", "script", "style", "a", "code", "strong", "href", "http", "https", "mailto", "dev3-ui-blocks"].includes(token));
}

const section = (name: string) => (name === "Intro" ? HARNESS_UI_BLOCKS_SKILL_CONTENT.split("## ")[0] : HARNESS_UI_BLOCKS_SKILL_CONTENT.split(`## ${name}\n`)[1].split("\n## ")[0]);

/** What the text must still say, by section: the rules of the version with fifteen recipes, one pattern each. */
const RULES: Record<string, RegExp[]> = {
	Intro: [/at a glance/, /Reasoning stays prose/, /A report for the user stays in the reply/, /artifact is only for other people, on request, or for a page with filters, a form or live data/, /One or two blocks/],
	"Fence rules": [
		/never ``` inside/, /`<script>`, `<style>`, `style=`, `on\*=`, iframes, SVG, forms or buttons/, /never `<img>`, `<video>` or `<audio>`/, /unknown tags keep their text, unknown classes and attributes vanish/,
		/nothing left, or over ~24 KB, shows as its source/, /`https:` or `http:` only/, /new tab/, /no class, never in a pill/, /host shown after it unless/, /`seq:12`, `pr:7`\), not in `<code>` or links/, /as soon as it closes, a table only when whole/, /matters most first/,
	],
	Classes: [/green when plain/, /neutral when plain/, /accent when plain/, /first `<strong>` is its heading/, /`done\|active\|failed\|skipped`/, /scrolls sideways/, /starting with `<span class="dot">/, /right-aligned figure \(on its header too\)/],
	Media: [
		/always quoted/, /worktree path .* shown at once/, /until the user clicks Load/, /never say "as you can see"/, /matters in words too/, /Always write `alt`/, /signed or extensionless/, /real type wins/, /form one gallery/, /previous\/next/, /never on their own/,
		/redirects to another host \(GitHub attachments do\), `http:`, bare IPs, local network names, `data:`, `file:`/, /dev-server page is a link/, /signed link expires: save the file/, /over 4 MB/, /At most 24 files/, /Not inside a link, `summary` or pill/, /`dev3 show-image` or `show-media`/,
	],
	Style: [/three or more comparable numbers is an `echarts` chart \(`dev3-charts` skill\)/, /at most four stats/, /six columns or fewer/, /green done\/good, yellow needs attention, red broken, else neutral/, /Never wrap a whole answer/, /repeat in prose/],
};

describe("what the agent is taught matches what the renderer keeps", () => {
	it.each(HARNESS_UI_BLOCK_RECIPES.map((recipe) => [recipe.title, recipe.html]))("the %s recipe loses nothing to the allowlist", (_title, html) => {
		const block = sanitizeBlock(html);
		expect(block.ok).toBe(true);
		expect(block.ok && block.stripped).toBe(0);
	});

	it("the class list names exactly the allowlist's classes", () => {
		const named = new Set(taughtClasses(section("Classes").replace("A plain `<table>`", "").replaceAll("`dt`/`dd`", "").replaceAll("`li`", "").replaceAll('`<span class="dot"></span>`', "`dot`")));
		// `wide` belongs to a group's child, so the Groups section names it, with `pair`.
		for (const name of taughtClasses("`pair` `wide`")) if (section("Groups").includes(name)) named.add(name);
		expect([...named].sort()).toEqual([...BLOCK_CLASSES].sort());
	});

	it("the tag and attribute lists are the renderer's own", () => {
		const tags = /^Tags: `([^`]+)`$/m.exec(HARNESS_UI_BLOCKS_SKILL_CONTENT)![1].split(" ");
		for (const tag of tags.filter((each) => each !== "media")) {
			const html = /^(caption|thead|tbody|tfoot|tr|t[hd])$/.test(tag) ? `<table><${tag}>x</${tag}></table>` : `<${tag}>x</${tag}>`;
			const block = sanitizeBlock(tag === "a" ? '<a href="https://x.dev">x</a>' : html);
			expect(block.ok ? block.stripped : tag === "br", tag).toBe(tag === "br" && !block.ok ? true : 0);
		}
		const attributes = `<ol start="2"><li class="done" title="t" aria-label="l" dir="ltr">x</li></ol><table><tr><th scope="col" colspan="2" rowspan="1">x</th></tr></table><progress value="1" max="2"></progress><details open>x</details><a href="https://x.dev">x</a><media src="a.png" alt="a" type="image" />`;
		expect(sanitizeBlock(attributes)).toMatchObject({ ok: true, stripped: 0 });
		for (const [, name] of attributes.matchAll(/ ([a-z-]+)(?==| *>)/g)) expect(HARNESS_UI_BLOCKS_SKILL_CONTENT, name).toContain(`\`${name}\``);
	});

	it("keeps every rule of the long version, and stays small enough to be in every request", () => {
		for (const [name, rules] of Object.entries(RULES)) for (const rule of rules) expect(section(name), `${name}: ${rule}`).toMatch(rule);
		// About 1.8k tokens: each one is paid for on every request of nearly every chat. Cut words before raising it.
		expect(HARNESS_UI_BLOCKS_SKILL_CONTENT.split(/\n---\n/)[1].trim().length).toBeLessThanOrEqual(6_800);
	});

	it("the system prompt says dev3 keeps the catalog in the chat, sends nobody to read it, and only Minimal loads it", () => {
		expect(SKILL_INLINE_UI_BLOCKS_HARNESS).toContain("dev3 itself keeps its text in this conversation");
		expect(SKILL_INLINE_UI_BLOCKS_HARNESS).not.toMatch(/\b(read|load) the/i);
		expect(responseStyleInstruction("minimal")).toContain("load the `dev3-ui-blocks` skill before your first");
		for (const level of ["balanced", "rich"] as const) expect(responseStyleInstruction(level)).not.toContain("dev3-ui-blocks");
	});

	it("only the harness protocol carries the section", () => {
		expect(harnessSkillBodyFor("worktree")).toContain(SKILL_INLINE_UI_BLOCKS_HARNESS);
		expect(harnessSkillBodyFor("shared-folder")).toContain(SKILL_INLINE_UI_BLOCKS_HARNESS);
	});
});

describe("groups: side-by-side sections in one reply", () => {
	const start = blockCss.indexOf(".dev3-ui.dev3-block .group {");
	const groupCss = blockCss.slice(start, blockCss.indexOf("/* On a pane wider than prose", start));

	it("the skill teaches when to group and when not", () => {
		const groups = section("Groups");
		expect(groups).toContain("fits 3, 2 or 1 across to the pane, in source order: never guess the screen size or repeat content");
		expect(groups).toMatch(/two or three independent siblings of one kind and similar length \(options, findings, risks, areas, workstreams, states\)/);
		expect(groups).toMatch(/one `card`, `callout` or `section` wrapping its own heading.*never loose siblings/);
		expect(groups).toMatch(/Steps, cause and effect.*stays prose/);
		expect(groups).toMatch(/table, code or a long paragraph goes outside, or in a child with `wide`/i);
		expect(groups).toMatch(/Four or more: two groups or a table\. One item or a short answer: no group/);
		expect(groups).toMatch(/Exactly two .*: `<div class="group pair">`.*opening tag, never later/);
		expect(HARNESS_UI_BLOCK_RECIPES.find((recipe) => recipe.title === "Group")?.html).toMatch(/^<div class="group pair">/);
	});

	it("Balanced and Rich ask for groups while Minimal stays text-first", () => {
		for (const level of ["balanced", "rich"] as const) {
			const text = responseStyleInstruction(level);
			expect(text).toMatch(/related (but )?independent sections of the same kind/);
			expect(text).toContain("`group`");
			expect(text).toContain("`group pair` for exactly two");
			expect(text).toContain("`group pair` for exactly two");
			expect(text).toMatch(/tables and code (stay )?full width/);
		}
		expect(responseStyleInstruction("minimal")).not.toContain("group");
	});

	it("lays a group out from its own width, at most three across, never from how many children have arrived", () => {
		expect(groupCss).toMatch(/grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, max\(var\(--b-col-min\), \(100% - 2 \* var\(--b-col-gap\)\) \/ 3\)\), 1fr\)\)/);
		expect(groupCss.slice(0, groupCss.indexOf("}"))).toMatch(/max-inline-size: calc\(3 \* 48rem/);
		// A pair is named in the opening tag: halves of the row, never thirds, each column within the prose measure.
		expect(groupCss).toMatch(/\.group\.pair \{\n\tgrid-template-columns: repeat\(auto-fill, minmax\(min\(100%, max\(var\(--b-col-min\), \(100% - var\(--b-col-gap\)\) \/ 2\)\), 1fr\)\);\n\tmax-inline-size: calc\(2 \* 48rem/);
		// A pair is named in the opening tag: halves of the row, never thirds, each column within the prose measure.
		expect(groupCss).toMatch(/\.group\.pair \{\n\tgrid-template-columns: repeat\(auto-fill, minmax\(min\(100%, max\(var\(--b-col-min\), \(100% - var\(--b-col-gap\)\) \/ 2\)\), 1fr\)\);\n\tmax-inline-size: calc\(2 \* 48rem/);
		// A count-based rule would re-flow drawn cards as a streaming group grows.
		expect(groupCss).not.toMatch(/nth-child|nth-last-child|only-child|auto-fit|@media/);
	});
});

describe("stats: values line up across a visual row", () => {
	const start = blockCss.indexOf("@supports (grid-template-rows: subgrid)");
	const rule = blockCss.slice(start, blockCss.indexOf("\n}\n", start));

	it("the block stylesheet parses, so a stray brace can never drop the rules after it", () => {
		expect(() => postcss.parse(blockCss)).not.toThrow();
	});

	it("gives every canonical tile the row's own label, value and delta lines, with no fixed height", () => {
		expect(start).toBeGreaterThan(0);
		expect(rule).toMatch(/\.stat:not\(:has\(> :not\(\.stat-label, \.stat-value, \.stat-delta\)\)\) \{ grid-row: span 3; grid-template-rows: subgrid; row-gap: 0; \}/);
		// A row gap would cost a tile with no delta one empty line's worth of height.
		expect(rule).toMatch(/\.stats:has\(> \.stat\) \{ row-gap: 0;/);
		expect(rule).toMatch(/\.stat > \.stat-label \{ grid-row: 1; \}/);
		expect(rule).toMatch(/\.stat > \.stat-value \{ grid-row: 2; \}/);
		expect(rule).toMatch(/\.stat > \.stat-delta \{ grid-row: 3; \}/);
		expect(blockCss).not.toMatch(/\.stat(-label|-value)?\s*\{[^}]*[{;\s](min-height|height|line-clamp|-webkit-line-clamp)\s*:/);
	});

	it("the stat row recipe stays a canonical tile row", () => {
		const html = HARNESS_UI_BLOCK_RECIPES.find((recipe) => recipe.title === "Stats")!.html;
		for (const tile of html.match(/<div class="stat">.*?<\/div>/g)!) {
			expect(tile.replace(/<span class="stat-(label|value|delta)( (up|down))?">[^<]*<\/span>/g, "")).toBe('<div class="stat"></div>');
		}
	});
});
