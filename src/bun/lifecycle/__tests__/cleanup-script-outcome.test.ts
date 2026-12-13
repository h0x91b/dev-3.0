/**
 * A failing cleanup script shows an error toast and a task note, never blocks
 * teardown. The tmux client exits 0 regardless, so the verdict is the status file.
 */
import { spawnSync } from "node:child_process";
import { open } from "node:fs/promises";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";

const tempRoot = vi.hoisted(() => ({ dir: "" }));

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../../temp-paths", () => ({
	dev3TaskTempPath: vi.fn((taskId: string, suffix?: string) => `${tempRoot.dir}/dev3-${taskId}${suffix ? `-${suffix}` : ""}`),
	dev3TempPath: vi.fn((name: string) => `${tempRoot.dir}/${name}`),
}));
vi.mock("../../paths", () => ({ DEV3_HOME: "/home/.dev3.0", OPS_DIR: "/home/.dev3.0/ops" }));
vi.mock("../../shell-env", () => ({ getUserShell: vi.fn(() => "/bin/bash") }));
vi.mock("../../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	activeTmuxConfigPath: vi.fn(() => "/tmp/dev3.tmux.conf"),
	cleanupSessionName: vi.fn((taskId: string) => `dev3-cleanup-${taskId.slice(0, 8)}`),
	tmux: {
		killSession: vi.fn(async () => undefined),
		hasSession: vi.fn(async () => true),
		spawnAttachedSession: vi.fn(),
	},
}));
vi.mock("../../rpc-handlers/settings-config", () => ({
	resolveOperationalProjectConfig: vi.fn(async () => ({ cleanupScript: "docker compose down", env: {} })),
}));
vi.mock("../../rpc-handlers/tmux-pty", () => ({
	cleanupTaskTmuxState: vi.fn(),
	killDevServerSession: vi.fn(async () => undefined),
	launchColumnAgent: vi.fn(async () => undefined),
	launchTaskPty: vi.fn(async () => undefined),
}));
vi.mock("../../rpc-handlers/shared", async () => ({
	buildScriptRunnerCommand: vi.fn((path: string) => `/bin/bash ${path}`),
	buildGeneratedScriptRunnerCommand: vi.fn((path: string) => `/bin/bash ${path}`),
	writeLaunchScript: vi.fn((await vi.importActual<typeof import("../../rpc-handlers/shared-pure")>("../../rpc-handlers/shared-pure")).writeLaunchScript),
	buildTaskLifecycleEnv: vi.fn(() => ({})),
	getPushMessage: vi.fn(() => null),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	notifyWatchedTaskEvent: vi.fn(),
	notifyWatchedTaskStatusChange: vi.fn(),
	pushCliAttention: vi.fn(),
	pushCliToast: vi.fn(),
	dropQueuedQuestionsAttention: vi.fn(),
}));
vi.mock("../headless-script-run", () => ({ runHeadlessScript: vi.fn(), headlessScriptFiles: (taskId: string, taskRoot: string, kind: string) => ({ body: `/tmp/${taskId}/${kind}.sh`, log: `${taskRoot}/logs/${kind}.log` }) }));
vi.mock("../../board-operations/task-notes", () => ({ addNote: vi.fn(async () => ({})) }));
vi.mock("../../board-operations/runtime", () => ({ boardPorts: {} }));
vi.mock("../../board-operations/types", () => ({ AGENT_ACTOR: { kind: "agent" } }));

import { buildGeneratedScriptRunnerCommand, buildScriptRunnerCommand, pushCliAttention, pushCliToast, writeLaunchScript } from "../../rpc-handlers/shared";
import { buildGeneratedScriptRunnerCommand as realRunnerCommand } from "../../rpc-handlers/shared-pure";
import { addNote } from "../../board-operations/task-notes";
import { runHeadlessScript } from "../headless-script-run";
import { resolveOperationalProjectConfig } from "../../rpc-handlers/settings-config";
import { tmux } from "../../tmux";
import { runCleanupScript } from "../executor";
import { CLEANUP_LOG_READ_BYTES, CLEANUP_LOG_TOO_LONG, CLEANUP_SCRIPT_HARD_TIMEOUT_MS, buildCleanupWrapper, cleanupScriptFiles, readCleanupExitCode, readCleanupLogTail, redactSecrets } from "../cleanup-script-run";
import { launchDialect } from "../../../shared/platform-launch";

const TASK_ID = "aabbccdd-1111-2222-3333-444444444444";

