import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ParsedArgs } from "../args";
import type { CliContext } from "../context";
import { CLI_EXIT_CODE_PR_WATCH_NO_PR } from "../../shared/cli-exit-codes";
import { PR_WATCH_NO_PR_PREFIX } from "../../shared/pr-watch";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
const spawnGh = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({ ...await original<typeof import("node:child_process")>(), spawnSync: spawnGh }));
vi.mock("../context", () => ({
	expandShortId: (id: string) => id,
	resolveProjectId: (flag: string | undefined, context: { projectId?: string } | null) => flag ?? context?.projectId,
	readTaskDirect: vi.fn(),
	readProjectDirect: vi.fn(),
}));

import { sendRequest } from "../socket-client";
import { GH_TOKEN_ENV_VARS } from "../gh-login";
import { handlePrWatch } from "../commands/pr-watch";

const send = vi.mocked(sendRequest);
const ctx: CliContext = { projectId: "proj-1", taskId: "task-1", socketPath: "/tmp/x.sock", worktreePath: "/wt" };

let stdout = "";
let stderr = "";
const spies: Array<{ mockRestore(): void }> = [];

function args(flags: Record<string, string> = {}): ParsedArgs {
	return { positional: [], flags };
}

/** Run the command; returns the exit code it asked for, or null when it returned normally. */
async function run(flags: Record<string, string>, context: CliContext | null = ctx): Promise<number | null> {
	try {
		await handlePrWatch(args(flags), "/tmp/x.sock", context);
		return null;
	} catch (err) {
		const match = /^EXIT_(\d+)$/.exec((err as Error).message);
		if (!match) throw err;
		return Number(match[1]);
	}
}

beforeEach(() => {
	for (const name of GH_TOKEN_ENV_VARS) vi.stubEnv(name, "");
	spawnGh.mockReset();
	vi.stubEnv("TMUX_PANE", "");
	vi.stubEnv("DEV3_PANE_ID", "");
	stdout = "";
	stderr = "";
	send.mockReset();
	spies.push(
		vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
			stdout += String(chunk);
			return true;
		}),
		vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
			stderr += String(chunk);
			return true;
		}),
		vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
			throw new Error(`EXIT_${code ?? 0}`);
		}) as unknown as { mockRestore(): void },
	);
});

afterEach(() => {
	vi.unstubAllEnvs();
	for (const spy of spies.splice(0)) spy.mockRestore();
});

describe("dev3 pr watch", () => {
	it("tells the app the login behind a GH_TOKEN, never the token, and asks gh nothing without one", async () => {
		send.mockResolvedValue({ id: "1", ok: true, data: { prNumber: 9 } });
		await run({});
		expect(spawnGh).not.toHaveBeenCalled();
		expect(send.mock.calls[0][2]).not.toHaveProperty("githubLogin");

		vi.stubEnv("GH_TOKEN", "secret-token");
		spawnGh.mockReturnValue({ status: 0, stdout: "home\n" });
		await run({});
		expect(send.mock.calls[1][2]).toMatchObject({ githubLogin: "home" });
		expect(JSON.stringify([send.mock.calls, spawnGh.mock.calls])).not.toContain("secret-token");

		// An app token has no user; the app then goes by its own order.
		spawnGh.mockReturnValue({ status: 1, stdout: "{\"message\":\"Resource not accessible\"}" });
		await run({});
		expect(send.mock.calls[2][2]).not.toHaveProperty("githubLogin");
	});

	// The 45 s timeout is deliberately longer than the app's own wait for gh.
	it("subscribes until CI by default and prints one line", async () => {
		send.mockResolvedValue({ id: "1", ok: true, data: { prNumber: 2041 } });

		expect(await run({})).toBeNull();

		expect(send).toHaveBeenCalledWith(
			"/tmp/x.sock",
			"pr.watch.add",
			{ taskId: "task-1", projectId: "proj-1", until: "ci", sourceTaskId: "task-1" },
			{ timeoutMs: 45_000 },
		);
		expect(stdout).toBe("Watching <pr:2041> until CI finishes — dev3 will message this agent, also when it leaves draft, gets new commits or a merge conflict. No need to poll gh.\n");
	});

	it("sends this agent's pane, pid and wrapper evidence so the message comes back to it", async () => {
		vi.stubEnv("TMUX_PANE", "%4");
		vi.stubEnv("TMUX", "/private/tmp/tmux-501/dev3,4242,0");
		vi.stubEnv("DEV3_TASK_ID", "task-1");
		send.mockResolvedValue({ id: "1", ok: true, data: { prNumber: 2041 } });

		await run({});

		expect(send.mock.calls[0][2]).toMatchObject({
			sourceTaskId: "task-1", sourcePaneId: "%4", sourcePid: process.pid,
			sourceTmux: "/private/tmp/tmux-501/dev3,4242,0", sourceEnvTaskId: "task-1",
		});
	});

	it("exits with the no-PR code and subscribes nothing when no PR is found", async () => {
		send.mockResolvedValue({ id: "1", ok: false, error: `${PR_WATCH_NO_PR_PREFIX}No open pull request found for feat/x.` });

		expect(await run({})).toBe(CLI_EXIT_CODE_PR_WATCH_NO_PR);
		expect(stderr).toContain("No open pull request found for feat/x.");
		expect(stderr).not.toContain(PR_WATCH_NO_PR_PREFIX);
	});

	it("removes only one PR's watches with --off --pr", async () => {
		send.mockResolvedValue({ id: "1", ok: true, data: { removed: 1 } });

		await run({ off: "true", pr: "2111" });

		expect(send).toHaveBeenCalledWith("/tmp/x.sock", "pr.watch.off", { taskId: "task-1", projectId: "proj-1", prNumber: 2111 });
		expect(stdout).toBe("Removed 1 PR watch on <pr:2111>.\n");

		stdout = "";
		send.mockResolvedValue({ id: "1", ok: true, data: { removed: 2 } });
		await run({ off: "true" });
		expect(send).toHaveBeenLastCalledWith("/tmp/x.sock", "pr.watch.off", { taskId: "task-1", projectId: "proj-1" });
		expect(stdout).toBe("Removed 2 PR watches.\n");
	});
});
