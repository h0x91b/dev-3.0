import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
import type { AgentMessageLogRow } from "../../shared/agent-message-log";
import type { PendingApprovalSummary } from "../../shared/agent-approval";

// Isolated fixtures: two boards in memory, no tasks.json, no socket, no tmux, no GitHub.
const state = vi.hoisted(() => ({
	boards: [] as Array<{ project: Project; tasks: Task[] }>,
	logs: new Map<string, AgentMessageLogRow[]>(),
	approvals: [] as PendingApprovalSummary[],
	reads: [] as string[],
}));

vi.mock("../task-lineage", () => ({ allBoards: vi.fn(async () => state.boards) }));
vi.mock("../agent-message-log", () => ({
	readAgentMessageLog: vi.fn((project: Project, limit: number) => {
		state.reads.push(`${project.id}:${limit}`);
		return { rows: state.logs.get(project.id) ?? [], oldestDay: null, retentionDays: null, hasMore: false };
	}),
}));
vi.mock("../agent-requests", () => ({ listPendingApprovalSummaries: vi.fn(() => state.approvals) }));
vi.mock("../cli-socket/task-resolution", () => {
	const parseSeqRef = (ref: string) => {
		const m = /^seq:(?:([^/]+)\/)?(\d+)$/.exec(ref);
		return m ? { seq: Number(m[2]), project: m[1] } : null;
	};
	const taskMatchesSeqRef = (t: Task, ref: { seq: number }) => t.seq === ref.seq;
	const findTaskByRef = (tasks: Task[], ref: string) => {
		const seq = parseSeqRef(ref);
		return tasks.find((t) => (seq ? t.seq === seq.seq : t.id === ref || t.id.startsWith(ref))) ?? null;
	};
	return {
		parseSeqRef,
		taskMatchesSeqRef,
		findTaskByRef,
		resolveTaskAcrossProjects: vi.fn(async (ref: string) => {
			for (const board of state.boards) {
				const task = board.tasks.find((t) => t.id === ref || t.id.startsWith(ref));
				if (task) return { project: board.project, task };
			}
			return null;
		}),
	};
});
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

vi.resetModules();
const { loadTaskWatchSnapshot, watchEventsFor, TaskWatchParentNotFoundError } = await import("../task-watch-snapshot");
const { agentPromptLedger } = await import("../agent-prompt-ledger");
const { recordTaskActivity, forgetTaskActivity } = await import("../task-activity");

const A = { id: "aaaaaaaa-0000", name: "Board A", path: "/repo/board-a", customColumns: [{ id: "col-hold", name: "On hold", color: "#000", llmInstruction: "" }] } as unknown as Project;
const B = { id: "bbbbbbbb-0000", name: "Board B" } as unknown as Project;
const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const ago = (m: number) => new Date(NOW - m * 60_000).toISOString();

function t(project: Project, overrides: Partial<Task> & { id: string; seq: number }): Task {
	return {
		projectId: project.id,
		title: `Task ${overrides.seq}`,
		description: "",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: `/wt/${overrides.id}`,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: "claude",
		configId: null,
		createdAt: ago(600),
		updatedAt: ago(1),
		statusEnteredAt: ago(20),
		runtimeState: { runtime: "running", updatedAt: NOW },
		...overrides,
	} as Task;
}

const childOf = (parent: Task) => ({ origin: { kind: "task" as const, taskId: parent.id, projectId: parent.projectId } });

function row(overrides: Partial<AgentMessageLogRow>): AgentMessageLogRow {
	return { v: 1, at: ago(1), fromTaskId: null, fromSeq: null, toTaskId: "x", toSeq: 0, toProjectId: A.id, kind: "immediate", body: "SECRET BODY", bodyKind: "inline", status: "delivered", ...overrides } as AgentMessageLogRow;
}

let parent: Task;
let parentVariant: Task;

