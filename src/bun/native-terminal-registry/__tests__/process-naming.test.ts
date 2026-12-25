import { describe, expect, it } from "vitest";
import { TASK_SEQ_ENV, nativeHostProcessName } from "../process-naming";

const TASK_SESSION = "dev3-task-11111111-2222-3333-4444-555555555555-pane-1";

describe("process-naming — privacy", () => {
	it("never reads anything but the task number out of the launch env", () => {
		const name = nativeHostProcessName(TASK_SESSION, {
			[TASK_SEQ_ENV]: "1383",
			DEV3_TASK_TITLE: "Ship the secret feature",
			DEV3_WORKTREE_PATH: "/Users/arsenyp/.dev3.0/worktrees/slug/83bffcfd/worktree",
			DEV3_BRANCH_NAME: "feat/dev3-secret",
			ANTHROPIC_API_KEY: "sk-should-never-appear",
		});
		expect(name).toBe("dev3-terminal-host seq:1383 pane:1");
		for (const secret of ["secret", "worktrees", "sk-", "feat/"]) expect(name).not.toContain(secret);
	});
});