function project(): Project {
	return {
		id: "proj-1",
		name: "Project",
		path: "/repo",
		setupScript: "",
		devScript: "",
		cleanupScript: "docker compose down",
		defaultBaseBranch: "main",
		createdAt: "2026-07-01T00:00:00.000Z",
	};
}

function task(): Task {
	return {
		id: TASK_ID,
		seq: 7,
		projectId: "proj-1",
		title: "Task",
		description: "Task",
		status: "completed",
		baseBranch: "main",
		worktreePath: tempRoot.dir,
		tmuxSocket: "dev3",
	} as unknown as Task;
}

/** Stands in for the tmux client: the wrapper's side effects, then the client exit. */
function fakeSession(opts: { status?: string; log?: string; clientExit?: number }): void {
	vi.mocked(tmux.spawnAttachedSession).mockImplementation(() => {
		const files = cleanupScriptFiles(TASK_ID);
		if (opts.status !== undefined) writeFileSync(files.status, opts.status);
		if (opts.log !== undefined) writeFileSync(files.log, opts.log);
		return { exited: Promise.resolve(opts.clientExit ?? 0), kill: vi.fn() } as unknown as ReturnType<typeof tmux.spawnAttachedSession>;
	});
}

const transitionTo = (toStatus: "completed" | "deleted") => ({ fromStatus: "review-by-user" as const, toStatus });

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(tmux.hasSession).mockResolvedValue(true);
	tempRoot.dir = mkdtempSync(join(tmpdir(), "dev3-cleanup-outcome-"));
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(tempRoot.dir, { recursive: true, force: true });
});

