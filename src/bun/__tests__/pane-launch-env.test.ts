import { afterEach, describe, expect, it } from "vitest";
import { _resetLaunchTaskWiringForTests, isTaskWiringKey, resetEnvFromDev3Pane, withoutLaunchTaskWiring } from "../pane-launch-env";
import { buildTaskEnv } from "../agents";
import { buildNamedPortEnv, buildPortEnv } from "../port-pool";
import { buildAgentEnv, buildProjectTerminalEnv, buildTaskLifecycleEnv, TASK_SCOPED_ENV_KEYS } from "../rpc-handlers/shared-pure";
import { INHERITED_TASK_ENV_KEYS } from "../launch-origin";
import type { Project, Task } from "../../shared/types";

type Env = Record<string, string | undefined>;

/** A trimmed copy of what a dev3 agent pane on macOS really carries. */
function agentPaneEnv(): Env {
	return {
		HOME: "/Users/me",
		USER: "me",
		SHELL: "/bin/zsh",
		PATH: "/Users/me/.dev3.0/bin:/usr/bin:/bin",
		TMPDIR: "/var/folders/x/T/",
		LANG: "en_US.UTF-8",
		SSH_AUTH_SOCK: "/private/tmp/launchd/Listeners",
		__CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0",
		TERM: "tmux-256color",
		TMUX: "/private/tmp/tmux-501/dev3,86328,0",
		TMUX_PANE: "%0",
		ZDOTDIR: "/Users/me/.dev3.0/shell/zsh",
		CLAUDE_CONFIG_DIR: "/projects/a/.claude",
		CLAUDECODE: "1",
		CLAUDE_CODE_SESSION_ID: "session-a",
		CLAUDE_CODE_MESSAGING_TOKEN: "secret",
		ANTHROPIC_MODEL: "model-a",
		CODEX_HOME: "/Users/me/.dev3.0/agent-accounts/codex/a",
		AWS_PROFILE: "project-a",
		DEV3_HOME: "/Users/me/.dev3.0",
		DEV3_QA_SCOPE: "0",
		DEV3_TASK_ID: "task-a",
		DEV3_TASK_SEQ: "78-1",
		DEV3_WORKTREE_ROOT: "/projects/a",
		DEV3_PROJECT_PATH: "/projects/a",
		DEV3_BRANCH_NAME: "fix/a",
		DEV3_PORT0: "17747",
		DEV3_PORTS: "17747,17748",
	};
}

afterEach(() => {
	_resetLaunchTaskWiringForTests();
});

describe("resetEnvFromDev3Pane", () => {
	it("keeps only the OS base and dev3's own keys when started inside a pane", () => {
		const env = agentPaneEnv();

		const removed = resetEnvFromDev3Pane(env, "darwin");

		expect(Object.keys(env).sort()).toEqual([
			"DEV3_BRANCH_NAME", "DEV3_HOME", "DEV3_PORT0", "DEV3_PORTS", "DEV3_PROJECT_PATH", "DEV3_QA_SCOPE",
			"DEV3_TASK_ID", "DEV3_TASK_SEQ", "DEV3_WORKTREE_ROOT",
			"HOME", "LANG", "PATH", "SHELL", "SSH_AUTH_SOCK", "TMPDIR", "USER", "__CF_USER_TEXT_ENCODING",
		]);
		expect(removed).toEqual(expect.arrayContaining([
			"CLAUDE_CONFIG_DIR", "CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_MESSAGING_TOKEN",
			"ANTHROPIC_MODEL", "CODEX_HOME", "AWS_PROFILE", "TMUX", "TMUX_PANE", "TERM", "ZDOTDIR",
		]));
	});
});

describe("withoutLaunchTaskWiring", () => {
	it("drops the launching task's keys but keeps dev3's launch settings and values a caller set after the launch", () => {
		resetEnvFromDev3Pane(agentPaneEnv(), "darwin");

		expect(withoutLaunchTaskWiring({ HOME: "/Users/me", DEV3_HOME: "/Users/me/.dev3.0", DEV3_QA_SCOPE: "0", DEV3_TASK_ID: "task-a", DEV3_PORT0: "17747", DEV3_PROJECT_PATH: "/projects/a", DEV3_WORKTREE_ROOT: "/projects/a", DEV3_BRANCH_NAME: "fix/a", DEV3_PORTS: "17747,17748", DEV3_TASK_SEQ: "78-1" }))
			.toEqual({ HOME: "/Users/me", DEV3_HOME: "/Users/me/.dev3.0", DEV3_QA_SCOPE: "0", DEV3_TASK_ID: undefined, DEV3_PORT0: undefined, DEV3_PROJECT_PATH: undefined, DEV3_WORKTREE_ROOT: undefined, DEV3_BRANCH_NAME: undefined, DEV3_PORTS: undefined, DEV3_TASK_SEQ: undefined });
		// A wiring key a caller set to a new value after the launch is kept.
		expect(withoutLaunchTaskWiring({ DEV3_TASK_ID: "task-b", DEV3_PORT0: "18000", DEV3_TASK_SEQ: "78-1" }))
			.toEqual({ DEV3_TASK_ID: "task-b", DEV3_PORT0: "18000", DEV3_TASK_SEQ: undefined });
	});
});

describe("isTaskWiringKey", () => {
	const project = { id: "p", name: "a", path: "/projects/a" } as Project;
	const task = { id: "task-a", seq: 78, title: "Fix a", branchName: "fix/a" } as Task;

	it("counts every DEV3_ key the pane env builders write as wiring", () => {
		const builtEnvs = [
			buildTaskEnv(project, "Fix a", "task-a", "/w"),
			buildAgentEnv({}, "task-a"),
			buildTaskLifecycleEnv(project, task, "/w", "fix/a"),
			buildProjectTerminalEnv(project, {}),
			buildPortEnv([17747, 17748, 17749]),
			buildNamedPortEnv({ api: 17750 }),
		];
		// Written inline at their call sites: artifact template, dev server pane, pane id.
		const inlineKeys = ["DEV3_ARTIFACT_TEMPLATE", "DEV3_ARTIFACT_TEMPLATE_DIR", "DEV3_DEV_SERVER", "DEV3_WORKTREE_ROOT", "DEV3_PANE_ID"];
		const keys = [
			...builtEnvs.flatMap((env) => Object.keys(env)), ...inlineKeys, ...TASK_SCOPED_ENV_KEYS, ...INHERITED_TASK_ENV_KEYS,
		].filter((key) => key.startsWith("DEV3_"));

		expect(keys.length).toBeGreaterThan(10);
		expect(keys.filter((key) => !isTaskWiringKey(key))).toEqual([]);
	});
});
