import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dropOldTransformCaches, relativeImportTargets, transformCache, transformCacheDir } from "../../../test-transform-cache";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-transform-cache-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("transform cache of local test runs", () => {
	it("keys a module by where its relative imports resolve", () => {
		const key = () => relativeImportTargets(join(dir, "mid.ts"), 'export * from "./dep";\nawait import("./lazy");');
		const missing = key();
		mkdirSync(join(dir, "dep"));
		writeFileSync(join(dir, "dep/index.ts"), "");
		const folder = key();
		writeFileSync(join(dir, "dep.ts"), "");
		const file = key();
		writeFileSync(join(dir, "lazy.tsx"), "");
		expect(new Set([missing, folder, file, key()]).size).toBe(4);
		writeFileSync(join(dir, "unrelated.ts"), "");
		expect(key()).toBe(key());
	});

	it("is off on CI and on in every local config", () => {
		expect(transformCache(dir, { CI: "true" })).toEqual({});
		expect(transformCache(dir, {})).toMatchObject({ fsModuleCache: true });
		for (const config of ["vitest.config.ts", "vitest.config.bun.ts", "vitest.config.cli.ts"]) {
			const source = readFileSync(join(import.meta.dirname, "../../..", config), "utf8");
			expect(source, config).toContain("experimental: transformCache(repoRoot)");
			expect(source, `${config} caches without the safe key`).toContain("transformCachePlugin(repoRoot)");
		}
	});

	it("drops the caches of past weeks, but not last week's, which a run may still read", () => {
		const week = 7 * 24 * 60 * 60 * 1000;
		const caches = [0, 1, 2].map((ago) => transformCacheDir(dir, 100 * week - ago * week));
		for (const cache of caches) mkdirSync(cache, { recursive: true });
		dropOldTransformCaches(caches[0]);
		expect(caches.map((cache) => existsSync(cache))).toEqual([true, true, false]);
	});
});
