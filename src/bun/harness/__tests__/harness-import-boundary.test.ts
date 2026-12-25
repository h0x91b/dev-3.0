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

const SELF = "src/bun/harness/__tests__/harness-import-boundary.test.ts";
sourceFiles(SRC)
	.map((path) => ({ path: relative(REPO, path), source: readFileSync(path, "utf8") }))
	.filter(({ path }) => path !== SELF);

describe("the pi import boundary", () => {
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
});