describe("cleanup script outcome", () => {
	it("runs a dev3 task's script headless, never in tmux, and surfaces its failure the same way", async () => {
		vi.mocked(runHeadlessScript).mockResolvedValue({ kind: "failed", exitCode: 2 });

		await runCleanupScript({ ...task(), agentId: "builtin-dev3" }, project(), transitionTo("completed"));

		expect(tmux.spawnAttachedSession).not.toHaveBeenCalled();
		expect(runHeadlessScript).toHaveBeenCalledWith(expect.objectContaining({
			script: "docker compose down",
			cwd: task().worktreePath,
			timeoutMs: CLEANUP_SCRIPT_HARD_TIMEOUT_MS,
			env: expect.objectContaining({ DEV3_TASK_TO_STATUS: "completed" }),
		}));
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID, level: "error" }));
		// Its log stays in the task's folder, which outlives the worktree, and the note names it.
		const { log } = vi.mocked(runHeadlessScript).mock.calls[0][0].files;
		expect(log).toMatch(/\/logs\/cleanup\.log$/);
		expect(JSON.stringify(vi.mocked(addNote).mock.calls[0])).toContain(`Full output: ${log}`);
	});

	it("stays quiet when the script exits 0", async () => {
		fakeSession({ status: "0", log: "done\n" });

		await runCleanupScript(task(), project(), transitionTo("completed"));

		expect(pushCliToast).not.toHaveBeenCalled();
		expect(addNote).not.toHaveBeenCalled();
	});

	it("toasts and notes the exit code and the output tail when the script fails", async () => {
		fakeSession({ status: "3", log: "\u001b[31mdocker: no such network\u001b[0m\n" });

		await runCleanupScript(task(), project(), transitionTo("completed"));

		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({
			taskId: TASK_ID,
			projectId: "proj-1",
			level: "error",
			taskSeq: 7,
			projectName: "Project",
			message: "Cleanup script failed (exit 3). Leftovers may remain — see the task's notes.",
			messageKey: "kanban.cleanupFailed",
			messageParams: { code: 3 },
			openAsCard: true,
		}));
		const content = vi.mocked(addNote).mock.calls[0][3];
		expect(content).toContain("Cleanup script failed with exit code 3.");
		expect(content).toContain("```\ndocker: no such network\n```");
		expect(pushCliAttention).not.toHaveBeenCalled();
	});

	it("reports a script that never recorded a status, with the client exit code", async () => {
		fakeSession({ clientExit: 1 });

		await runCleanupScript(task(), project(), transitionTo("completed"));

		expect(vi.mocked(pushCliToast).mock.calls[0][0].messageKey).toBe("kanban.cleanupNoStatus");
		expect(vi.mocked(pushCliToast).mock.calls[0][0].message).toBe(
			"Cleanup script did not finish: no exit status was recorded (tmux client exit 1). Leftovers may remain — see the task's notes.",
		);
		const content = vi.mocked(addNote).mock.calls[0][3];
		expect(content).toContain("Cleanup script did not finish: no exit status was recorded (tmux client exit 1).");
		expect(content).toContain("(no output)");
	});

	it("reports a script abandoned at the hard timeout", async () => {
		vi.useFakeTimers();
		vi.mocked(tmux.spawnAttachedSession).mockImplementation(
			() => ({ exited: new Promise<number>(() => {}), kill: vi.fn() }) as unknown as ReturnType<typeof tmux.spawnAttachedSession>,
		);

		const run = runCleanupScript(task(), project(), transitionTo("completed"));
		await vi.waitFor(() => expect(tmux.spawnAttachedSession).toHaveBeenCalled());
		await vi.advanceTimersByTimeAsync(CLEANUP_SCRIPT_HARD_TIMEOUT_MS + 10_000);
		await run;

		expect(vi.mocked(pushCliToast).mock.calls[0][0]).toMatchObject({
			messageKey: "kanban.cleanupTimedOut",
			messageParams: { minutes: 10 },
		});
		expect(vi.mocked(pushCliToast).mock.calls[0][0].message).toContain("did not finish: it ran past the 10 minute limit");
		expect(vi.mocked(addNote).mock.calls[0][3]).toContain("Cleanup script did not finish: it ran past the 10 minute limit");
	});

	it.each([
		["a script that wrote 0 before its client wedged", "0", false],
		["a script that wrote 2 before its client wedged", "2", true],
	])("trusts the status file of %s", async (_name, status, failed) => {
		vi.useFakeTimers();
		vi.mocked(tmux.hasSession).mockResolvedValue(false);
		vi.mocked(tmux.spawnAttachedSession).mockImplementation(() => {
			writeFileSync(cleanupScriptFiles(TASK_ID).status, status);
			return { exited: new Promise<number>(() => {}), kill: vi.fn() } as unknown as ReturnType<typeof tmux.spawnAttachedSession>;
		});

		const run = runCleanupScript(task(), project(), transitionTo("completed"));
		await vi.waitFor(() => expect(tmux.spawnAttachedSession).toHaveBeenCalled());
		await vi.advanceTimersByTimeAsync(30_000);
		await run;

		expect(tmux.killSession).toHaveBeenCalled();
		expect(pushCliToast).toHaveBeenCalledTimes(failed ? 1 : 0);
		expect(addNote).toHaveBeenCalledTimes(failed ? 1 : 0);
		if (failed) expect(vi.mocked(pushCliToast).mock.calls[0][0].message).toContain("failed (exit 2)");
	});

	it("reports a failed session start and still returns, so teardown goes on", async () => {
		vi.mocked(tmux.spawnAttachedSession).mockImplementation(() => {
			throw new Error("open terminal failed");
		});

		await expect(runCleanupScript(task(), project(), transitionTo("completed"))).resolves.toBeUndefined();

		expect(vi.mocked(pushCliToast).mock.calls[0][0]).toMatchObject({ messageKey: "kanban.cleanupCouldNotStart" });
		expect(vi.mocked(pushCliToast).mock.calls[0][0].message).toContain("it could not be started (open terminal failed)");
		expect(addNote).toHaveBeenCalledTimes(1);
	});

	it("runs the wrapper the way generated scripts run and the body under the user's shell", async () => {
		fakeSession({ status: "0" });

		await runCleanupScript(task(), project(), transitionTo("completed"));

		const files = cleanupScriptFiles(TASK_ID);
		expect(vi.mocked(buildGeneratedScriptRunnerCommand)).toHaveBeenCalledWith(files.wrapper);
		expect(vi.mocked(buildScriptRunnerCommand)).toHaveBeenCalledWith(files.body, { shellPath: "/bin/bash" });
		expect(vi.mocked(tmux.spawnAttachedSession).mock.calls[0][0].command).toBe(`/bin/bash ${files.wrapper}`);
	});

	it("keeps the script, wrapper, status and log owner-only", async () => {
		const modes: Record<string, number> = {};
		vi.mocked(tmux.spawnAttachedSession).mockImplementation(() => {
			const files = cleanupScriptFiles(TASK_ID);
			for (const [name, path] of Object.entries(files)) modes[name] = statSync(path).mode & 0o777;
			return { exited: Promise.resolve(0), kill: vi.fn() } as unknown as ReturnType<typeof tmux.spawnAttachedSession>;
		});

		await runCleanupScript(task(), project(), transitionTo("completed"));

		expect(modes).toEqual({ wrapper: 0o600, body: 0o600, status: 0o600, log: 0o600 });
	});

	it("reports a staging failure as could-not-start instead of throwing", async () => {
		vi.mocked(writeLaunchScript).mockRejectedValueOnce(new Error("no space left"));

		await expect(runCleanupScript(task(), project(), transitionTo("completed"))).resolves.toBeUndefined();

		expect(tmux.spawnAttachedSession).not.toHaveBeenCalled();
		expect(vi.mocked(pushCliToast).mock.calls[0][0]).toMatchObject({ messageKey: "kanban.cleanupCouldNotStart" });
		expect(vi.mocked(addNote).mock.calls[0][3]).toContain("it could not be started (no space left)");
	});

	it("masks secret-looking assignments in the note", async () => {
		fakeSession({ status: "1", log: "using API_KEY=abc123 and DB_PASSWORD: hunter2\nplain line\n" });

		await runCleanupScript(task(), project(), transitionTo("completed"));

		const content = vi.mocked(addNote).mock.calls[0][3];
		expect(content).toContain("using API_KEY=[redacted] and DB_PASSWORD: [redacted]");
		expect(content).toContain("plain line");
		expect(content).not.toContain("abc123");
		expect(content).not.toContain("hunter2");
	});

	it("reports a session that vanished without a status as session-gone", async () => {
		vi.useFakeTimers();
		vi.mocked(tmux.hasSession).mockResolvedValue(false);
		vi.mocked(tmux.spawnAttachedSession).mockImplementation(
			() => ({ exited: new Promise<number>(() => {}), kill: vi.fn() }) as unknown as ReturnType<typeof tmux.spawnAttachedSession>,
		);

		const run = runCleanupScript(task(), project(), transitionTo("completed"));
		await vi.waitFor(() => expect(tmux.spawnAttachedSession).toHaveBeenCalled());
		await vi.advanceTimersByTimeAsync(30_000);
		await run;

		expect(vi.mocked(pushCliToast).mock.calls[0][0]).toMatchObject({ messageKey: "kanban.cleanupSessionGone" });
		expect(vi.mocked(addNote).mock.calls[0][3]).toContain("its tmux session disappeared");
	});

	it("only logs a failure of the default cleanup, when the project configures no script", async () => {
		vi.mocked(resolveOperationalProjectConfig).mockResolvedValueOnce({ cleanupScript: "  ", env: {} } as never);
		vi.mocked(tmux.spawnAttachedSession).mockImplementation(() => {
			throw new Error("open terminal failed");
		});

		await runCleanupScript(task(), project(), transitionTo("completed"));

		expect(pushCliToast).not.toHaveBeenCalled();
		expect(addNote).not.toHaveBeenCalled();
	});

	it("toasts but writes no note when the task is being deleted", async () => {
		fakeSession({ status: "3", log: "boom\n" });

		await runCleanupScript(task(), project(), transitionTo("deleted"));

		expect(pushCliToast).toHaveBeenCalledTimes(1);
		expect(vi.mocked(pushCliToast).mock.calls[0][0].message).toBe("Cleanup script failed (exit 3). Leftovers may remain.");
		expect(vi.mocked(pushCliToast).mock.calls[0][0]).toMatchObject({ messageKey: "kanban.cleanupFailedDeleted", messageParams: { code: 3 } });
		expect(addNote).not.toHaveBeenCalled();
	});

	it("gives the toast of a deleted task no click target, but keeps its context line", async () => {
		fakeSession({ status: "3" });

		await runCleanupScript(task(), project(), transitionTo("deleted"));

		expect(vi.mocked(pushCliToast).mock.calls[0][0]).toMatchObject({ taskId: null, taskSeq: 7, projectName: "Project" });
		expect(vi.mocked(pushCliToast).mock.calls[0][0]).not.toHaveProperty("openAsCard");
	});

	it("does not let a failing toast or note break the teardown", async () => {
		fakeSession({ status: "3" });
		vi.mocked(pushCliToast).mockImplementationOnce(() => {
			throw new Error("toast down");
		});
		vi.mocked(addNote).mockRejectedValueOnce(new Error("disk full"));

		await expect(runCleanupScript(task(), project(), transitionTo("completed"))).resolves.toBeUndefined();
	});
});

