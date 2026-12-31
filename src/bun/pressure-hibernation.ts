import { canAutoHibernate, canPressureHibernate, isExcludedFromPressure, taskInactivityStateAt, type HibernateSuggestionTask, type MemoryConsumer, type MemoryPressureRelief, type PressureContext, type PressureTaskState } from "../shared/auto-hibernate";
import { getTaskTitle, type MemoryPressure, type Project, type Task } from "../shared/types";
import { PressureGate } from "./memory-pressure-gate";
import type { ProcessCounters } from "./process-facts";
import { groupConsumers, type RawConsumer } from "./system-memory";
import { lastTaskActivity, recordTaskActivity } from "./task-activity";
import { TaskWorkTracker, type TaskProcess } from "./task-work";

/** One tick of the resource monitor. */
export interface MemorySample {
	at: number;
	pressure: MemoryPressure;
	/** By task short id. */
	tasks: ReadonlyMap<string, TaskProcess[]>;
	outside: RawConsumer[];
	counters: (pid: number) => ProcessCounters | null;
}

export interface PressureDependencies {
	enabled(): Promise<boolean>;
	outputAt(task: Task): Promise<number | null>;
	hasSoleLiveAgent(task: Task): Promise<boolean>;
	/** Every process's footprint, or an empty map where the platform has none. */
	footprints(): Promise<ReadonlyMap<number, number>>;
	/** Ends the task if `confirm` still agrees inside the lifecycle actor; answers whether it did. */
	hibernate(project: Project, task: Task, confirm: (current: Task) => Promise<boolean>): Promise<boolean>;
	report(relief: MemoryPressureRelief): void;
	onError(error: unknown): void;
	now(): number;
}

type BoardTask = { project: Project; task: Task };
type Settling = { since: number; count: number; before: Map<number, number> };

/** A task that just finished a turn is likely about to be answered. */
const IDLE_AFTER_MS = 10 * 60_000;
/** Compressed pages and exiting children take a while to come back; a verdict sooner would be a guess. */
const SETTLE_MS = 30_000;
const SETTLE_LIMIT_MS = 60_000;

const shortIdOf = (taskId: string) => taskId.slice(0, 8);
const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);

/** What memory pressure adds to the hibernation suggestion: when to ask, what to list, and what it achieved. */
export class PressureHibernation {
	readonly gate = new PressureGate();
	private readonly work = new TaskWorkTracker();
	private sample: MemorySample | null = null;
	private settling: Settling | null = null;
	/** While a suggestion is open its tasks are still watched, even once the pressure is over. */
	private offered = false;

	constructor(private readonly deps: PressureDependencies) {}

	enabled(): Promise<boolean> { return this.deps.enabled(); }
	setOffered(offered: boolean): void { this.offered = offered; }

	observe(sample: MemorySample): void {
		this.sample = sample;
		this.gate.observe(sample.pressure, sample.at);
		if (sample.pressure !== "normal" || this.offered) this.work.record(sample.at, sample.tasks, sample.counters);
		else if (this.gate.cleared()) this.work.clear();
		if (this.settling) void this.settle(this.settling, sample).catch((error) => this.deps.onError(error));
	}

	async offer(board: BoardTask[]): Promise<{ tasks: HibernateSuggestionTask[]; pressure: PressureContext } | null> {
		const sample = this.sample;
		if (!sample) return null;
		const bytesOf = (task: Task) => sum(this.memoryOf(task.id).values());
		const tasks: HibernateSuggestionTask[] = [];
		for (const { project, task } of board) {
			const bytes = canPressureHibernate(task) ? bytesOf(task) : 0;
			if (!bytes) continue;
			tasks.push({
				taskId: task.id, projectId: project.id, seq: task.seq, title: getTaskTitle(task), projectName: project.name,
				timeoutMinutes: 0, ...await this.judge(task).then(({ lastActivityAt, ...state }) => ({ lastActivityAt, memory: { bytes, ...state } })),
			});
		}
		if (!tasks.length) return null;
		const idleFirst = (task: HibernateSuggestionTask) => (task.memory?.state === "idle" ? 0 : 1);
		tasks.sort((a, b) => idleFirst(a) - idleFirst(b) || (b.memory?.bytes ?? 0) - (a.memory?.bytes ?? 0));
		const excluded = board.filter(({ task }) => isExcludedFromPressure(task)).map(({ task }) => bytesOf(task)).filter(Boolean);
		return {
			tasks,
			pressure: {
				level: this.gate.level(),
				mainConsumer: await this.mainConsumer(sample),
				excluded: excluded.length ? { count: excluded.length, bytes: sum(excluded) } : null,
			},
		};
	}