beforeEach(() => {
	agentPromptLedger.reset();
	state.reads = [];
	state.approvals = [];
	parent = t(A, { id: "parent-1", seq: 1, groupId: "g1", variantIndex: 1, taskType: "coordinator" });
	parentVariant = t(A, { id: "parent-2", seq: 1, groupId: "g1", variantIndex: 2 });
	const quiet = t(A, { id: "quiet-0001", seq: 10, title: "Healthy quiet job", ...childOf(parent), sessionState: { panes: [{ paneId: "%1", agentCmd: "claude", sessionId: "s1", agentId: "claude", configId: null, main: true }] } });
	const exited = t(A, { id: "exited-001", seq: 11, title: "Exited agent", agentExitedAt: ago(45), ...childOf(parent) });
	const asks = t(A, { id: "asks-00001", seq: 12, title: "Needs input", status: "user-questions", statusEnteredAt: ago(12), ...childOf(parentVariant),
		sessionState: { panes: [{ paneId: "%7", agentCmd: "claude", sessionId: "s-new", agentId: "claude", configId: null, main: true }] } });
	const merged = t(B, { id: "merged-001", seq: 3, title: "Merged elsewhere", status: "review-by-user", manualCompletion: true, prNumber: 55,
		pullRequests: [{ number: 55, url: "https://x/55", state: "MERGED", firstSeenAt: ago(300) }], ...childOf(parent) });
	const held = t(A, { id: "held-00001", seq: 13, title: "Parked in custom column", customColumnId: "col-hold", runtimeState: undefined, ...childOf(parent) });
	const done = t(B, { id: "done-00001", seq: 4, status: "completed", ...childOf(parent) });
	const stranger = t(A, { id: "strange-01", seq: 14, title: "Not a child", agentExitedAt: ago(5) });
	const grandchild = t(B, { id: "grand-0001", seq: 5, ...childOf(quiet) });
	state.boards = [
		{ project: A, tasks: [parent, parentVariant, quiet, exited, asks, held, stranger] },
		{ project: B, tasks: [merged, done, grandchild] },
	];
	state.logs = new Map([
		[A.id, [
			row({ at: ago(14), fromTaskId: "asks-00001", toTaskId: "parent-2", subject: "contract\nready", messageId: "m-2" }),
			row({ at: ago(40), fromTaskId: "asks-00001", toTaskId: "parent-1", subject: "older report", messageId: "m-1" }),
			row({ at: ago(30), fromTaskId: "parent-1", toTaskId: "quiet-0001", subject: "go" }),
			row({ at: ago(2), fromTaskId: "exited-001", toTaskId: "parent-1", status: "not-delivered", subject: "lost" }),
		]],
	]);
	for (const id of ["quiet-0001", "exited-001", "asks-00001", "merged-001", "held-00001"]) forgetTaskActivity(id);
	recordTaskActivity("quiet-0001", NOW - 2 * 3_600_000);
	recordTaskActivity("asks-00001", NOW - 12 * 60_000);
});

