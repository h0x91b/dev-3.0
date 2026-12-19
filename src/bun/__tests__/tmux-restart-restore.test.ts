import { describe, expect, it } from "vitest";
import type { Task, TaskStatus } from "../../shared/types";
import { describeRestoreFailures, restoreTaskSessions, tasksToRestore, type RestoreOutcome, type RestoreTarget } from "../tmux-restart-restore";

const PANES = { panes: [{ main: true, agentCmd: "claude", sessionId: "s1", agentId: "builtin-claude", configId: null }] };

function task(id: string, status: TaskStatus = "in-progress", extra: Partial<Task> = {}): Task {
	return { id, seq: Number.parseInt(id.slice(0, 2), 16), variantIndex: null, title: id, status, worktreePath: `/wt/${id}`, sessionState: PANES, ...extra } as Task;
}

const board = (tasks: Task[]) => [{ project: { id: "p1" }, tasks }];
const session = (t: Task) => `dev3-${t.id.slice(0, 8)}`;

describe("tasksToRestore", () => {
	it("picks every task whose agent was live on the server, and leaves hibernated, draft and agentless ones alone", () => {
		const working = task("11111111-a");
		const waiting = task("22222222-b", "user-questions");
		const hibernated = task("33333333-c", "in-progress", { hibernated: true });
		const draft = task("44444444-d", "in-progress", { draft: true });
		const exited = task("55555555-e", "in-progress", { agentExitedAt: "2026-12-18T10:00:00.000Z", runtimeState: { runtime: "running", updatedAt: 1 } });
		const noPanes = task("66666666-f", "in-progress", { sessionState: { panes: [] } });
		const done = task("77777777-a", "completed");
		const noTerminal = task("88888888-b");
		const preparing = task("99999999-c", "in-progress", { preparing: true });
		const shuttingDown = task("aaaaaaaa-d", "in-progress", { shuttingDown: true });
		const all = [working, waiting, hibernated, draft, exited, noPanes, done, preparing, shuttingDown];
		const targets = tasksToRestore([...all.map(session), "dev3-pt-99999999", "scratch"], board([...all, noTerminal]));
		expect(targets.map((t) => t.taskId)).toEqual([working.id, waiting.id]);
		expect(targets[0]).toEqual({ taskId: working.id, projectId: "p1", seqLabel: "17", returnTo: null });
	});

	it("sends only AI Review back: an In Progress agent wakes idle, so Has Questions is honest", () => {
		const working = task("11111111-a");
		const reviewing = task("22222222-b", "review-by-ai");
		const waiting = task("33333333-c", "user-questions");
		const custom = task("44444444-d", "in-progress", { customColumnId: "col1" });
		const targets = tasksToRestore([working, reviewing, waiting, custom].map(session), board([working, reviewing, waiting, custom]));
		expect(targets.map((t) => t.returnTo)).toEqual([null, "review-by-ai", null, null]);
	});

	it("brings coordinators back first", () => {
		const plain = task("11111111-a");
		const coordinator = task("22222222-b", "in-progress", { taskType: "coordinator" });
		const targets = tasksToRestore([session(plain), session(coordinator)], board([plain, coordinator]));
		expect(targets.map((t) => t.taskId)).toEqual([coordinator.id, plain.id]);
	});
});

const target = (n: number): RestoreTarget => ({ taskId: `task-${n}`, projectId: "p1", seqLabel: String(n), returnTo: null });

describe("restoreTaskSessions", () => {
	it("resumes every target and never runs more than the cap at once", async () => {
		let inFlight = 0;
		let peak = 0;
		const resumed: string[] = [];
		const summary = await restoreTaskSessions([1, 2, 3, 4, 5].map(target), {
			concurrency: 2,
			staggerMs: 0,
			resume: async (t) => {
				peak = Math.max(peak, ++inFlight);
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlight--;
				resumed.push(t.taskId);
				return { kind: "resumed" };
			},
		});
		expect(peak).toBe(2);
		expect(resumed.sort()).toEqual(["task-1", "task-2", "task-3", "task-4", "task-5"]);
		expect(summary).toEqual({ total: 5, resumed: 5, failed: [] });
	});

	it("records a failed resume and keeps going with the rest", async () => {
		const outcomes: Record<string, () => Promise<RestoreOutcome>> = {
			"task-2": () => Promise.reject(new Error("no saved session")),
			"task-3": () => Promise.resolve({ kind: "partial", detail: "1 of 2 agent panes came back" }),
		};
		const called: string[] = [];
		const summary = await restoreTaskSessions([1, 2, 3, 4].map(target), {
			concurrency: 1,
			staggerMs: 0,
			resume: (t) => {
				called.push(t.taskId);
				return outcomes[t.taskId]?.() ?? Promise.resolve({ kind: "resumed" });
			},
		});
		expect(called).toEqual(["task-1", "task-2", "task-3", "task-4"]);
		expect(summary.resumed).toBe(2);
		expect(summary.failed).toEqual([
			{ ...target(2), reason: "no saved session" },
			{ ...target(3), reason: "1 of 2 agent panes came back" },
		]);
		expect(describeRestoreFailures(summary.failed)).toBe("#2: no saved session; #3: 1 of 2 agent panes came back");
	});

	it("counts a session somebody already brought back as resumed", async () => {
		const summary = await restoreTaskSessions([target(1)], { staggerMs: 0, resume: async () => ({ kind: "already-running" }) });
		expect(summary).toEqual({ total: 1, resumed: 1, failed: [] });
	});

	it("pauses between launches so the agents do not all boot at once", async () => {
		const pauses: number[] = [];
		await restoreTaskSessions([1, 2, 3].map(target), {
			concurrency: 1,
			staggerMs: 1500,
			sleep: async (ms) => {
				pauses.push(ms);
			},
			resume: async () => ({ kind: "resumed" }),
		});
		expect(pauses).toEqual([1500, 1500]);
	});
});
