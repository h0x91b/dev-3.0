import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { configureTestIsolation } from "./test-isolation";
import { ciRetry } from "./test-retry";
import { testTierPlugin } from "./test-tier-reporter";
import { transformCache, transformCachePlugin } from "./test-transform-cache";
import { tierExcludes } from "./test-tiers";
import { resolveMaxWorkers } from "./test-workers";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));
configureTestIsolation("cli", repoRoot);

export default defineConfig({
	plugins: [testTierPlugin(repoRoot), transformCachePlugin(repoRoot)],
	test: {
		retry: ciRetry,
		maxWorkers: resolveMaxWorkers("cli"),
		exclude: [...configDefaults.exclude, ...tierExcludes("cli")],
		root: "src/cli",
		globals: true,
		experimental: transformCache(repoRoot),
		setupFiles: ["./test-setup.ts"],
		globalSetup: [fileURLToPath(new URL("./test-global-setup.ts", import.meta.url))],
	},
});
