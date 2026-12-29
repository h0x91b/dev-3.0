/**
 * A failing cleanup script shows an error toast and a task note, never blocks
 * teardown. The tmux client exits 0 regardless, so the verdict is the status file.
 */
import { spawnSync } from "node:child_process";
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
	assertNoMovedAgentPane: vi.fn(async () => undefined),
	forgetClosedAgentPanes: vi.fn(async () => undefined),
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

import { pushCliAttention, pushCliToast } from "../../rpc-handlers/shared";
import { buildGeneratedScriptRunnerCommand as realRunnerCommand } from "../../rpc-handlers/shared-pure";
import { addNote } from "../../board-operations/task-notes";
import { runHeadlessScript } from "../headless-script-run";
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

	it("reports a failed session start and still returns, so teardown goes on", async () => {
		vi.mocked(tmux.spawnAttachedSession).mockImplementation(() => {
			throw new Error("open terminal failed");
		});

		await expect(runCleanupScript(task(), project(), transitionTo("completed"))).resolves.toBeUndefined();

		expect(vi.mocked(pushCliToast).mock.calls[0][0]).toMatchObject({ messageKey: "kanban.cleanupCouldNotStart" });
		expect(vi.mocked(pushCliToast).mock.calls[0][0].message).toContain("it could not be started (open terminal failed)");
		expect(addNote).toHaveBeenCalledTimes(1);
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

	it("masks secret-looking assignments in the note", async () => {
		fakeSession({ status: "1", log: "using API_KEY=abc123 and DB_PASSWORD: hunter2\nplain line\n" });

		await runCleanupScript(task(), project(), transitionTo("completed"));

		const content = vi.mocked(addNote).mock.calls[0][3];
		expect(content).toContain("using API_KEY=[redacted] and DB_PASSWORD: [redacted]");
		expect(content).toContain("plain line");
		expect(content).not.toContain("abc123");
		expect(content).not.toContain("hunter2");
	});
});

describe("redactSecrets", () => {
	it.each([
		["NAME=value", "GITHUB_TOKEN=ghp_x1", "GITHUB_TOKEN=[redacted]"],
		["escaped quote inside a quoted value", 'API_KEY="abc\\"def ghi" ok', "API_KEY=[redacted] ok"],
		["JSON key", '"password": "abc"', '"password": [redacted]'],
		["X- header", "X-Api-Key: abc", "X-Api-Key: [redacted]"],
		["Bearer", "Authorization: Bearer abc.def", "Authorization: Bearer [redacted]"],
		["prose: docker error", "docker: error: secret: not found", "docker: error: secret: not found"],
		["Digest keeps no response", 'Authorization: Digest username="u", response="abc123"', "Authorization: Digest [redacted]"],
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
});