describe("loadTaskWatchSnapshot", () => {
	it("lists the direct children of the whole parent group across boards, actionable first", async () => {
		agentPromptLedger.claudePermissionRequest({ taskId: "asks-00001", sessionId: "s-old", paneId: "%3", toolName: "Bash" } as never);
		const snap = await loadTaskWatchSnapshot({ parentRef: "parent-1", now: NOW });

		expect(snap.parent).toMatchObject({ taskId: "parent-1", seq: 1, variantIndex: 1, projectName: "Board A" });
		expect(snap.items.map((i) => i.taskId)).toEqual(["asks-00001", "exited-001", "merged-001", "quiet-0001", "held-00001"]);
		expect(snap.counts).toEqual({ shown: 5, actionable: 3, closedHidden: 1 });

		const asks = snap.items[0]!;
		expect(asks.conditions.map((c) => c.kind)).toEqual(["needs-input", "stale-prompt"]);
		expect(asks.lastReport).toEqual({ at: ago(14), subject: "contract ready", messageId: "m-2" });
		expect(asks.waiting[0]).toMatchObject({ on: "parent", kind: "reply" });

		expect(snap.items[1]!.conditions[0]).toMatchObject({ kind: "agent-exited", version: ago(45) });
		expect(snap.items[1]!.lastReport).toBeNull();

		const merged = snap.items[2]!;
		expect(merged).toMatchObject({ ref: "seq:bbbbbbbb/3", projectName: "Board B", manualCompletion: true, pr: { number: 55, state: "merged" } });
		expect(merged.conditions.map((c) => c.id)).toEqual(["pr-merged-open:55", "activity-unknown"]);
		expect(merged.events).toEqual([{ id: "pr-merged-open:55", version: "1" }]);

		const quiet = snap.items[3]!;
		expect(quiet.conditions).toEqual([]);
		expect(quiet.lastActivityAt).toBe(ago(120));
		expect(quiet.waiting).toEqual([{ on: "child", kind: "reply", detail: "parent wrote last; no report since", since: ago(30) }]);

		const held = snap.items[4]!;
		expect(held.column).toEqual({ status: "in-progress", customColumnId: "col-hold", label: "On hold" });
		expect(held.agent.state).toBe("unknown");
		expect(held.conditions.map((c) => [c.kind, c.actionable])).toEqual([["activity-unknown", false]]);
	});

	it("never carries message bodies", async () => {
		const snap = await loadTaskWatchSnapshot({ parentRef: "parent-1", now: NOW });
		expect(JSON.stringify(snap)).not.toContain("SECRET BODY");
	});

	it("reads each involved board's log once, bounded", async () => {
		await loadTaskWatchSnapshot({ parentRef: "parent-1", now: NOW });
		expect(state.reads.sort()).toEqual([`${A.id}:2000`, `${B.id}:2000`]);
	});

	it("raises a live prompt on the current main pane as needing the user", async () => {
		agentPromptLedger.claudePermissionRequest({ taskId: "asks-00001", sessionId: "s-new", paneId: "%7", toolName: "Edit" } as never);
		const snap = await loadTaskWatchSnapshot({ parentRef: "parent-1", now: NOW });
		expect(snap.items[0]!.conditions.map((c) => c.kind)).toEqual(["prompt-open"]);
	});

	it("puts a pending approval of a child first", async () => {
		state.approvals = [{ requestId: "req-9", kind: "complete", taskId: "quiet-0001", projectId: A.id, createdAt: ago(1) } as PendingApprovalSummary];
		const snap = await loadTaskWatchSnapshot({ parentRef: "parent-1", now: NOW });
		expect(snap.items[0]!.taskId).toBe("quiet-0001");
		expect(snap.items[0]!.events).toEqual([{ id: "approval:complete", version: "req-9" }]);
	});

	it("shows closed children with --all and keeps them last", async () => {
		const snap = await loadTaskWatchSnapshot({ parentRef: "parent-1", includeClosed: true, now: NOW });
		expect(snap.items[snap.items.length - 1]).toMatchObject({ taskId: "done-00001", closed: true, conditions: [] });
		expect(snap.counts.closedHidden).toBe(0);
	});

	it("adds followed tasks and hides muted children", async () => {
		const snap = await loadTaskWatchSnapshot({
			parentRef: "parent-1", now: NOW,
			followed: [{ projectId: A.id, taskId: "strange-01" }],
			muted: new Set([`${A.id}:exited-001`]),
		});
		expect(snap.items.find((i) => i.taskId === "strange-01")).toMatchObject({ relation: "followed" });
		expect(snap.items.some((i) => i.taskId === "exited-001")).toBe(false);
		expect(snap.items.some((i) => i.taskId === "grand-0001")).toBe(false);
	});

	it("resolves what a task depends on across boards, live, and never mixes boards up", async () => {
		const dependsOn = new Map([[`${A.id}:quiet-0001`, [
			{ projectId: B.id, taskId: "merged-001" }, { projectId: B.id, taskId: "done-00001" }, { projectId: A.id, taskId: "exited-001" }, { projectId: A.id, taskId: "never-was1" },
		]], [`${B.id}:exited-001`, [{ projectId: A.id, taskId: "quiet-0001" }]]]);
		const snap = await loadTaskWatchSnapshot({ parentRef: "parent-1", now: NOW, watchMemory: async () => ({ followed: [], muted: new Set(), dependsOn }) });
		expect(snap.items.find((i) => i.taskId === "quiet-0001")?.dependencies?.map(({ ref, state }) => [ref, state])).toEqual([
			["seq:bbbbbbbb/3", "merged"], ["seq:bbbbbbbb/4", "done"], ["seq:11", "open"], ["seq:aaaaaaaa/0", "gone"],
		]);
		expect(snap.items.find((i) => i.taskId === "exited-001")?.dependencies).toBeUndefined();
	});

	it("scopes a bare seq to the given board and throws a typed error for a missing parent", async () => {
		const snap = await loadTaskWatchSnapshot({ parentRef: "seq:3", projectId: B.id, now: NOW });
		expect(snap.parent.taskId).toBe("merged-001");
		expect(snap.items).toEqual([]);
		await expect(loadTaskWatchSnapshot({ parentRef: "nope", now: NOW })).rejects.toBeInstanceOf(TaskWatchParentNotFoundError);
	});
});

