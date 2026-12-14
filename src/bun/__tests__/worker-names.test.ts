import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HOST_SOURCES = [join(__dirname, ".."), join(__dirname, "../../cli"), join(__dirname, "../../shared")];
const LINUX_THREAD_NAME_MAX = 15;

function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === "__tests__" || entry.name === "node_modules" ? [] : sourceFiles(path);
		return /\.tsx?$/.test(entry.name) ? [path] : [];
	});
}

/** The text of each `new Worker(...)` call outside comments, from the opening paren to its match. */
function workerCalls(source: string): string[] {
	const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
	const calls: string[] = [];
	for (const match of text.matchAll(/new Worker\(/g)) {
		const start = match.index! + match[0].length;
		let depth = 1;
		let end = start;
		while (end < text.length && depth > 0) {
			if (text[end] === "(") depth += 1;
			else if (text[end] === ")") depth -= 1;
			end += 1;
		}
		calls.push(text.slice(start, end - 1));
	}
	return calls;
}

describe("worker names", () => {
	const calls = HOST_SOURCES.flatMap(sourceFiles).flatMap((file) => workerCalls(readFileSync(file, "utf8")).map((call) => ({ file, call })));
	const names = calls.map(({ call }) => /\bname:\s*"(dev3-[^"]*)"/.exec(call)?.[1]);

	it("finds the dev3 Workers", () => {
		expect(calls.length).toBeGreaterThanOrEqual(5);
	});

	it("gives every dev3 Worker a dev3- name literal", () => {
		expect(calls.filter((_, i) => names[i] === undefined).map(({ file }) => file)).toEqual([]);
	});

	it("uses distinct names that fit a Linux thread name", () => {
		expect(new Set(names).size).toBe(names.length);
		for (const name of names) expect(name!.length).toBeLessThanOrEqual(LINUX_THREAD_NAME_MAX);
	});
});
