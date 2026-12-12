// A dev3 conversation extension (extension API 1.3.0) in one prebuilt ESM file — no build step.
// `react` resolves to dev3's own copy (an import map), so it is not bundled.
import { createElement as h } from "react";

const CSS = `
.cx-table { border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
.cx-table th, .cx-table td { padding: 4px 10px; text-align: left; box-shadow: inset 0 -1px rgb(var(--border-default) / 0.6); }
.cx-table th { color: rgb(var(--text-tertiary)); font-weight: 600; }
.cx-scroll { overflow-x: auto; max-width: 100%; }
.cx-summary { margin: 0 0 4px; font-size: 12px; color: rgb(var(--text-tertiary)); }
.cx-summary[data-failed="true"] { color: rgb(var(--danger)); }
.cx-panel { padding: 12px 16px; font-size: 13px; color: rgb(var(--text-secondary)); }
.cx-panel li { display: flex; justify-content: space-between; gap: 12px; padding: 2px 0; font-variant-numeric: tabular-nums; }
`;

/** A naive CSV/TSV split: enough for a sample, not for quoted fields. */
function rows(code, separator) {
	return code.trim().split("\n").map((line) => line.split(separator));
}

function Table({ cells }) {
	const [head, ...body] = cells;
	return h(
		"div",
		{ className: "cx-scroll" },
		h("style", null, CSS),
		h(
			"table",
			{ className: "cx-table" },
			h("thead", null, h("tr", null, head.map((cell, i) => h("th", { key: i }, cell)))),
			h("tbody", null, body.map((row, r) => h("tr", { key: r }, row.map((cell, i) => h("td", { key: i }, cell))))),
		),
	);
}

/** "12 passed, 1 failed" out of a test runner's output, or null. */
function testCounts(output) {
	const passed = /(\d+) pass(?:ed|ing)?/i.exec(output);
	const failed = /(\d+) fail(?:ed|ing|ures?)?/i.exec(output);
	if (!passed && !failed) return null;
	return { passed: Number(passed?.[1] ?? 0), failed: Number(failed?.[1] ?? 0) };
}

function ToolTally({ messages, running }) {
	const counts = new Map();
	for (const message of messages) {
		// An approval record holds the calls dev3 ran after the user pressed Run.
		if (message.role !== "assistant" && message.role !== "approval") continue;
		for (const block of message.blocks) if (block.kind === "tool") counts.set(block.name, (counts.get(block.name) ?? 0) + 1);
	}
	const sorted = [...counts].sort((a, b) => b[1] - a[1]);
	return h(
		"div",
		{ className: "cx-panel" },
		h("style", null, CSS),
		h("p", null, running ? "The agent is working…" : `${sorted.length} tools used`),
		h("ul", null, sorted.map(([name, count]) => h("li", { key: name }, h("span", null, name), h("span", null, count)))),
	);
}

export default {
	name: "conversation-extras",
	inject: ["harnessMarkdownBlocks", "harnessToolRenderers", "harnessPanels"],
	apply(ctx) {
		// Returning null leaves the fence to the next renderer and finally to dev3's plain code block.
		ctx.harnessMarkdownBlocks.register({
			id: "conversation-extras:csv-table",
			languages: ["csv", "tsv"],
			render(block) {
				if (!block.complete) return null;
				const cells = rows(block.code, block.language === "tsv" ? "\t" : ",");
				return cells.length > 1 ? h(Table, { cells }) : null;
			},
		});
		// `next()` is dev3's own card: this wraps it, never hides it.
		ctx.harnessToolRenderers.register({
			id: "conversation-extras:test-summary",
			tools: ["bash"],
			render(call, next) {
				const counts = call.state === "done" || call.state === "failed" ? testCounts(call.output ?? "") : null;
				if (!counts || !/\btest\b/.test(String(call.args.command ?? ""))) return next();
				return h(
					"div",
					null,
					h("style", null, CSS),
					h("p", { className: "cx-summary", "data-failed": counts.failed > 0 }, `${counts.passed} passed, ${counts.failed} failed`),
					next(),
				);
			},
		});
		ctx.harnessPanels.register({
			id: "conversation-extras:tool-tally",
			title: { en: "Tool tally", ru: "Счёт инструментов", es: "Recuento de herramientas" },
			component: ToolTally,
		});
	},
};
