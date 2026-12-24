import { createHash } from "node:crypto";
import { readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Plugin } from "vitest/config";

/**
 * Vitest's on-disk cache of transformed modules, local runs only.
 * Why, and what it can get wrong: `decisions/2026/12/24/transform-cache-for-local-tests.md`.
 */

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const RESOLVED_SUFFIXES = ["", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".json", "/index.ts", "/index.tsx", "/index.js"];
const RELATIVE_SPECIFIER = /(["'`])(\.{1,2}\/[^"'`\n]+)\1/g;

/** One folder per week: old entries go as a whole, and never under a run that is reading them. */
export function transformCacheDir(repoRoot: string, now: number = Date.now()): string {
	return join(repoRoot, "node_modules/.cache/dev3-vitest", String(Math.floor(now / WEEK_MS)));
}

export function dropOldTransformCaches(current: string): void {
	const parent = dirname(current);
	const keepFrom = Number(current.slice(parent.length + 1)) - 1;
	try {
		for (const name of readdirSync(parent)) {
			if (Number(name) < keepFrom) rmSync(join(parent, name), { recursive: true, force: true });
		}
	} catch {}
}

/**
 * The files this module's relative imports point at. Vitest keys an entry by the module's own
 * content only, so a dependency that moved (`dep.ts` to `dep/index.ts`) kept its old address.
 */
export function relativeImportTargets(id: string, sourceCode: string): string {
	const from = dirname(id.split("?")[0]);
	const hash = createHash("sha1");
	for (const [, , specifier] of sourceCode.matchAll(RELATIVE_SPECIFIER)) {
		const base = resolve(from, specifier.split("?")[0]);
		const suffix = RESOLVED_SUFFIXES.find((end) => statSync(base + end, { throwIfNoEntry: false })?.isFile());
		hash.update(`${specifier}\0${suffix ?? "missing"}\0`);
	}
	return hash.digest("hex");
}

export function transformCache(repoRoot: string, env: NodeJS.ProcessEnv = process.env) {
	const fsModuleCachePath = transformCacheDir(repoRoot);
	return env.CI ? {} : { fsModuleCache: true, fsModuleCachePath };
}

export function transformCachePlugin(repoRoot: string): Plugin {
	return {
		name: "dev3-test-transform-cache",
		configureVitest({ vitest, experimental_defineCacheKeyGenerator }) {
			if (!vitest.config.experimental.fsModuleCache) return;
			dropOldTransformCaches(transformCacheDir(repoRoot));
			experimental_defineCacheKeyGenerator(({ id, sourceCode }) => relativeImportTargets(id, sourceCode));
		},
	};
}