describe("redactSecrets", () => {
	it.each([
		["NAME=value", "GITHUB_TOKEN=ghp_x1", "GITHUB_TOKEN=[redacted]"],
		["lowercase name", "db_password=s3cret", "db_password=[redacted]"],
		["each secret word", "A_SECRET=1 B_PASSWD=2 D_APIKEY=4 E_API_KEY=5 F_PRIVATE_KEY=6 G_ACCESS_KEY=7 H_CREDENTIAL=8", "A_SECRET=[redacted] B_PASSWD=[redacted] D_APIKEY=[redacted] E_API_KEY=[redacted] F_PRIVATE_KEY=[redacted] G_ACCESS_KEY=[redacted] H_CREDENTIAL=[redacted]"],
		["double-quoted value with spaces", 'DB_PASSWORD="correct horse battery"', "DB_PASSWORD=[redacted]"],
		["escaped quote inside a quoted value", 'API_KEY="abc\\"def ghi" ok', "API_KEY=[redacted] ok"],
		["single-quoted value with spaces", "API_TOKEN='a b c' next", "API_TOKEN=[redacted] next"],
		["JSON key", '"password": "abc"', '"password": [redacted]'],
		["compact JSON", '{"token":"abc","ok":1}', '{"token": [redacted],"ok":1}'],
		["single-quoted dict", "{'secret': 'x'}", "{'secret': [redacted]}"],
		["JSON key with a space in the value", '"api_key": "a b c"', '"api_key": [redacted]'],
		["X- header", "X-Api-Key: abc", "X-Api-Key: [redacted]"],
		["Bearer", "Authorization: Bearer abc.def", "Authorization: Bearer [redacted]"],
		["Basic", "authorization: Basic dXNlcjpwYXNz", "authorization: Basic [redacted]"],
		["UPPER_SNAKE colon", "GITHUB_TOKEN: abc", "GITHUB_TOKEN: [redacted]"],
		["UPPER_SNAKE colon, quoted value", 'NPM_SECRET: "a b"', "NPM_SECRET: [redacted]"],
		["prose: docker error", "docker: error: secret: not found", "docker: error: secret: not found"],
		["prose: invalid token", "invalid token: expired", "invalid token: expired"],
		["passed is not PASS", "passed=12 bypass=1", "passed=12 bypass=1"],
		["Digest keeps no response", 'Authorization: Digest username="u", response="abc123"', "Authorization: Digest [redacted]"],
		["Bearer", "Proxy-Authorization: Bearer abc.def\nnext", "Proxy-Authorization: Bearer [redacted]\nnext"],
		["Basic", "Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [redacted]"],
		["escaped apostrophe", "{'secret': 'ab\\'cd ef'}", "{'secret': [redacted]}"],
		["quoted header", '"Authorization": "Bearer abc"', '"Authorization": "Bearer [redacted]"'],
		["quoted X- header", "'X-Api-Key': 'abc'", "'X-Api-Key': '[redacted]'"],
		["quoted X- header, two-word value", '"X-Api-Key": "two words", "a": 1', '"X-Api-Key": "[redacted]", "a": 1'],
		["bare X- header, two-word value", "X-Api-Key: abc def", "X-Api-Key: [redacted]"],
		["prose: read secret", "Failed to read secret: permission denied", "Failed to read secret: permission denied"],
		["separator on the next line", "Error: missing GITHUB_TOKEN:\ndocker compose down failed", "Error: missing GITHUB_TOKEN:\ndocker compose down failed"],
		["assignment split over a line", "DB_PASSWORD=\nnext line", "DB_PASSWORD=\nnext line"],
		["unrelated lines", "PATH=/usr/bin\nUSER: root", "PATH=/usr/bin\nUSER: root"],
	])("%s", (_name, input, expected) => {
		expect(redactSecrets(input)).toBe(expected);
	});

	it("never shows the value of a key the read boundary split", async () => {
		const files = cleanupScriptFiles(TASK_ID);
		// The read starts right after "MY_TOK", so its only line is the cut one.
		writeFileSync(files.log, `MY_TOK${"EN=supersecret".padEnd(CLEANUP_LOG_READ_BYTES - 1, "x")}\n`);

		const tail = await readCleanupLogTail(files);

		expect(tail).toBe(CLEANUP_LOG_TOO_LONG);
		expect(tail).not.toContain("supersecret");
	});

});