describe("dev3 Agent turn", () => {
	it("is busy only while a live dev3 holds a chat's run lock, whatever the card says", async () => {
		const { DEV3_HOME } = await import("../paths");
		const { harnessTaskDataDir } = await import("../../shared/project-storage");
		const { harnessConversationKey } = await import("../../shared/harness-chats");
		const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
		const harness = t(A, { id: "agent-0001", seq: 20, agentId: "builtin-dev3", status: "review-by-user", harnessChats: [{ id: "c2" }] as never, ...childOf(parent) });
		state.boards[0]!.tasks.push(harness);
		const lockIn = (key: string, pid: number) => {
			const dir = harnessTaskDataDir(DEV3_HOME, A as never, key);
			mkdirSync(dir, { recursive: true });
			writeFileSync(`${dir}/run.lock`, JSON.stringify({ pid, instance: "other-dev3", runId: "r1", startedAt: new Date().toISOString() }));
			return dir;
		};
		const turn = async () => (await loadTaskWatchSnapshot({ parentRef: "parent-1", now: NOW })).items.find((i) => i.taskId === "agent-0001")!.turn;

		expect(await turn()).toEqual({ state: "idle", since: null, source: "harness" });
		const second = lockIn(harnessConversationKey("agent-0001", "c2"), process.ppid);
		expect(await turn()).toEqual({ state: "busy", since: null, source: "harness" });
		rmSync(second, { recursive: true, force: true });
		// A crash leaves the lock behind with a dead owner: the card may still say working, the turn is not running.
		const main = lockIn("agent-0001", 2 ** 22 + 12345);
		expect(await turn()).toEqual({ state: "idle", since: null, source: "harness" });
		rmSync(main, { recursive: true, force: true });
	});
});

describe("mixed child: terminal task whose primary is a dev3 chat", () => {
	it("is busy from the chat's run lock while the terminal shows no panes, never a false exit", async () => {
		const { DEV3_HOME } = await import("../paths");
		const { harnessTaskDataDir } = await import("../../shared/project-storage");
		const { harnessConversationKey } = await import("../../shared/harness-chats");
		const { setOwnHarnessEnabled } = await import("../harness-visibility");
		const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
		const mixed = t(A, {
			id: "mixed-0001", seq: 21, agentId: "claude", agentExitedAt: ago(50), runtimeState: { runtime: "idle", updatedAt: NOW },
			sessionState: { panes: [] }, harnessChats: [{ id: "m1" }] as never, primaryChatId: "m1", ...childOf(parent),
		});
		state.boards[0]!.tasks.push(mixed);
		const dir = harnessTaskDataDir(DEV3_HOME, A as never, harnessConversationKey("mixed-0001", "m1"));
		mkdirSync(dir, { recursive: true });
		writeFileSync(`${dir}/run.lock`, JSON.stringify({ pid: process.ppid, instance: "other-dev3", runId: "r1", startedAt: new Date().toISOString() }));
		const item = async () => (await loadTaskWatchSnapshot({ parentRef: "parent-1", now: NOW })).items.find((i) => i.taskId === "mixed-0001")!;
		try {
			setOwnHarnessEnabled(true);
			const seen = await item();
			expect(seen.agent).toEqual({ state: "harness" });
			expect(seen.turn).toEqual({ state: "busy", since: null, source: "harness" });
			expect(seen.events).toEqual([]);
			setOwnHarnessEnabled(false);
			expect((await item()).agent).toEqual({ state: "disconnected" });
		} finally {
			setOwnHarnessEnabled(false);
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("watchEventsFor", () => {
	it("answers for any task, child or not, closed or on another board", async () => {
		const [board] = state.boards;
		expect(await watchEventsFor(board!.project, board!.tasks.find((x) => x.id === "strange-01")!)).toEqual({ closed: false, events: [{ id: "agent-exited", version: ago(5) }] });
		const b = state.boards[1]!;
		expect(await watchEventsFor(b.project, b.tasks.find((x) => x.id === "done-00001")!)).toEqual({ closed: true, events: [] });
		expect(await watchEventsFor(b.project, b.tasks.find((x) => x.id === "merged-001")!)).toEqual({ closed: false, events: [{ id: "pr-merged-open:55", version: "1" }] });
	});
});
