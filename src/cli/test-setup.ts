import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";

// Workers of one run share a sandbox, and suites rewrite stores under $HOME/.dev3.0: one HOME per file.
// Import no app module here: it would be cached before a suite's `vi.mock` can replace it.
const root = process.env.DEV3_TEST_ROOT;
if (!root) throw new Error("DEV3_TEST_ROOT was not configured by the Vitest config");
const home = mkdtempSync(join(root, "home-"));
mkdirSync(join(home, ".dev3.0"));
process.env.HOME = home;
