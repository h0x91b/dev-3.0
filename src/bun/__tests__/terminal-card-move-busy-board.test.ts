/** Terminal agents' hooks while the board file is really locked: real handlers, store and lock. */
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/terminal-card-move`);

vi.mock("electrobun/bun", () => ({ Utils: { showNotification: vi.fn() }, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {} }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../paths", async (original) => ({ ...(await original<object>()), DEV3_HOME: TEST_HOME, OPS_DIR: `${TEST_HOME}/ops` }));
// The real lock, given up after 40 ms instead of 15 s.
// Runs twenty times faster, like every long timer here.
vi.mock("../file-lock-limits", async (original) => ({ ...(await original<object>()), LOCK_PATIENCE_MS: 1_000 }));
vi.mock("../file-lock", async (original) => {
	const real = await original<typeof import("../file-lock")>();
	return { ...real, withFileLock: <T>(file: string, fn: () => Promise<T>) => real.withFileLock(file, fn, { timeout: 40, retries: 0, staleThreshold: 60_000 }) };
});
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}), taskCodexHomes: vi.fn(async () => []) }));
vi.mock("../agent-terminal-prompt-log", () => ({ recordTerminalPromptSubmission: vi.fn(() => "suppressed") }));
vi.mock("../task-sessions", () => ({ rememberTaskSession: vi.fn() }));
vi.mock("../codex-resume-home", () => ({ isInteractiveCodexConversation: vi.fn(async () => true) }));
// What the lifecycle does with such a move, less its other side effects: read, ask the guard, ask it again and write under the lock, badge.
vi.mock("../rpc-handlers", async () => {
	const store = await import("../data");
	const { takeEarlyQuestionsBadge } = await import("../early-questions-badge");
	const shared = await import("../rpc-handlers/shared");
	type Move = { projectId: string; taskId: string; newStatus: Task["status"]; keepCustomColumn?: boolean; ifStatus: string; skipQuestionsBadge?: boolean; usageLimit?: Task["usageLimit"] };
	const moveTaskIf = vi.fn(async (move: Move, guard: (task: Task) => boolean) => {
		const project = await store.getProject(move.projectId);
		const task = await store.getTask(project, move.taskId);
		if (!guard(task) || !move.ifStatus.split(",").includes(task.status)) return task;
		const updated = await store.updateTask(project, task.id, {
			status: move.newStatus, ...(move.keepCustomColumn ? {} : { customColumnId: null }), ...(move.usageLimit ? { usageLimit: move.usageLimit } : {}),
		}, { ifStatus: move.ifStatus, stillWanted: guard });
		if (updated.status === "user-questions" && task.status !== "user-questions" && !move.skipQuestionsBadge && !takeEarlyQuestionsBadge(task.id)) shared.pushCliAttention({ taskId: task.id, projectId: task.projectId, reason: "", kind: "questions" });
		return updated;
	});
	return { ...shared, moveTaskIf, moveTask: vi.fn((move: Move) => moveTaskIf(move, () => true)) };
});

import { requireTestSandbox } from "../../../test-isolation";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { CLAUDE_BACKGROUND_STALE_MS, agentApprovals } from "../agent-approval-state";
import { claudeSessionWatches } from "../claude-session-watch";
import { agentHandlers } from "../cli-socket/agent-commands";
import { scheduleBackgroundExpiry } from "../cli-socket/background-agent-expiry";
import { applyClaudeHookStatus } from "../cli-socket/claude-hook-status";
import { claudePromptHookHandlers } from "../cli-socket/claude-prompt-hook-commands";
import { hookMailboxHandlers } from "../cli-socket/hook-mailbox-commands";
import * as data from "../data";
import { _resetExtraAgentExitForTests } from "../extra-agent-exit";
import { cardMovesPending, cardMovesSettled } from "../pending-card-moves";
import { __resetQuitConfirmedForTests, holdQuitForCardMoves } from "../quit-manager";
import { restartWhenIdle } from "../restart-gate";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { moveTask, moveTaskIf } from "../rpc-handlers";
import { setPushMessage } from "../rpc-handlers/shared";

const project = { id: "p1", name: "app", path: "/tmp/busy-terminals", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2026-01-01T00:00:00Z", customColumns: [{ id: "col", name: "On hold", color: "#000", llmInstruction: "" }] } as unknown as Project;
const realSetTimeout = globalThis.setTimeout;
const dataDir = `${TEST_HOME}/data/tmp-busy-terminals`;
const board = `${dataDir}/tasks.json`;
const worktree = `${TEST_HOME}/worktree`;
const LONG_AGO = "2026-01-01T00:00:00.000Z";
const CLAUDE = { paneId: "%1", sessionId: "claude-session" };
const CODEX = { paneId: "%2", sessionId: "codex-session" };
const base = { taskId: "t1", projectId: "p1" };
const ctx = {} as Parameters<NonNullable<(typeof agentHandlers)["task.agentHook"]>>[1];

const seed = (over: Partial<Task> = {}) => writeFileSync(board, JSON.stringify([{
	id: "t1", seq: 1, projectId: "p1", title: "T", description: "d", status: "in-progress", priority: "P3", baseBranch: "main", worktreePath: worktree, branchName: null,
	groupId: null, variantIndex: null, agentId: "builtin-claude", configId: null, createdAt: LONG_AGO, updatedAt: LONG_AGO, movedAt: LONG_AGO, labelIds: [], customColumnId: null,
	sessionState: { panes: [
		{ ...CLAUDE, agentCmd: "claude", agentId: null, configId: null, main: true },
		{ ...CODEX, agentCmd: "codex", agentId: null, configId: null, main: false },
	] }, ...over,
}]));
const card = () => (JSON.parse(readFileSync(board, "utf8")) as Task[])[0];
/** Waits for a write that has landed but not let go of the lock yet. */
const lock = () => vi.waitFor(() => mkdirSync(`${board}.lock`), { timeout: 5_000 });
const unlock = () => rmdirSync(`${board}.lock`);
const lands = (status: Task["status"]) => vi.waitFor(() => expect(card().status).toBe(status), { timeout: 5_000 });
const allSettled = () => vi.waitFor(() => expect(cardMovesPending()).toBe(false), { timeout: 5_000 });

const push = vi.fn();
/** Red-badge events, in order: `+` raised, `-` taken back, a text for an alert with its own reason. */
const badges = () => push.mock.calls.filter(([name]) => name === "cliAttention").map(([, event]) => (event.kind === "questions" ? (event.withdraw ? "-" : "+") : event.reason));

let clock = 0;
function claudeState(status: "busy" | "idle") {
	writeFileSync(join(TEST_HOME, "sessions", `${process.pid}.json`), JSON.stringify({
		pid: process.pid, startedAt: 1, sessionId: CLAUDE.sessionId, cwd: worktree, kind: "interactive", entrypoint: "cli", status, statusUpdatedAt: Date.now() + ++clock,
	}));
}
const claude = {
	prompt: () => agentHandlers["task.promptSubmitted"]!({ ...base, harness: "claude", prompt: "go", ...CLAUDE, sessionStateDirectory: join(TEST_HOME, "sessions") }, ctx),
	pre: () => claudePromptHookHandlers["task.claudePreToolUse"]!({ ...base, ...CLAUDE, toolName: "Bash", toolUseId: "c-1" }, ctx),
	permission: () => claudePromptHookHandlers["task.claudePermissionRequest"]!({ ...base, ...CLAUDE, toolName: "Bash" }, ctx),
	post: () => hookMailboxHandlers["task.claudePostToolUse"]!({ ...base, ...CLAUDE, toolName: "Bash", toolUseId: "c-1" }, ctx),
	stop: () => agentHandlers["task.claudeTurnEnded"]!({ ...base, ...CLAUDE, stopTarget: "review-by-user" }, ctx),
	fail: () => agentHandlers["task.claudeStopFailure"]!({ ...base, ...CLAUDE, error: "server_error" }, ctx),
	limit: () => agentHandlers["task.claudeStopFailure"]!({ ...base, ...CLAUDE, error: "rate_limit", lastAssistantMessage: "You've hit your limit" }, ctx),
};
const codex = (event: string, extra: Record<string, unknown> = {}) => agentHandlers["task.agentHook"]!({ ...base, harness: "codex", ...CODEX, event, ...extra }, ctx);

beforeEach(() => {
	requireTestSandbox();
	rmSync(TEST_HOME, { recursive: true, force: true });
	for (const dir of [dataDir, worktree, `${TEST_HOME}/sessions`]) mkdirSync(dir, { recursive: true });
	writeFileSync(`${TEST_HOME}/projects.json`, JSON.stringify([project]));
	data._resetDataCaches();
	vi.clearAllMocks();
	_resetExtraAgentExitForTests();
	agentPromptLedger.reset();
	agentApprovals.forgetTask("t1");
	__resetQuitConfirmedForTests();
	setPushMessage(push);
	setOwnHarnessEnabled(true);
	// Backoffs and limits run twenty times faster.
	vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => realSetTimeout(run, ms >= 1_000 ? ms / 20 : ms)) as typeof setTimeout);
	claudeState("busy");
	seed();
});

afterEach(async () => {
	await allSettled();
	// A write still letting go of its lock would take the next test's.
	await vi.waitFor(() => expect(existsSync(`${board}.lock`)).toBe(false), { timeout: 5_000 });
	claudeSessionWatches.close();
	setOwnHarnessEnabled(false);
	vi.restoreAllMocks();
});

describe("a terminal agent's hook on a free board", () => {
	it("moves the card with one ordinary move and one badge", async () => {
		await claude.permission();
		expect(card().status).toBe("user-questions");
		expect(moveTask).toHaveBeenCalledTimes(1);
		expect(moveTaskIf).toHaveBeenCalledTimes(1);
		expect(badges()).toEqual(["+"]);
	});
});

describe("a terminal agent's hook while the board is locked", () => {
	it("raises a permission request's badge at once and once, and moves the card when the lock goes", async () => {
		await lock();
		await claude.permission();
		expect(card().status).toBe("in-progress");
		expect(badges()).toEqual(["+"]);
		await claude.permission();
		unlock();
		await lands("user-questions");
		await allSettled();
		expect(badges()).toEqual(["+"]);
	});

	it("takes a question opened behind a stuck start for the newer status", async () => {
		seed({ status: "review-by-user" });
		await lock();
		await claude.prompt();
		await claude.permission();
		unlock();
		await lands("user-questions");
		expect(badges()).toEqual(["+"]);
	});

	it("takes the badge down again when the answer comes before the card could move", async () => {
		await lock();
		await claude.pre();
		await claude.permission();
		await claude.post();
		expect(badges()).toEqual(["+", "-"]);
		unlock();
		await allSettled();
		expect(card()).toMatchObject({ status: "in-progress", movedAt: LONG_AGO });
	});

	it("never writes a status that was called off while its write waited for the lock", async () => {
		await lock();
		await claude.permission();
		// The late try has read the card and passed its check: its write waits for the lock when the answer comes.
		await vi.waitFor(() => expect(vi.mocked(moveTaskIf).mock.calls.length).toBeGreaterThan(1), { interval: 1 });
		await new Promise((resolve) => realSetTimeout(resolve, 5));
		await claude.post();
		unlock();
		await allSettled();
		expect(card()).toMatchObject({ status: "in-progress", movedAt: LONG_AGO });
		expect(card().movements ?? []).toEqual([]);
	});

	it("sends a review agent back to its own column after an answer it got meanwhile", async () => {
		seed({ status: "review-by-ai" });
		await lock();
		await codex("PermissionRequest", { toolName: "Bash", toolUseId: "x-1" });
		unlock();
		await lands("user-questions");
		await codex("PostToolUse", { toolName: "Bash", toolUseId: "x-1" });
		await lands("review-by-ai");
	});

	it("judges a stop behind a stuck start by the start", async () => {
		seed({ status: "user-questions" });
		await lock();
		await claude.prompt();
		await claude.stop();
		unlock();
		await lands("review-by-user");
	});

	it("keeps one pane's question when the other pane stops", async () => {
		await lock();
		await codex("PermissionRequest", { toolName: "Bash", toolUseId: "x-1" });
		await claude.stop();
		unlock();
		await lands("user-questions");
		await allSettled();
		expect(card().status).toBe("user-questions");
		expect(badges()).toEqual(["+"]);
	});

	it("ignores an extra pane's stop beside the working main agent", async () => {
		seed({ status: "review-by-user" });
		await lock();
		await claude.prompt();
		await codex("Stop");
		unlock();
		await lands("in-progress");
		await allSettled();
		expect(card().status).toBe("in-progress");
	});

	it("drops the status when a dev3 chat became the main agent meanwhile", async () => {
		await lock();
		await claude.permission();
		seed({ primaryChatId: "chat-1", harnessChats: [{ id: "chat-1" }] } as unknown as Partial<Task>);
		unlock();
		await allSettled();
		expect(card().status).toBe("in-progress");
		expect(badges()).toEqual(["+", "-"]);
	});

	it.each([
		["another status", { status: "review-by-user" }],
		["a closed card", { status: "completed" }],
		["there and back", { status: "in-progress" }],
	] as [string, Partial<Task>][])("gives way to the user's own move: %s", async (_name, moved) => {
		await lock();
		await claude.permission();
		seed({ movedAt: "2026-02-01T00:00:00.000Z", ...moved });
		unlock();
		await allSettled();
		expect(card().status).toBe(moved.status);
		expect(badges()).toEqual(["+", "-"]);
	});

	it("gives a hibernated card up", async () => {
		await lock();
		await claude.permission();
		seed({ hibernated: true });
		unlock();
		await allSettled();
		expect(card().status).toBe("in-progress");
	});

	it("tells of a failed turn once, with its usage limit on the card, and no second badge", async () => {
		await lock();
		await claude.limit();
		expect(badges()).toHaveLength(1);
		unlock();
		await lands("user-questions");
		await allSettled();
		expect(card().usageLimit).toBeTruthy();
		expect(badges()).toHaveLength(1);
	});

	it("keeps the badge of a question its turn then failed on", async () => {
		await lock();
		await claude.permission();
		await claude.fail();
		unlock();
		await lands("user-questions");
		await allSettled();
		expect(badges()).not.toContain("-");
		expect(badges()).toHaveLength(2);
	});

	it("lets a background agent's expiry see the status on its way", async () => {
		seed({ status: "review-by-user" });
		await lock();
		// A stuck start, its background agent, and the parent's stop: the card is on its way to Agent is Working.
		await claude.prompt();
		await applyClaudeHookStatus({ ...base, sessionId: CLAUDE.sessionId, event: "PreToolUse", agentId: "reader" }, ctx);
		await claude.stop();
		const expire = agentApprovals.expireStale.bind(agentApprovals);
		const expired = vi.spyOn(agentApprovals, "expireStale").mockImplementation((taskId, status) => expire(taskId, status, Date.now() + CLAUDE_BACKGROUND_STALE_MS));
		vi.spyOn(agentApprovals, "nextExpiry").mockReturnValueOnce(Date.now());
		scheduleBackgroundExpiry("t1", "p1");
		await vi.waitFor(() => expect(expired).toHaveReturnedWith("review-by-user"));
		unlock();
		await allSettled();
		expect(card()).toMatchObject({ status: "review-by-user", movedAt: LONG_AGO });
	});

	it("lets Escape see the status on its way", async () => {
		seed({ status: "review-by-user", sessionState: { panes: [{ ...CLAUDE, agentCmd: "claude", agentId: null, configId: null, main: true }] } });
		await lock();
		await claude.prompt();
		claudeState("idle");
		await claudeSessionWatches.check("t1", CLAUDE.paneId);
		unlock();
		await lands("user-questions");
		expect(badges()).toEqual([]);
	});

	it("takes a card out of its custom column for a turn, whatever that turn does behind the lock", async () => {
		seed({ status: "review-by-user", customColumnId: "col" });
		await lock();
		await claude.prompt();
		await claude.stop();
		unlock();
		await vi.waitFor(() => expect(card()).toMatchObject({ status: "review-by-user", customColumnId: null }), { timeout: 5_000 });
	});

	it("still fails the hook on any other error, and takes an early badge back", async () => {
		await expect(applyClaudeHookStatus({ ...base, taskId: "nobody", sessionId: "s", event: "PermissionRequest" }, ctx)).rejects.toThrow(/not found/i);
		await expect(codex("Nonsense")).rejects.toThrow(/Unsupported status hook event/);
		vi.mocked(moveTask).mockImplementationOnce(() => new Promise((_, reject) => realSetTimeout(() => reject(new Error("EACCES")), 150)));
		// The prompt hook hands the error to its command instead of throwing it.
		expect(await claude.permission()).toMatchObject({ moveError: "EACCES" });
		expect(badges()).toEqual(["+", "-"]);
		expect(cardMovesPending()).toBe(false);
	});
});

describe("leaving dev3 while a terminal agent's status waits", () => {
	it("quits once the status landed", async () => {
		await lock();
		await claude.permission();
		const quit = vi.fn();
		expect(holdQuitForCardMoves(quit)).toBe(true);
		await new Promise((resolve) => realSetTimeout(resolve, 100));
		expect(quit).not.toHaveBeenCalled();
		unlock();
		await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1), { timeout: 5_000 });
		expect(card().status).toBe("user-questions");
	});

	it("quits after 15 s all the same, at once when asked twice, and never waits without a status", async () => {
		const quit = vi.fn();
		expect(holdQuitForCardMoves(quit)).toBe(false);
		await lock();
		await claude.permission();
		expect(holdQuitForCardMoves(quit)).toBe(true);
		expect(holdQuitForCardMoves(quit)).toBe(false);
		await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1), { timeout: 3_000 });
		expect(card().status).toBe("in-progress");
		unlock();
	});

	it("waits for a hook still in its first try", async () => {
		await lock();
		const hook = claude.permission();
		await vi.waitFor(() => expect(cardMovesPending()).toBe(true));
		const settled = cardMovesSettled();
		await hook;
		unlock();
		await settled;
		expect(card().status).toBe("user-questions");
	});

	it("restarts only after the status landed", async () => {
		await lock();
		await claude.permission();
		const restart = vi.fn(async () => ({ restarting: false }));
		const asked = restartWhenIdle("update", restart);
		await new Promise((resolve) => realSetTimeout(resolve, 100));
		expect(restart).not.toHaveBeenCalled();
		unlock();
		await asked;
		expect(restart).toHaveBeenCalledTimes(1);
		expect(card().status).toBe("user-questions");
	});
});
