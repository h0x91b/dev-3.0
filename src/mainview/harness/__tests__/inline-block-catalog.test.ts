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

describe("what the agent is taught matches what the renderer keeps", () => {
	it.each(HARNESS_UI_BLOCK_RECIPES.map((recipe) => [recipe.title, recipe.html]))("the %s recipe loses nothing to the allowlist", (_title, html) => {
		const block = sanitizeBlock(html);
		expect(block.ok).toBe(true);
		expect(block.ok && block.stripped).toBe(0);
	});

	it("every class the cheat sheet names is on the allowlist", () => {
		const classes = taughtClasses(SKILL_INLINE_UI_BLOCKS_HARNESS);
		expect(classes.length).toBeGreaterThan(10);
		for (const name of classes) expect(BLOCK_CLASSES.has(name), name).toBe(true);
	});

	it("every class the skill's catalog table names is on the allowlist, and the table names them all", () => {
		const table = HARNESS_UI_BLOCKS_SKILL_CONTENT.split("## Class catalog")[1].split("## Media")[0];
		const rows = table.split("\n").filter((line) => line.startsWith("| `"));
		const named = new Set(rows.flatMap((row) => taughtClasses(row.split(" | ")[0])));
		for (const name of named) expect(BLOCK_CLASSES.has(name), name).toBe(true);
		for (const name of BLOCK_CLASSES) expect(named.has(name) || table.includes(name), name).toBe(true);
	});

	it("only the harness protocol carries the cheat sheet", () => {
		expect(harnessSkillBodyFor("worktree")).toContain(SKILL_INLINE_UI_BLOCKS_HARNESS);
		expect(harnessSkillBodyFor("shared-folder")).toContain(SKILL_INLINE_UI_BLOCKS_HARNESS);
	});
});

describe("groups: side-by-side sections in one reply", () => {
	const start = blockCss.indexOf(".dev3-ui.dev3-block .group {");
	const groupCss = blockCss.slice(start, blockCss.indexOf("/* On a pane wider than prose", start));

	it("the skill teaches when to group and when not, with recipes for options, findings and workstreams", () => {
		const groups = HARNESS_UI_BLOCKS_SKILL_CONTENT.split("## Groups")[1].split("## Style")[0];
		expect(groups).toContain("three across on a wide chat pane, two plus one on a medium one");
		expect(groups).toMatch(/never guess the screen size/);
		expect(groups).toMatch(/Steps, cause and effect.*stays prose/);
		expect(groups).toMatch(/table, code or a long paragraph goes outside the group/i);
		const titles = HARNESS_UI_BLOCK_RECIPES.filter((recipe) => recipe.html.startsWith('<div class="group">')).map((recipe) => recipe.title);
		expect(titles).toEqual(["Grouped options", "Grouped findings", "Grouped workstreams"]);
		expect(HARNESS_UI_BLOCK_RECIPES.find((recipe) => recipe.title === "Grouped pair")?.html).toMatch(/^<div class="group pair">/);
		expect(groups).toMatch(/Exactly two .* is `<div class="group pair">`/);
		expect(HARNESS_UI_BLOCK_RECIPES.find((recipe) => recipe.title === "Grouped pair")?.html).toMatch(/^<div class="group pair">/);
		expect(groups).toMatch(/Exactly two .* is `<div class="group pair">`/);
	});

	it("the system prompt names the class, and Balanced and Rich ask for groups while Minimal stays text-first", () => {
		expect(SKILL_INLINE_UI_BLOCKS_HARNESS).toContain("`group` (2–3 related sections side by side");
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
		const html = HARNESS_UI_BLOCK_RECIPES.find((recipe) => recipe.title === "Stat row")!.html;
		for (const tile of html.match(/<div class="stat">.*?<\/div>/g)!) {
			expect(tile.replace(/<span class="stat-(label|value|delta)( (up|down))?">[^<]*<\/span>/g, "")).toBe('<div class="stat"></div>');
		}
	});
});
