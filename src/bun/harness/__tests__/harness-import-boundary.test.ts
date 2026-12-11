/**
 * The pi chunk costs nothing while unused only if nothing but the harness worker ever loads it
 * (design D1, "Packaging and version"). This fails on any new value import of pi, of
 * `pi-entry.ts`, or of the chunk file, outside the files allowed to touch them.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = resolve(__dirname, "../../../..");
const SRC = join(REPO, "src");

function sourceFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			if (name !== "node_modules") out.push(...sourceFiles(path));
		} else if (/\.(ts|tsx)$/.test(name)) out.push(path);
	}
	return out;
}

/** Imports that would execute pi: `import … from`, `export … from`, `import()`, `require()`. Type-only forms are erased. */
function valueImports(source: string, target: RegExp): string[] {
	const found: string[] = [];
	const forms = [
		/^\s*import\s+(?!type\s)[^;]*?from\s+["']([^"']+)["']/gm,
		/^\s*import\s+["']([^"']+)["']/gm,
		/^\s*export\s+(?!type\s)[^;]*?from\s+["']([^"']+)["']/gm,
		/(?<!typeof\s)\bimport\(\s*["']([^"']+)["']\s*\)/g,
		/\brequire\(\s*["']([^"']+)["']\s*\)/g,
	];
	for (const form of forms) {
		for (const match of source.matchAll(form)) if (target.test(match[1])) found.push(match[1]);
	}
	return found;
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(REPO, path), source: readFileSync(path, "utf8") }));

describe("the pi import boundary", () => {
	it("imports @earendil-works only from pi-entry.ts (the chunk's entry) and the test fixtures", () => {
		const offenders = files
			.filter(({ path }) => path !== "src/bun/harness/pi-entry.ts" && !path.startsWith("src/bun/harness/__tests__/fixtures/"))
			.filter(({ source }) => valueImports(source, /^@earendil-works\//).length > 0)
			.map(({ path }) => path);
		expect(offenders).toEqual([]);
	});

	it("never imports pi-entry.ts as a value: it is a build input, not a module the app loads", () => {
		const offenders = files.filter(({ source }) => valueImports(source, /pi-entry/).length > 0).map(({ path }) => path);
		expect(offenders).toEqual([]);
	});

	it("loads the chunk file only from the harness worker", () => {
		const loaders = files
			.filter(({ source }) => /\bimport\(\s*(config\.chunkPath|[^)"']*pi-sdk)/.test(source))
			.map(({ path }) => path);
		expect(loaders).toEqual(["src/bun/workers/harness-worker.ts"]);
	});

	it("keeps the main process's entry points off the harness worker's code", () => {
		for (const entry of ["src/bun/index.ts", "src/bun/headless-entry.ts"]) {
			const source = files.find((f) => f.path === entry)?.source ?? "";
			expect(valueImports(source, /harness\/(turn|pi-entry)|workers\/harness-worker/)).toEqual([]);
		}
	});
});
