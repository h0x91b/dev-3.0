import { describe, expect, it } from "vitest";
import { selectQuickTests } from "../../../scripts/test-quick-select";

const C = "src/mainview/components";
const tests = [
	`${C}/__tests__/TaskCard.test.tsx`,
	`${C}/__tests__/TaskCardSeq.test.tsx`,
	`${C}/__tests__/TaskCards.test.tsx`,
	`${C}/panel/__tests__/Other.test.tsx`,
	`${C}/__tests__/Pane.test.tsx`,
	"src/bun/__tests__/git-worktree.test.ts",
	"src/bun/__tests__/git-names.test.ts",
	"src/bun/__tests__/duration.test.ts",
	"src/bun/harness/__tests__/harness-contract.test.ts",
	"src/cli/__tests__/args.test.ts",
];

describe("selectQuickTests", () => {
	it("takes the tests named after a changed file, not a longer word", () => {
		expect(selectQuickTests([`${C}/TaskCard.tsx`], tests).run.mainview).toEqual([`${C}/__tests__/TaskCard.test.tsx`, `${C}/__tests__/TaskCardSeq.test.tsx`]);
	});

	it("looks further up when the nearest test folder has none", () => {
		expect(selectQuickTests([`${C}/panel/Pane.tsx`], tests).run.mainview).toEqual([`${C}/__tests__/Pane.test.tsx`]);
	});

	it("finds a shared file's test in any suite, and takes a changed test itself", () => {
		expect(selectQuickTests(["src/shared/duration.ts", "src/cli/__tests__/args.test.ts"], tests).run).toEqual({
			mainview: [],
			bun: ["src/bun/__tests__/duration.test.ts"],
			cli: ["src/cli/__tests__/args.test.ts"],
		});
	});

	it("never runs a CI-only file, not even a changed one, and says so", () => {
		const { run, ciOnly } = selectQuickTests(["src/bun/git.ts", "src/bun/harness/__tests__/harness-contract.test.ts"], tests);
		expect(run.bun).toEqual(["src/bun/__tests__/git-names.test.ts"]);
		expect(ciOnly).toEqual(["src/bun/__tests__/git-worktree.test.ts", "src/bun/harness/__tests__/harness-contract.test.ts"]);
	});

	it("names changed code without a test, and ignores docs and deleted tests", () => {
		const { run, untested } = selectQuickTests(["src/bun/lonely.ts", "AGENTS.md", "src/bun/__tests__/deleted.test.ts"], tests);
		expect(untested).toEqual(["src/bun/lonely.ts"]);
		expect(Object.values(run).flat()).toEqual([]);
	});
});
