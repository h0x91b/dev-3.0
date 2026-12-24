import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { configureTestIsolation } from "./test-isolation";
import { ciRetry } from "./test-retry";
import { testTierPlugin } from "./test-tier-reporter";
import { transformCache, transformCachePlugin } from "./test-transform-cache";
import { tierExcludes } from "./test-tiers";
import { resolveMaxWorkers, resolveVmMemoryLimit } from "./test-workers";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));
configureTestIsolation("bun", repoRoot);

const IN_MEMORY_HARNESS = "harness/__tests__/in-memory/**/*.test.ts";

export default defineConfig({
	plugins: [testTierPlugin(repoRoot), transformCachePlugin(repoRoot)],
	test: {
		retry: ciRetry,
		maxWorkers: resolveMaxWorkers("bun"),
		exclude: [...configDefaults.exclude, ...tierExcludes("bun")],
		// See decisions/2026/11/25/renderer-tests-on-vm-threads.md; test-realm-guard.ts restores per file.
		pool: "vmForks",
		vmMemoryLimit: resolveVmMemoryLimit(),
		root: "src/bun",
		globals: true,
		experimental: transformCache(repoRoot),
		setupFiles: ["./test-setup.ts"],
		globalSetup: [fileURLToPath(new URL("./test-global-setup.ts", import.meta.url))],
		projects: [
			{ extends: true, test: { name: "bun", exclude: [IN_MEMORY_HARNESS] } },
			// pi's own modules do not link inside a vm context.
			{ extends: true, test: { name: "harness-in-memory", include: [IN_MEMORY_HARNESS], pool: "forks" } },
		],
	},
});
