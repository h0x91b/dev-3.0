/**
 * The pi chunk costs nothing while unused only if nothing but the harness worker ever loads it
 * (design D1, "Packaging and version"). This fails on any new value import of pi, of
 * `pi-entry.ts`, or of the chunk file, outside the files allowed to touch them.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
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

/** Imports that would execute pi: `import … from`, `export … from`, `import()`, `require()`, `createRequire()()`. Type-only forms are erased. */
function valueImports(source: string, target: RegExp): string[] {
	const found: string[] = [];
	const forms = [
		/^\s*import\s+(?!type\s)[^;]*?from\s+["']([^"']+)["']/gm,
		/^\s*import\s+["']([^"']+)["']/gm,
		/^\s*export\s+(?!type\s)[^;]*?from\s+["']([^"']+)["']/gm,
		/(?<!typeof\s)\bimport\(\s*["']([^"']+)["']\s*\)/g,
		/\brequire\(\s*["']([^"']+)["']\s*\)/g,
		/(?<!typeof\s)\bimport\(\s*`([^`$]+)`\s*\)/g,
		/\bcreateRequire\([^)]*\)\(\s*["'`]([^"'`$]+)["'`]\s*\)/g,
	];
	for (const form of forms) {
		for (const match of source.matchAll(form)) if (target.test(match[1])) found.push(match[1]);
	}
	return found;
}

const SELF = "src/bun/harness/__tests__/harness-import-boundary.test.ts";
const files = sourceFiles(SRC)
	.map((path) => ({ path: relative(REPO, path), source: readFileSync(path, "utf8") }))
	.filter(({ path }) => path !== SELF);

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
			.filter(({ source }) => /\bimport\(\s*(?:pathToFileURL\(\s*)?(config\.chunkPath|[^)"']*pi-sdk)/.test(source))
			.map(({ path }) => path);
		expect(loaders).toEqual(["src/bun/workers/harness-worker.ts"]);
	});

	it("catches the less common forms too: a template-literal import() and createRequire()()", () => {
		const pi = /^@earendil-works\//;
		expect(valueImports("const m = await import(`@earendil-works/pi-coding-agent`);", pi)).toHaveLength(1);
		expect(valueImports('const pi = createRequire(import.meta.url)("@earendil-works/pi-coding-agent");', pi)).toHaveLength(1);
		expect(valueImports('import type { X } from "@earendil-works/pi-coding-agent";', pi)).toEqual([]);
	});

	// The regexes cannot see an import through a variable; the bundler can. What ships is what counts.
	it("bundles the app's entry points and the harness worker with no pi code in them", () => {
		const out = mkdtempSync(join(tmpdir(), "dev3-pi-boundary-"));
		try {
			const entries = ["src/bun/index.ts", "src/bun/headless-entry.ts", "src/bun/workers/harness-worker.ts"];
			const build = spawnSync(
				"bun",
				["build", ...entries, "--target", "bun", "--outdir", out, "--external", "electrobun", "--external", "electrobun/*"],
				{ cwd: REPO, encoding: "utf8" },
			);
			expect(build.status, build.stderr).toBe(0);
			for (const bundle of ["index.js", "headless-entry.js", "workers/harness-worker.js"]) {
				const code = readFileSync(join(out, bundle), "utf8");
				expect(code.length, bundle).toBeGreaterThan(1_000);
				expect(code.includes("function createAgentSession("), `${bundle} carries pi`).toBe(false);
			}
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	}, 60_000);

	it("keeps the main process's entry points off the harness worker's code", () => {
		for (const entry of ["src/bun/index.ts", "src/bun/headless-entry.ts"]) {
			const source = files.find((f) => f.path === entry)?.source ?? "";
			expect(valueImports(source, /harness\/(turn|pi-entry)|workers\/harness-worker/)).toEqual([]);
		}
	});
});
