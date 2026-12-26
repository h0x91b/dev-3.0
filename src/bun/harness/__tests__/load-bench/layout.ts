/** The bench's own folder tree. Everything dev3, its workers and their commands write lands in `root`, which the run deletes. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { projectStorageKey } from "../../../../shared/project-storage-key";

export interface BenchLayout {
	root: string;
	home: string;
	dev3Home: string;
	tmp: string;
	testRoot: string;
	/** `workers/` and `harness/`, as `Resources/app` holds them in a build. */
	app: string;
	project: string;
	tool: string;
	worktree(taskId: string): string;
}

export function benchLayout(root: string): BenchLayout {
	const home = join(root, "home");
	const dev3Home = join(home, ".dev3.0");
	const project = join(root, "project");
	return {
		root, home, dev3Home, project,
		tmp: join(root, "tmp"), testRoot: join(root, "dev3-tests"), app: join(root, "app"), tool: join(root, "tool.pl"),
		worktree: (taskId) => join(dev3Home, "worktrees", projectStorageKey(project), taskId.slice(0, 8), "worktree"),
	};
}

/** The whole environment of every process the bench starts: nothing of the caller's shell but PATH. */
export function benchEnv(layout: BenchLayout, path: string, harnessProcess = false): Record<string, string> {
	return {
		...(harnessProcess ? { DEV3_HARNESS_PROCESS: "1" } : {}),
		PATH: path, HOME: layout.home, TMPDIR: layout.tmp, DEV3_TEST_ROOT: layout.testRoot, DEV3_HOME: layout.dev3Home,
		DEV3_LOG_DIR: join(layout.root, "logs"), DEV3_HEADLESS: "1", DEV3_QA_SCOPE: "load-bench", SHELL: "/bin/bash", LANG: "en_US.UTF-8",
	};
}

/** The HTTP requests at once that the measured checkout's app starts Bun with, or null where it leaves Bun's own 256. */
export async function shippedHttpLimit(repo: string): Promise<number | null> {
	const file = join(repo, "src/shared/http-request-limit.ts");
	return existsSync(file) ? ((await import(file)) as { HTTP_REQUEST_LIMIT: number }).HTTP_REQUEST_LIMIT : null;
}

/**
 * A macOS sandbox around dev3 and the fake model: no network but this machine, no writes outside `root`, and none of the
 * user's sign-ins, Keychain or live dev3 data readable. A bench bug then fails instead of reaching a real account.
 */
export function sandboxProfile(root: string, userHome: string): string {
	const quote = (path: string) => JSON.stringify(path);
	const secrets = ["Library/Keychains", ".dev3.0/harness-accounts", ".dev3.0/agent-accounts", ".dev3.0/data", ".claude", ".codex", ".pi", ".aws", ".ssh", ".config/gh"];
	return [
		"(version 1)", "(allow default)",
		"(deny network-outbound)", '(allow network-outbound (remote ip "localhost:*"))',
		"(deny file-write*)", `(allow file-write* (subpath ${quote(root)}) (subpath "/dev"))`,
		`(deny file-read* ${secrets.map((path) => `(subpath ${quote(join(userHome, path))})`).join(" ")})`,
		'(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.windowserver.active"))',
	].join("\n");
}