	/** Whether what the user was shown about this task still holds. An idle task must still be idle. */
	async stillStands(task: Task, offered: HibernateSuggestionTask): Promise<boolean> {
		if (!canPressureHibernate(task)) return false;
		if (offered.memory?.state !== "idle") return true;
		const now = await this.judge(task);
		return now.state === "idle" && now.lastActivityAt <= offered.lastActivityAt;
	}

	/** Hibernates the chosen tasks; returns the ones that failed, still to be answered. */
	async hibernate(chosen: HibernateSuggestionTask[], board: BoardTask[], authorized: () => boolean): Promise<{ failed: HibernateSuggestionTask[]; error?: unknown }> {
		const before = new Map<number, number>();
		const failed: HibernateSuggestionTask[] = [];
		let error: unknown;
		let count = 0;
		let skipped = 0;
		for (const offered of chosen) {
			if (!authorized()) break;
			const found = board.find(({ project, task }) => task.id === offered.taskId && project.id === offered.projectId);
			if (!found) { skipped++; continue; }
			const memory = this.memoryOf(offered.taskId);
			try {
				const confirm = async (current: Task) => authorized() && await this.deps.enabled() && await this.stillStands(current, offered) && authorized();
				if (!await this.deps.hibernate(found.project, found.task, confirm)) { skipped++; continue; }
				count++;
				for (const [pid, bytes] of memory) before.set(pid, bytes);
			} catch (failure) {
				error ??= failure;
				failed.push(offered);
				this.deps.onError(failure);
			}
		}
		if (count || skipped) this.deps.report({ phase: "hibernated", count, skipped });
		if (count) this.settling = { since: this.deps.now(), count, before };
		return { failed, error };
	}

	private async judge(task: Task): Promise<{ state: PressureTaskState; program?: string; lastActivityAt: number }> {
		const activityAt = () => Math.max(lastTaskActivity(task.id), taskInactivityStateAt(task));
		if (!canAutoHibernate(task)) return { state: "working", lastActivityAt: activityAt() };
		const work = this.work.of(shortIdOf(task.id));
		if (work.state === "busy") return { state: "background", program: work.program, lastActivityAt: activityAt() };
		try {
			const outputAt = await this.deps.outputAt(task);
			if (outputAt !== null && Number.isFinite(outputAt) && outputAt > 0) {
				recordTaskActivity(task.id, outputAt);
				const lastActivityAt = activityAt();
				if (this.deps.now() - lastActivityAt < IDLE_AFTER_MS) return { state: "recent", lastActivityAt };
				if (work.state === "quiet" && await this.deps.hasSoleLiveAgent(task)) return { state: "idle", lastActivityAt };
			}
		} catch (error) {
			this.deps.onError(error);
		}
		return { state: "unverified", lastActivityAt: activityAt() };
	}

	/** Each process of a task with the memory it holds, compressed pages included where the OS says. */
	private memoryOf(taskId: string): Map<number, number> {
		const sample = this.sample;
		return new Map((sample?.tasks.get(shortIdOf(taskId)) ?? []).map(({ pid, rss }) => [pid, sample?.counters(pid)?.memoryBytes ?? rss]));
	}

	private async mainConsumer(sample: MemorySample): Promise<MemoryConsumer | null> {
		const footprints = await this.deps.footprints();
		const [heaviest] = groupConsumers(sample.outside.map((process) => ({ ...process, rss: footprints.get(process.pid) ?? process.rss })), 1);
		const allTasks = sum([...sample.tasks.keys()].map((shortId) => sum(this.memoryOf(shortId).values())));
		return heaviest && heaviest.rss > allTasks ? { name: heaviest.name, bytes: heaviest.rss } : null;
	}

	private async settle(settling: Settling, sample: MemorySample): Promise<void> {
		const waited = sample.at - settling.since;
		if (waited < SETTLE_MS || (sample.pressure !== "normal" && waited < SETTLE_LIMIT_MS)) return;
		this.settling = null;
		const alive = new Set([...[...sample.tasks.values()].flat(), ...sample.outside].map(({ pid }) => pid));
		const freedBytes = sum([...settling.before].filter(([pid]) => !alive.has(pid)).map(([, bytes]) => bytes));
		const mainConsumer = sample.pressure === "normal" ? null : await this.mainConsumer(sample);
		this.deps.report({ phase: "settled", count: settling.count, freedBytes, level: sample.pressure, mainConsumer });
	}
}
