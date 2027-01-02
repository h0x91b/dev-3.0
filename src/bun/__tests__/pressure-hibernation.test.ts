import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutoHibernateScheduler } from "../auto-hibernate-scheduler";
import { parseTopFootprints } from "../memory-footprint";
import { PressureHibernation, type PressureDependencies } from "../pressure-hibernation";
import type { ProcessCounters } from "../process-facts";
import { forgetTaskActivity } from "../task-activity";
import type { TaskProcess } from "../task-work";
import type { MemoryPressure, Project, Task } from "../../shared/types";

const MINUTE = 60_000;
const GB = 1024 ** 3;
const project = { id: "project", name: "Project" } as Project;

const shortId = (id: string) => id.slice(0, 8);

let now: number;
let minutes: number;
let enabled: boolean;
let board: Task[];
let output: Map<string, number>;
let processes: Map<string, TaskProcess[]>;
let counters: Map<number, ProcessCounters>;
let outside: Array<{ pid: number; rss: number; cmdline: string }>;
let footprints: Map<number, number>;
let hibernated: string[];
let running: Set<number>;
let report: ReturnType<typeof vi.fn<PressureDependencies["report"]>>;
let pressure: PressureHibernation;
let scheduler: AutoHibernateScheduler;

/** `task` is waiting and quiet for an hour unless told otherwise; its agent is one process of `gb`. */
function addTask(id: string, gb: number, patch: Partial<Task> = {}): number {
	const pid = 100 * (board.length + 1);
	const quietSince = now - 60 * MINUTE;
	forgetTaskActivity(id);
	board.push({ id, title: id, status: "review-by-user", worktreePath: "/worktree", createdAt: new Date(quietSince).toISOString(), ...patch } as Task);
	output.set(id, quietSince);
	processes.set(shortId(id), [{ pid, ppid: 1, cmdline: "claude", rss: 1 }]);
	counters.set(pid, { cpuMs: 0, writtenBytes: 0, startedMs: 0, memoryBytes: gb * GB });
	running.add(pid);
	return pid;
}

function addChild(id: string, pid: number, ppid: number, cmdline: string, startedMs: number): void {
	processes.get(shortId(id))!.push({ pid, ppid, cmdline, rss: 1 });
	counters.set(pid, { cpuMs: 0, writtenBytes: 0, startedMs, memoryBytes: 1 });
}

/** Runs the 10-second monitor for `ms`; `work` advances whatever the processes use meanwhile. */
function run(level: MemoryPressure, ms: number, work = () => {}): void {
	for (let passed = 0; passed < ms; passed += 10_000) {
		now += 10_000;
		work();
		pressure.observe({ at: now, pressure: level, tasks: new Map(processes), outside, isRunning: (pid) => running.has(pid), counters: (pid) => counters.get(pid) ?? null });
	}
}

const listed = () => scheduler.getSuggestion()?.tasks.map(({ taskId, memory }) => [taskId, memory?.state]);

beforeEach(() => {
	now = Date.UTC(2026, 11, 31);
	minutes = 1440;
	enabled = true;
	board = [];
	output = new Map();
	processes = new Map();
	counters = new Map();
	outside = [];
	footprints = new Map();
	hibernated = [];
	running = new Set();
	report = vi.fn();
	const probes = { outputAt: async (task: Task) => output.get(task.id) ?? null, hasSoleLiveAgent: async () => true, onError: vi.fn(), now: () => now };
	pressure = new PressureHibernation({
		...probes, report,
		enabled: async () => enabled,
		footprints: async () => footprints,
		hibernate: async (_project, task, confirm) => {
			if (!await confirm(task)) return false;
			hibernated.push(task.id);
			// Of each task only the agent ends; a child that got away keeps its memory.
			running.delete(processes.get(shortId(task.id))![0].pid);
			processes.delete(shortId(task.id));
			board = board.map((item) => (item.id === task.id ? { ...item, hibernated: true } : item));
			return true;
		},
	});
	scheduler = new AutoHibernateScheduler({
		...probes, pressure,
		minutes: async () => minutes, confirmMinutes: async () => 30,
		tasks: async () => board.map((task) => ({ project, task })),
		hibernate: vi.fn(async () => {}), changed: vi.fn(),
		loadSnoozes: async () => new Map(), saveSnoozes: async () => {},
	});
});