describe("cleanup wrapper", () => {
	it("records the script's exit status and its output, in a real shell", async () => {
		const files = cleanupScriptFiles(TASK_ID);
		mkdirSync(tempRoot.dir, { recursive: true });
		writeFileSync(files.body, "#!/bin/bash\necho hi; exit 3\n");
		const wrapper = buildCleanupWrapper(files, launchDialect().runScript(files.body, { shellPath: "/bin/bash" }));
		writeFileSync(files.wrapper, wrapper);

		spawnSync("/bin/sh", ["-c", realRunnerCommand(files.wrapper)], { encoding: "utf8" });

		expect(readFileSync(files.status, "utf8")).toBe("3");
		expect(await readCleanupExitCode(files)).toBe(3);
		expect(await readCleanupLogTail(files)).toBe("hi");
	});

	it("records the status even when BASH_ENV turns errexit on", async () => {
		const files = cleanupScriptFiles(TASK_ID);
		const bashEnv = join(tempRoot.dir, "bash-env");
		writeFileSync(bashEnv, "set -e\n");
		writeFileSync(files.body, "#!/bin/bash\nexit 7\n");
		writeFileSync(files.wrapper, buildCleanupWrapper(files, launchDialect().runScript(files.body, { shellPath: "/bin/bash" })));

		spawnSync("/bin/sh", ["-c", realRunnerCommand(files.wrapper)], { encoding: "utf8", env: { ...process.env, BASH_ENV: bashEnv } });

		expect(readFileSync(files.status, "utf8")).toBe("7");
	});

	it("records the body's own status when SHELLOPTS exports errexit", async () => {
		const files = cleanupScriptFiles(TASK_ID);
		writeFileSync(files.body, "#!/bin/bash\nfalse\nexit 0\n");
		writeFileSync(files.wrapper, buildCleanupWrapper(files, launchDialect().runScript(files.body, { shellPath: "/bin/bash" })));
		const env = { ...process.env, SHELLOPTS: "errexit" };
		const direct = spawnSync("/bin/bash", [files.body], { env }).status;

		spawnSync("/bin/sh", ["-c", realRunnerCommand(files.wrapper)], { encoding: "utf8", env });

		expect(direct).toBe(1);
		expect(readFileSync(files.status, "utf8")).toBe(String(direct));
	});

	it("keeps the last 20 lines of the output, without escape sequences", async () => {
		const files = cleanupScriptFiles(TASK_ID);
		const lines = Array.from({ length: 30 }, (_, i) => `\u001b[1mline ${i + 1}\u001b[0m`);
		writeFileSync(files.log, `${lines.join("\n")}\n`);

		const tail = (await readCleanupLogTail(files)).split("\n");

		expect(tail).toHaveLength(20);
		expect(tail[0]).toBe("line 11");
		expect(tail[19]).toBe("line 30");
	});

	it("reads only a bounded range from the end of a large log", async () => {
		const files = cleanupScriptFiles(TASK_ID);
		const lines = Array.from({ length: 200_000 }, (_, i) => `output line ${i + 1}`);
		writeFileSync(files.log, `${lines.join("\n")}\n`);
		const probe = await open(files.log, "r");
		const spy = vi.spyOn(Object.getPrototypeOf(probe), "read");
		await probe.close();

		const tail = (await readCleanupLogTail(files)).split("\n");

		expect(tail).toHaveLength(20);
		expect(tail[0]).toBe("output line 199981");
		expect(tail[19]).toBe("output line 200000");
		expect(spy).toHaveBeenCalled();
		for (const [buffer] of spy.mock.calls) expect((buffer as Buffer).length).toBeLessThanOrEqual(CLEANUP_LOG_READ_BYTES);
		spy.mockRestore();
	});

	it("drops the line a mid-file read cut, instead of showing half of it", async () => {
		const files = cleanupScriptFiles(TASK_ID);
		writeFileSync(files.log, `${"é".repeat(CLEANUP_LOG_READ_BYTES)}\nlast line\n`);

		expect(await readCleanupLogTail(files)).toBe("last line");
	});

	it("shows a marker instead of a single final line longer than the read range", async () => {
		const files = cleanupScriptFiles(TASK_ID);
		writeFileSync(files.log, `early output\n${"x".repeat(CLEANUP_LOG_READ_BYTES + 4000)}diagnostic-tail\n`);

		expect(await readCleanupLogTail(files)).toBe(CLEANUP_LOG_TOO_LONG);
	});
});
