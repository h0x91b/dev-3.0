import { appendFileSync } from "node:fs";
import type { Reporter, TestModule } from "vitest/node";

/** Names each finished test file, so `test:quick` can tell what a stopped run left out. */
export default class QuickProgressReporter implements Reporter {
	onTestModuleEnd(module: TestModule): void {
		appendFileSync(process.env.TEST_QUICK_PROGRESS!, `${module.moduleId.replaceAll("\\", "/")}\n`);
	}
}
