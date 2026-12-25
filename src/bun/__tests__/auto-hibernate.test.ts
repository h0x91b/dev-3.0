import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoHibernateScheduler, type AutoHibernateDependencies } from "../auto-hibernate-scheduler";
import { canAutoHibernate } from "../../shared/auto-hibernate";
import { forgetTaskActivity, recordAutoHibernatePolicyChange } from "../task-activity";
import type { AutoHibernateSnoozes } from "../auto-hibernate-snoozes";
import type { Project, Task } from "../../shared/types";

const MINUTE = 60_000;
const project = { id: "project" } as Project;
let now: number;
let minutes: number | undefined;
let task: Task;
let output: number | null;
let deps: AutoHibernateDependencies;
let scheduler: AutoHibernateScheduler;
let changed: AutoHibernateDependencies["changed"];
let storedSnoozes: AutoHibernateSnoozes;

beforeEach(() => {
	now = Date.UTC(2026, 9, 26);
	minutes = 10;
	task = { id: "task", title: "Idle task", createdAt: new Date(now - MINUTE).toISOString(), status: "user-questions", worktreePath: "/worktree", updatedAt: new Date(now - MINUTE).toISOString() } as Task;
	output = now - MINUTE;
	changed = vi.fn();
	storedSnoozes = new Map();
	deps = {
		confirmMinutes: async () => 30,
		changed,
		minutes: async () => minutes,
		tasks: async () => [{ project, task }],
		outputAt: vi.fn(async () => output),
		hasSoleLiveAgent: vi.fn(async () => true),
		hibernate: vi.fn(async () => {}),
		loadSnoozes: async () => new Map(storedSnoozes),
		saveSnoozes: async snoozes => { storedSnoozes = new Map(snoozes); },
		onError: vi.fn(), now: () => now,
	};
	scheduler = new AutoHibernateScheduler(deps);
});

afterEach(() => { forgetTaskActivity("task"); });

describe("automatic hibernation", () => {
	it("suggests at the inactivity boundary, without unattended teardown", async () => {
		await scheduler.tick();
		now += 9 * MINUTE - 1;
		await scheduler.tick();
		expect(deps.hibernate).not.toHaveBeenCalled();
		now++;
		await scheduler.tick();
		expect(scheduler.getSuggestion()?.tasks).toHaveLength(1);
		expect(deps.hibernate).not.toHaveBeenCalled();
	});

	it("never treats an unreadable output time as idle", async () => {
		for (const value of [null, NaN, 0]) {
			scheduler = new AutoHibernateScheduler(deps);
			output = now - MINUTE;
			await scheduler.tick();
			now += 10 * MINUTE;
			output = value;
			await scheduler.tick();
			output = now - MINUTE;
			await scheduler.tick();
			expect(deps.hibernate, String(value)).not.toHaveBeenCalled();
		}
	});

	it("protects tasks that are working, finished, parked, mid-transition or kept alive", async () => {
		const base = { ...task };
		const patches: Partial<Task>[] = [
			{ status: "in-progress" }, { status: "review-by-ai" }, { status: "todo" }, { status: "completed" },
			{ status: "cancelled" }, { hibernated: true }, { draft: true }, { preparing: true },
			{ runtimeState: { runtime: "tearing-down", updatedAt: 1 } },
			{ runtimeState: { runtime: "idle", updatedAt: 1 } }, { worktreePath: null },
			{ keepAlive: { enabled: true } }, { customColumnId: "custom" },
		];
		for (const patch of patches) {
			const label = JSON.stringify(patch);
			task = { ...base, ...patch } as Task;
			expect(canAutoHibernate(task), label).toBe(false);
			scheduler = new AutoHibernateScheduler(deps);
			await scheduler.tick();
			now += 20 * MINUTE;
			await scheduler.tick();
			expect(deps.outputAt, label).not.toHaveBeenCalled();
			expect(deps.hibernate, label).not.toHaveBeenCalled();
		}
	});

	it("recovers from a failed probe without hibernating or retrying immediately", async () => {
		await scheduler.tick();
		now += 10 * MINUTE;
		vi.mocked(deps.outputAt).mockRejectedValueOnce(new Error("unreadable"));
		await scheduler.tick();
		await scheduler.tick();
		expect(deps.onError).toHaveBeenCalledTimes(1);
		expect(deps.hibernate).not.toHaveBeenCalled();
	});

	it("interaction holds the countdown permanently and accepts only selected tasks", async () => {
		deps.tasks = async () => [{ project, task }, { project, task: { ...task, id: "other-task" } }];
		now += 10 * MINUTE;
		await scheduler.tick();
		const id = scheduler.getSuggestion()!.id;
		await scheduler.present(id);
		await scheduler.respond({ id, action: "hold", taskIds: [task.id] });
		now += 60 * MINUTE;
		await scheduler.present(id);
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toMatchObject({ held: true, autoConfirmAt: null });
		expect(deps.hibernate).not.toHaveBeenCalled();
		await scheduler.respond({ id, action: "hibernate", taskIds: [task.id] });
		expect(deps.hibernate).toHaveBeenCalledTimes(1);
		expect(vi.mocked(deps.hibernate).mock.calls[0][1].id).toBe(task.id);
		expect(vi.mocked(deps.hibernate).mock.calls[0][3]).toBe(false);
		forgetTaskActivity("other-task");
	});

	it("revokes actor authorization when policy changes during a fresh probe", async () => {
		let release!: () => void;
		let entered!: () => void;
		const started = new Promise<void>(resolve => { entered = resolve; });
		let authorization = true;
		deps.hibernate = vi.fn(async (_project, _task, _inactivity, _timed, authorized) => {
			entered();
			await new Promise<void>(resolve => { release = resolve; });
			authorization = authorized();
		});
		now += 10 * MINUTE;
		await scheduler.tick();
		await scheduler.present(scheduler.getSuggestion()!.id);
		now += 30 * MINUTE;
		const tick = scheduler.tick();
		await started;
		recordAutoHibernatePolicyChange();
		release();
		await tick;
		expect(authorization).toBe(false);
	});

	describe("agent liveness", () => {
		it("does not hibernate on confirmation after the agent has exited", async () => {
			now += 10 * MINUTE;
			await scheduler.tick();
			const id = scheduler.getSuggestion()!.id;
			vi.mocked(deps.hasSoleLiveAgent).mockResolvedValue(false);
			await scheduler.respond({ id, action: "hibernate", taskIds: [task.id] });
			expect(deps.hibernate).not.toHaveBeenCalled();
			expect(scheduler.getSuggestion()).toBeNull();
		});
	});
});