describe("memory pressure suggestion", () => {
	it("opens for pressure that holds, not for a spike or while it is switched off", async () => {
		addTask("idle", 1);
		run("critical", 20_000);
		run("normal", 10_000);
		run("warn", 50_000);
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toBeNull();
		run("warn", 20_000);
		enabled = false;
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toBeNull();
		enabled = true;
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toMatchObject({ pressure: { level: "warn" }, autoConfirmAt: null });
	});

	it("lists idle tasks first, then the rest, each by memory, and leaves kept-up tasks out", async () => {
		addTask("small-idle", 1);
		addTask("small-working", 2, { status: "in-progress" });
		addTask("big-idle", 3);
		addTask("big-working", 9, { status: "in-progress" });
		addTask("kept", 4, { keepAlive: { enabled: true } } as Partial<Task>);
		addTask("custom", 4, { customColumnId: "column" });
		outside = [{ pid: 9, rss: 1, cmdline: "/usr/libexec/fseventsd" }];
		footprints.set(9, 40 * GB);
		run("critical", 60_000);
		await scheduler.tick();
		expect(listed()).toEqual([["big-idle", "idle"], ["small-idle", "idle"], ["big-working", "working"], ["small-working", "working"]]);
		expect(scheduler.getSuggestion()?.tasks[0].memory?.bytes).toBe(3 * GB);
		expect(scheduler.getSuggestion()?.pressure).toEqual({ level: "critical", mainConsumer: { name: "fseventsd", bytes: 40 * GB }, excluded: { count: 2, bytes: 8 * GB } });
	});

	it("does not call a waiting task idle while something it started still runs", async () => {
		const [cpu, disk, silent, servers] = ["cpu", "disk", "silent", "servers"].map((id) => addTask(id, 1));
		addChild("cpu", 11, cpu, "/usr/bin/python3 train.py", 5 * MINUTE);
		addChild("disk", 12, disk, "tar -cf out.tar data", 5 * MINUTE);
		addChild("silent", 13, silent, "/bin/zsh -c 'curl -O https://example.com/big'", 5 * MINUTE);
		addChild("silent", 14, 13, "curl -O https://example.com/big", 5 * MINUTE);
		addChild("servers", 15, servers, "npm exec some-mcp", 1_000);
		addChild("servers", 16, 15, "sh -c some-mcp", 3_000);
		run("critical", 60_000, () => {
			counters.get(11)!.cpuMs += 5_000;
			counters.get(12)!.writtenBytes += 50 * 1024 ** 2;
			counters.get(servers)!.cpuMs += 50;
			// `record` keeps what it is handed, so each reading must be its own object.
			for (const [pid, value] of counters) counters.set(pid, { ...value });
		});
		await scheduler.tick();
		const states = Object.fromEntries(scheduler.getSuggestion()!.tasks.map(({ taskId, memory }) => [taskId, [memory?.state, memory?.program]]));
		expect(states).toEqual({
			cpu: ["background", "python3"], disk: ["background", "tar"], silent: ["background", "curl"], servers: ["idle", undefined],
		});
	});

	it("stays silent after an answer, and speaks up early only when it gets worse", async () => {
		addTask("idle", 1);
		const answer = async (action: "snooze" | "dismiss") => {
			await scheduler.tick();
			await scheduler.respond({ id: scheduler.getSuggestion()!.id, action, taskIds: [] });
		};
		run("warn", 70_000);
		await answer("snooze");
		run("warn", 29 * MINUTE);
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toBeNull();
		run("warn", MINUTE);
		await answer("dismiss");
		run("warn", 120 * MINUTE);
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toBeNull();
		run("critical", 40_000);
		await scheduler.tick();
		expect(scheduler.getSuggestion()?.pressure?.level).toBe("critical");
	});

	it("never competes with the inactivity timer, and lets it act for an absent user", async () => {
		minutes = 30;
		addTask("idle", 1);
		await scheduler.tick();
		const timed = scheduler.getSuggestion()!;
		expect(timed.pressure).toBeUndefined();
		await scheduler.present(timed.id);
		run("critical", 60_000);
		await scheduler.tick();
		expect(scheduler.getSuggestion()?.id).toBe(timed.id);

		await scheduler.respond({ id: timed.id, action: "snooze", taskIds: [] });
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toBeNull();

		run("critical", 31 * MINUTE);
		await scheduler.tick();
		expect(scheduler.getSuggestion()?.pressure).toBeDefined();
		run("critical", 10 * MINUTE);
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toMatchObject({ autoConfirmAt: null, tasks: [{ taskId: "idle" }] });
		expect(scheduler.getSuggestion()?.pressure).toBeUndefined();
	});

	it("hibernates only what is chosen, spares a task that woke up, and measures what was freed", async () => {
		addTask("idle", 2);
		addChild("idle", 77, 100, "node detached.js", 0);
		counters.get(77)!.memoryBytes = GB;
		running.add(77);
		addTask("woke", 3);
		addTask("working", 4, { status: "in-progress" });
		addTask("left", 5, { status: "in-progress" });
		run("critical", 60_000);
		await scheduler.tick();
		const { id } = scheduler.getSuggestion()!;
		output.set("woke", now);
		await scheduler.respond({ id, action: "hibernate", taskIds: ["idle", "woke", "working"] });
		expect(hibernated).toEqual(["idle", "working"]);
		expect(report).toHaveBeenLastCalledWith({ phase: "hibernated", count: 2, skipped: 1 });
		run("normal", 20_000);
		expect(report).toHaveBeenCalledTimes(1);
		run("normal", 20_000);
		await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith({ phase: "settled", count: 2, freedBytes: 6 * GB, level: "normal", mainConsumer: null }));
	});

	it("goes away by itself once the pressure is over, unless the user has it in hand", async () => {
		addTask("idle", 1);
		run("critical", 60_000);
		await scheduler.tick();
		await scheduler.respond({ id: scheduler.getSuggestion()!.id, action: "hold", taskIds: [] });
		run("normal", 80_000);
		await scheduler.tick();
		expect(scheduler.getSuggestion()?.pressure?.level).toBe("normal");
		await scheduler.respond({ id: scheduler.getSuggestion()!.id, action: "snooze", taskIds: [] });
		run("critical", 31 * MINUTE);
		await scheduler.tick();
		expect(scheduler.getSuggestion()).not.toBeNull();
		run("normal", 80_000);
		await scheduler.tick();
		expect(scheduler.getSuggestion()).toBeNull();
	});
});

it("reads footprints from top, skipping its header", () => {
	const text = "Processes: 936 total\nPhysMem: 35G used (3G wired), 120M unused.\n\nPID    MEM  \n412    39G  \n814*   740M+\n64302  0B   \n";
	expect([...parseTopFootprints(text)]).toEqual([[412, 39 * GB], [814, 740 * 1024 ** 2], [64302, 0]]);
});
