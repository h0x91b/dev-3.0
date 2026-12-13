// A dev3 agent part (extension API 1.4.0): a pi extension, in one file, that every dev3 task turn loads.
// It may import node builtins and the pi packages dev3 bundles, nothing else: no sibling files, no npm packages.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SKIP = new Set([".git", "node_modules", "dist", "build"]);
const MAX_FILES = 5000;

function countTodos(root) {
	const found = [];
	let files = 0;
	const walk = (dir) => {
		for (const name of readdirSync(dir)) {
			if (SKIP.has(name) || files >= MAX_FILES) continue;
			const path = join(dir, name);
			const info = statSync(path);
			if (info.isDirectory()) walk(path);
			else if (info.isFile() && info.size < 1_000_000) {
				files += 1;
				readFileSync(path, "utf8")
					.split("\n")
					.forEach((line, index) => {
						if (/\bTODO\b/.test(line)) found.push(`${relative(root, path)}:${index + 1}: ${line.trim().slice(0, 120)}`);
					});
			}
		}
	};
	walk(root);
	return found;
}

export default function (pi) {
	pi.registerTool({
		name: "count_todos",
		label: "Count TODOs",
		description: "Lists the TODO comments in the task's worktree, with file and line.",
		parameters: { type: "object", properties: {} },
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			const todos = countTodos(ctx.cwd);
			const text = todos.length === 0 ? "No TODOs." : `${todos.length} TODOs:\n${todos.slice(0, 200).join("\n")}`;
			return { content: [{ type: "text", text }], details: {} };
		},
	});
}
