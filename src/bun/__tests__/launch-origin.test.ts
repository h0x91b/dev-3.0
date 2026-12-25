import { describe, it, expect } from "vitest";
import { dropTaskEnvFromOsLaunch } from "../launch-origin";

const LAUNCHER_PID = 89736;

/** A process table: pid -> parent pid. */
function table(rows: Record<number, number>): (pid: number) => number | null {
	return (pid) => rows[pid] ?? null;
}

function paneEnv(): Record<string, string | undefined> {
	return {
		PATH: "/usr/bin",
		DEV3_TASK_ID: "363014cf-ab89-4e00-a937-8ed54cacb74b",
		DEV3_TASK_SEQ: "78-1",
		DEV3_TASK_TITLE: "Sync local with upstream and reinstall",
		DEV3_WORKTREE_PATH: "/tmp/wt",
		DEV3_BRANCH_NAME: "",
		DEV3_PROJECT_PATH: "/tmp/project",
	};
}

describe("dropTaskEnvFromOsLaunch", () => {
	const osLaunch = { platform: "darwin" as const, ppid: LAUNCHER_PID, parentOf: table({ [LAUNCHER_PID]: 1 }) };

	it("drops the task-scoped keys from an app `open`ed inside a dev3 pane, so it registers as the primary", () => {
		const env: Record<string, string | undefined> = { ...paneEnv(), DEV3_DEV_SERVER: "default", DEV3_WORKTREE_ROOT: "/tmp/wt" };
		const removed = dropTaskEnvFromOsLaunch(env, osLaunch);

		expect(removed.sort()).toEqual(
			["DEV3_BRANCH_NAME", "DEV3_DEV_SERVER", "DEV3_TASK_ID", "DEV3_TASK_SEQ", "DEV3_TASK_TITLE", "DEV3_WORKTREE_PATH", "DEV3_WORKTREE_ROOT"],
		);
		expect(env.DEV3_TASK_ID).toBeUndefined();
		// The project path names no task, and the rest of the env is untouched.
		expect(env.DEV3_PROJECT_PATH).toBe("/tmp/project");
		expect(env.PATH).toBe("/usr/bin");
	});
});

