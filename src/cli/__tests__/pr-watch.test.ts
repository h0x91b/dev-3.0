import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs, type ParsedArgs } from "../args";
import type { CliContext } from "../context";
import { CLI_EXIT_CODE_GITHUB_NO_ACCESS, CLI_EXIT_CODE_PR_WATCH_NO_PR, CLI_EXIT_CODE_PR_WATCH_PR_FINISHED } from "../../shared/cli-exit-codes";
import { PR_WATCH_NO_ACCESS_PREFIX, PR_WATCH_NO_PR_PREFIX, PR_WATCH_PR_FINISHED_PREFIX } from "../../shared/pr-watch";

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

	it("exits with its own code when no account can see the repository", async () => {
		send.mockResolvedValue({ id: "1", ok: false, error: `${PR_WATCH_NO_ACCESS_PREFIX}This GitHub account cannot see a/b: work.` });
		expect(await run({})).toBe(CLI_EXIT_CODE_GITHUB_NO_ACCESS);
		expect(stderr).toContain("cannot see a/b: work");
		expect(stderr).not.toContain(PR_WATCH_NO_ACCESS_PREFIX);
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
		expect(stdout).toBe("Watching <pr:2041> until CI finishes — dev3 will message this agent. No need to poll gh.\n");
	});

	it("passes --until merged, --pr, --task and --project through", async () => {
		send.mockResolvedValue({ id: "1", ok: true, data: { prNumber: 9 } });

		await run({ until: "merged", pr: "9", task: "seq:12", project: "proj-2" });

		expect(send.mock.calls[0][2]).toMatchObject({ taskId: "seq:12", projectId: "proj-2", until: "merged", prNumber: 9 });
		expect(stdout).toContain("until it is merged or closed");
	});

	it("sends --until merged,ci as the combined ci,merged request", async () => {
		send.mockResolvedValue({ id: "1", ok: true, data: { prNumber: 9 } });

		await run({ until: "merged,ci" });

		expect(send.mock.calls[0][2]).toMatchObject({ until: "ci,merged" });
		expect(stdout).toContain("until CI finishes or it is merged or closed");
	});

	it("refuses --until ci,foo with a usage error before contacting the app", async () => {
		expect(await run({ until: "ci,foo" })).toBe(3);
		expect(stderr).toContain("--until takes ci, merged or ci,merged (either order), got \"ci,foo\"");
		expect(send).not.toHaveBeenCalled();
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

	it("exits with its own code when --pr names a PR that is already merged or closed", async () => {
		send.mockResolvedValue({ id: "1", ok: false, error: `${PR_WATCH_PR_FINISHED_PREFIX}Pull request #2111 is already merged; there is nothing left to watch.` });

		expect(await run({ pr: "2111" })).toBe(CLI_EXIT_CODE_PR_WATCH_PR_FINISHED);
		expect(stderr).toContain("Pull request #2111 is already merged");
		expect(stderr).not.toContain(PR_WATCH_PR_FINISHED_PREFIX);
	});

	it("says plainly when the app could not identify the subscribing agent", async () => {
		send.mockResolvedValue({ id: "1", ok: true, data: { prNumber: 2041, unidentifiedSubscriber: "no agent process runs dev3 here" } });

		await run({});

		expect(stdout).toBe(
			"Watching <pr:2041> until CI finishes — dev3 will message this agent. No need to poll gh.\n"
			+ "Subscriber not identified (no agent process runs dev3 here); the notice goes to the task's only live agent and waits while several agents run.\n",
		);
	});

	it("says when the watched PR is not the task's own", async () => {
		send.mockResolvedValue({ id: "1", ok: true, data: { prNumber: 2111, pinned: true } });
		await run({ pr: "2111", until: "merged" });
		expect(stdout).toBe("Watching <pr:2111> (not this task's own PR) until it is merged or closed — dev3 will message this agent. No need to poll gh.\n");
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

	it("marks a followed PR in --list", async () => {
		send.mockResolvedValue({
			id: "1",
			ok: true,
			data: { watches: [{ until: "ci", prNumber: 2111, headSha: "fffffff", createdAt: "2026-10-31T10:00:00.000Z", pinned: true }] },
		});
		await run({ list: "true" });
		expect(stdout).toBe("<pr:2111>  until ci  head fffffff  since 2026-10-31T10:00:00.000Z  (followed, not this task's PR)\n");
	});

	it("exits 1 on any other app error", async () => {
		send.mockResolvedValue({ id: "1", ok: false, error: "boom" });
		expect(await run({})).toBe(1);
	});

	it("refuses bad flag combinations and values, and a missing task, without calling the app", async () => {
		const cases: Record<string, string>[] = [
			{ list: "true", pr: "7" }, { until: "review" }, { pr: "abc" }, { pr: "0" },
			{ off: "true", until: "ci" }, { off: "1722" },
		];
		for (const flags of cases) expect(await run(flags), JSON.stringify(flags)).toBe(3);
		expect(await run({}, null)).toBe(3);
		expect(stderr).toContain("No task in context");
		expect(send).not.toHaveBeenCalled();
	});

	it("refuses a repeated --until without calling the app", async () => {
		await expect(handlePrWatch(parseArgs(["--until", "ci", "--until", "merged"]), "/tmp/x.sock", ctx)).rejects.toThrow("EXIT_3");
		expect(stderr).toContain("--until takes one value; list both as --until ci,merged.");
		expect(send).not.toHaveBeenCalled();
	});

	it("lists a ci,merged watch under its combined label", async () => {
		send.mockResolvedValue({
			id: "1",
			ok: true,
			data: { watches: [{ until: "ci,merged", prNumber: 7, headSha: "abc1234", createdAt: "2026-12-21T10:00:00.000Z" }] },
		});
		await run({ list: "true" });
		expect(stdout).toBe("<pr:7>  until ci,merged  head abc1234  since 2026-12-21T10:00:00.000Z\n");
	});

	it("says a PR in another repository cannot be watched when --pr gets a URL or owner/repo#N", async () => {
		for (const pr of ["https://github.com/org/b/pull/84", "org/b#84"]) {
			stderr = "";
			expect(await run({ pr }), pr).toBe(3);
			expect(stderr).toContain("A PR in another repository cannot be watched");
		}
		stderr = "";
		expect(await run({ pr: "abc" })).toBe(3);
		expect(stderr).not.toContain("another repository");
		expect(send).not.toHaveBeenCalled();
	});

	it("lists the watches with --list", async () => {
		send.mockResolvedValue({
			id: "1",
			ok: true,
			data: { watches: [{ until: "merged", prNumber: 7, headSha: "abc1234", createdAt: "2026-10-22T10:00:00.000Z" }] },
		});

		await run({ list: "true" });

		expect(send).toHaveBeenCalledWith("/tmp/x.sock", "pr.watch.list", { taskId: "task-1", projectId: "proj-1" });
		expect(stdout).toBe("<pr:7>  until merged  head abc1234  since 2026-10-22T10:00:00.000Z\n");

		stdout = "";
		send.mockResolvedValue({ id: "1", ok: true, data: { watches: [] } });
		await run({ list: "true" });
		expect(stdout).toBe("No PR watches on this task.\n");
	});
});
