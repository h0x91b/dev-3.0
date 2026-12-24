import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { configureTestIsolation } from "./test-isolation";
import { ciRetry } from "./test-retry";
import { testTierPlugin } from "./test-tier-reporter";
import { transformCache, transformCachePlugin } from "./test-transform-cache";
import { tierExcludes } from "./test-tiers";
import { resolveMaxWorkers, resolveVmMemoryLimit } from "./test-workers";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));
configureTestIsolation("mainview", repoRoot);

export default defineConfig({
	plugins: [react(), testTierPlugin(repoRoot), transformCachePlugin(repoRoot)],
	test: {
		retry: ciRetry,
		maxWorkers: resolveMaxWorkers("mainview"),
		exclude: [...configDefaults.exclude, ...tierExcludes("mainview")],
		root: "src/mainview",
		environment: "happy-dom",
		// One happy-dom window per worker instead of one per file: about half the CPU.
		// test-realm-guard.ts restores what a file patched. decisions/2026/11/25/renderer-tests-on-vm-threads.md
		pool: "vmThreads",
		vmMemoryLimit: resolveVmMemoryLimit(),
		globals: true,
		experimental: transformCache(repoRoot),
		setupFiles: ["./test-setup.ts"],
		globalSetup: [fileURLToPath(new URL("./test-global-setup.ts", import.meta.url))],
	},
});
