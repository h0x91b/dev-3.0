import { describe, expect, it } from "vitest";
import { harnessSkillBodyFor, SKILL_INLINE_UI_BLOCKS_HARNESS } from "../../../shared/agent-skill-content";
import { HARNESS_UI_BLOCK_RECIPES, HARNESS_UI_BLOCKS_SKILL_CONTENT } from "../../../shared/harness-ui-blocks-skill";
import { BLOCK_CLASSES, sanitizeBlock } from "../inline-blocks/sanitize";

/** Class-like tokens in backticks: `card`, `stat-delta up|down`, `li.done|active` (the part after the dot). */
function taughtClasses(text: string): string[] {
	const tokens = [...text.matchAll(/`([^`]+)`/g)].flatMap((m) => m[1].split(/[\s|>/]+/));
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
		const table = HARNESS_UI_BLOCKS_SKILL_CONTENT.split("## Class catalog")[1].split("## Style")[0];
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
