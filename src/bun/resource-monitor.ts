import { ACTIVE_STATUSES, getTaskTitle } from "../shared/types";
import { cpus, loadavg } from "node:os";
import { resolveResourceLevels } from "../shared/types";
import type { MemoryTaskConsumer, ResourceUsage, SystemLoadSnapshot, SystemMemorySnapshot, TaskStatus } from "../shared/types";
import { collectProcessInfo, getAllSessionPanePids, listNativeTaskIds, nativeTaskPaneRoots, readNativePanes } from "./port-scanner";
import { EngineShare } from "./engine-usage";
import { bindProcessFacts, type ProcessFacts } from "./process-facts";
import { type OwnedUsage, type ProcessOwner, ProcessOwners, usageByOwner } from "./process-owners";
import type { MemorySample } from "./pressure-hibernation";
import type { TaskProcess } from "./task-work";
import { engineProcesses, startedProcesses } from "./started-processes";
import { DEFAULT_TMUX_SOCKET, devServerSessionForTaskSession, parseDev3SessionName, TASK_SESSION_PREFIX } from "./tmux";
import { createLogger } from "./logger";
import { traceJob } from "./stall-breadcrumbs";
import { shutdownCaffeinate, startSleepInhibitWatch } from "./caffeinate";
import { probeMemoryFacts } from "./system-memory-probe";
import { classifyPressure, groupConsumers, isSwapping, median } from "./system-memory";
import { classifyCpu, classifyDisk, cpuBusyRatio, groupCpuConsumers, loadSnapshotWorthPushing, readDiskFacts, sumCpuTimes, type CpuTimes } from "./system-load";
import { loadSettings } from "./settings";
import { DEV3_HOME } from "./paths";

const log = createLogger("resource-monitor");
const POLL_INTERVAL_MS = 10_000;
/**
 * Tick while a surface is watching the numbers live (the tmux sessions popover).
 * One `ps -eo` over the whole process table costs ~120 ms of CPU on a busy
 * machine, so 2 s is the point where the readout feels live at ~6% of a core;
 * per-session sharding cannot beat it — a single `ps` already covers every
 * session, so there is nothing to shard.
 */
const BOOSTED_POLL_INTERVAL_MS = 2_000;
/**
 * A boost dies on its own unless renewed. The watcher may be a browser tab in
 * remote mode, which can vanish without ever telling us to stop.
 */
const BOOST_TTL_MS = 15_000;

/** How many grouped non-dev3 consumers the breakdown shows. */
const TOP_CONSUMERS = 5;
/** How many heaviest tasks the dev3 section shows. */
const TOP_TASKS = 5;
/** How many programs the "no known task" line names. */
const TOP_UNKNOWN = 3;
/** Headroom must move by at least this much to justify a re-render. */
const HEADROOM_PUSH_THRESHOLD = 256 * 1024 * 1024;

type PushMessageFn = (name: string, payload: unknown) => void;

/**
 * A tick still running after this long is stuck on an await that may never
 * settle. The watchdog abandons it and starts a fresh one, so one hung probe
 * cannot end monitoring for the rest of the app's life.
 */
const STALL_AFTER_MS = 60_000;
const WATCHDOG_INTERVAL_MS = 15_000;
/** Abandoned ticks allowed at once; past that, wait for one to settle rather than pile up more. */
const MAX_ABANDONED_POLLS = 2;

type PollRun = { startedAt: number; stage: string };

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let watchdogTimer: ReturnType<typeof setInterval> | null = null;
/** The tick in flight that owns rescheduling; an abandoned tick no longer does. */
let currentPoll: PollRun | null = null;
/** Stuck ticks the watchdog gave up on, still pending → the stage each was stuck in. */
const abandonedPolls = new Map<PollRun, string>();
let pushMessageFn: PushMessageFn | null = null;
/** Epoch ms until which the fast tick applies; 0 = not boosted. */
let boostUntil = 0;

const usageData = new Map<string, ResourceUsage>();
let memorySnapshot: SystemMemorySnapshot | null = null;
/** Previous cumulative swap-out counter — a delta is the only meaningful reading. */
let previousSwapOutCount: number | null = null;
let loadSnapshot: SystemLoadSnapshot | null = null;
/** Cumulative core times at the previous tick — busy % is a delta, like swap. */
let previousCpuTimes: CpuTimes | null = null;
const processOwners = new ProcessOwners();
const engineShare = new EngineShare();
let processFacts: Promise<ProcessFacts> | null = null;
/** The JS heap of each dev3 Agent worker, in MB. */
let engineHeapsMb: () => readonly number[] = () => [];
let memorySampleListener: ((sample: MemorySample) => void) | null = null;

/** Hands every memory reading to the hibernation suggestion, with the processes it was taken from. */
export function setMemorySampleListener(listener: ((sample: MemorySample) => void) | null): void {
	memorySampleListener = listener;
}

/** Aggregate resource usage for a set of PIDs from pre-collected data. */
export function aggregateResources(pids: Iterable<number>, resources: ReadonlyMap<number, ResourceUsage>): ResourceUsage {
	const sum = { rss: 0, cpu: 0 };
	for (const pid of pids) {
		const info = resources.get(pid);
		if (!info) continue;
		sum.rss += info.rss;
		sum.cpu += info.cpu;
	}
	return sum;
}

type TaskIndex = ReadonlyMap<string, Omit<MemoryTaskConsumer, "rss">>;

/** Every task on this machine's boards by short id; null when they cannot be read. Loads are inode+mtime cached in data.ts. */
async function indexTasks(): Promise<TaskIndex | null> {
	const index = new Map<string, Omit<MemoryTaskConsumer, "rss">>();
	try {
		const { loadProjects, loadVirtualProjects, loadTasksUnfiltered } = await import("./data");
		for (const project of [...(await loadProjects()), ...(await loadVirtualProjects())]) {
			for (const task of await loadTasksUnfiltered(project)) {
				const shortId = task.id.slice(0, 8);
				// getTaskTitle, not task.title: a user-renamed task must show the name
				// the user gave it, and auto-generated titles are raw description text.
				index.set(shortId, { shortId, taskId: task.id, title: getTaskTitle(task), projectId: project.id });
			}
		}
		return index;
	} catch (err) {
		log.warn("Could not read the tasks behind the resource breakdown", { error: String(err) });
		return null;
	}
}

/** Names short task ids for a list of clickable rows, heaviest first. One without a board entry keeps its row. */
export async function resolveTaskConsumers(entries: Array<{ shortId: string; rss: number }>): Promise<MemoryTaskConsumer[]> {
	const index = await indexTasks();
	return entries.map(({ shortId, rss }) => ({ ...taskNamed(shortId, index), rss })).sort((a, b) => b.rss - a.rss);
}

const taskNamed = (shortId: string, index: TaskIndex | null) => index?.get(shortId) ?? { shortId, taskId: null, title: "", projectId: "" };

/** The heaviest tasks by `key`. */
function heaviestTasks(tasks: ReadonlyMap<string, ResourceUsage>, key: "cpu" | "rss", index: TaskIndex | null) {
	return [...tasks]
		.filter(([, usage]) => usage[key] > 0)
		.sort(([, a], [, b]) => b[key] - a[key])
		.slice(0, TOP_TASKS)
		.map(([shortId, usage]) => ({ ...taskNamed(shortId, index), value: usage[key] }));
}

const total = (tasks: ReadonlyMap<string, ResourceUsage>, key: "cpu" | "rss") => [...tasks.values()].reduce((sum, usage) => sum + usage[key], 0);

/**
 * Task short ids that must never be offered for a process kill: a live terminal
 * session (either backend), or a task still in an active column. An agent working
 * right now legitimately owns a daemonized headless browser, and that daemon is
 * reparented to init exactly like a leaked one — the status is the only thing
 * that tells them apart. Computed fresh, never from the poller's cache: the
 * startup scan runs before the first tick.
 */
export async function getBusyTaskShortIds(): Promise<Set<string>> {
	const busy = new Set<string>();
	try {
		const paneMap = await getAllSessionPanePids(DEFAULT_TMUX_SOCKET);
		for (const name of filterTaskSessions(paneMap)) busy.add(name.slice(TASK_SESSION_PREFIX.length));
	} catch (err) {
		log.warn("Could not list tmux sessions for the orphan scan", { error: String(err) });
	}
	try {
		const { loadProjects, loadVirtualProjects, loadTasksUnfiltered } = await import("./data");
		const active = new Set<TaskStatus>(ACTIVE_STATUSES);
		for (const project of [...(await loadProjects()), ...(await loadVirtualProjects())]) {
			for (const task of await loadTasksUnfiltered(project)) {
				if (active.has(task.status)) busy.add(task.id.slice(0, 8));
			}
		}
	} catch (err) {
		// Cannot prove a task is finished → offer nothing. Failing closed here is
		// the difference between a useful button and one that kills live work.
		log.warn("Could not read tasks for the orphan scan — reporting no leftovers", { error: String(err) });
		throw err;
	}
	return busy;
}

/** True when the two snapshots differ enough that the header should re-render. */
function snapshotWorthPushing(prev: SystemMemorySnapshot | null, next: SystemMemorySnapshot): boolean {
	if (!prev) return true;
	if (prev.pressure !== next.pressure) return true;
	if (prev.swapping !== next.swapping) return true;
	if (prev.activeTaskCount !== next.activeTaskCount) return true;
	if (Math.abs(next.headroom - prev.headroom) >= HEADROOM_PUSH_THRESHOLD) return true;
	const names = (s: SystemMemorySnapshot) => s.topConsumers.map((c) => c.name).join("\0");
	if (names(prev) !== names(next)) return true;
	const taskIds = (s: SystemMemorySnapshot) => s.topTasks.map((t) => t.taskId).join("\0");
	if (taskIds(prev) !== taskIds(next)) return true;
	return (["appRss", "engineRss", "tasksRssApprox", "unknownRss"] as const).some((key) => Math.abs((next[key] ?? 0) - (prev[key] ?? 0)) >= HEADROOM_PUSH_THRESHOLD);
}

/** One process table, with every process charged to its owner. */
interface Sample {
	resources: ReadonlyMap<number, ResourceUsage>;
	cmdlines: ReadonlyMap<number, string>;
	usage: OwnedUsage;
	owners: ReadonlyMap<number, ProcessOwner>;
	tree: ReadonlyMap<number, number[]>;
	tasks: TaskIndex | null;
}

function taskProcesses({ owners, tree, resources, cmdlines }: Sample): Map<string, TaskProcess[]> {
	const parents = new Map([...tree].flatMap(([ppid, children]) => children.map((pid) => [pid, ppid] as const)));
	const tasks = new Map<string, TaskProcess[]>();
	for (const [pid, owner] of owners) {
		if (owner.kind !== "task") continue;
		const own = tasks.get(owner.shortId) ?? [];
		own.push({ pid, ppid: parents.get(pid) ?? 0, cmdline: cmdlines.get(pid) ?? "", rss: resources.get(pid)?.rss ?? 0 });
		tasks.set(owner.shortId, own);
	}
	return tasks;
}

/** `pids` with their figures and command lines, ready to group by program. */
const processesOf = ({ resources, cmdlines }: Sample, pids: number[]) =>
	pids.flatMap((pid) => {
		const cmdline = cmdlines.get(pid);
		return cmdline ? [{ pid, cmdline, ...(resources.get(pid) ?? { cpu: 0, rss: 0 }) }] : [];
	});

/**
 * Build and (if it moved) push the system-memory snapshot.
 *
 * Runs inside the per-task tick on purpose: the dev3 subtotal and the system
 * total come from the SAME `ps` sample, so the popover can never show two
 * figures taken at different moments.
 */
async function collectSystemMemory(sample: Sample, processFacts: ProcessFacts): Promise<void> {
	const facts = await probeMemoryFacts();
	if (!facts) return;

	const swapping = isSwapping(previousSwapOutCount, facts.swapOutCount);
	previousSwapOutCount = facts.swapOutCount;
	const { pressure, estimated } = classifyPressure(facts, { swapping });
	memorySampleListener?.({
		at: Date.now(), pressure, tasks: taskProcesses(sample), outside: processesOf(sample, sample.usage.outsidePids),
		isRunning: (pid) => sample.resources.has(pid), counters: processFacts.counters,
	});

	const { usage, resources } = sample;
	const heapsMb = engineHeapsMb();
	const own = engineProcesses();
	const engineRss = own.size ? aggregateResources([...own], resources).rss : heapsMb.length ? Math.min(usage.app.rss, heapsMb.reduce((sum, mb) => sum + mb, 0) * 1024 * 1024) : null;

	const next: SystemMemorySnapshot = {
		headroom: facts.headroom,
		used: facts.used,
		total: facts.total,
		cached: facts.cached,
		pressure,
		pressureEstimated: estimated,
		swapUsed: facts.swapUsed,
		swapTotal: facts.swapTotal,
		swapping,
		topConsumers: groupConsumers(processesOf(sample, usage.outsidePids), TOP_CONSUMERS),
		appRss: usage.app.rss - (engineRss ?? 0),
		engineRss,
		activeTaskCount: usage.tasks.size,
		tasksRssApprox: total(usage.tasks, "rss"),
		topTasks: heaviestTasks(usage.tasks, "rss", sample.tasks).map(({ value, ...task }) => ({ ...task, rss: value })),
		medianTaskRss: median([...usage.tasks.values()].map(({ rss }) => rss)),
		unknownRss: aggregateResources(usage.unknownPids, resources).rss,
		unknownNames: groupConsumers(processesOf(sample, usage.unknownPids), TOP_UNKNOWN).map(({ name }) => name),
	};

	const worth = snapshotWorthPushing(memorySnapshot, next);
	memorySnapshot = next;
	if (worth) pushMessageFn?.("systemMemoryUpdated", next);
}

/**
 * CPU and disk for the header kebab rows, from the same `ps` sample as memory.
 * Busy % comes from cumulative core times rather than summing `ps` %cpu, which
 * on macOS is a decaying average and overshoots after a burst.
 */
async function collectSystemLoad(sample: Sample, facts: ProcessFacts): Promise<void> {
	const share = engineShare.read(facts);
	const times = sumCpuTimes(cpus());
	const busy = cpuBusyRatio(previousCpuTimes, times);
	previousCpuTimes = times;
	if (busy === null) return;

	const { usage, resources } = sample;
	const engineRuns = engineHeapsMb().length > 0;
	const own = engineProcesses();
	const inApp = share === null ? null : share * (resources.get(process.pid)?.cpu ?? 0);
	const engineCpu = own.size ? aggregateResources([...own], resources).cpu + (inApp ?? 0) : engineRuns ? inApp : null;
	const busyTasks = [...usage.tasks.values()].filter(({ cpu }) => cpu > 0).length;
	const [one, five, fifteen] = loadavg();
	const cores = cpus().length;
	// Read every tick so a changed level shows within one poll, no restart.
	const levels = resolveResourceLevels(await loadSettings());
	const disk = readDiskFacts(DEV3_HOME);

	const next: SystemLoadSnapshot = {
		cpuBusy: busy,
		cpuPressure: classifyCpu(busy, levels),
		cores,
		loadAvg: [one, five, fifteen],
		topCpuConsumers: groupCpuConsumers(processesOf(sample, usage.outsidePids), TOP_CONSUMERS),
		appCpu: usage.app.cpu - (engineCpu ?? 0),
		engineCpu,
		appIncludesEngine: engineRuns && engineCpu === null,
		busyTaskCount: busyTasks,
		tasksCpu: total(usage.tasks, "cpu"),
		topCpuTasks: heaviestTasks(usage.tasks, "cpu", sample.tasks).map(({ value, ...task }) => ({ ...task, cpu: value })),
		unknownCpu: aggregateResources(usage.unknownPids, resources).cpu,
		unknownNames: groupCpuConsumers(processesOf(sample, usage.unknownPids), TOP_UNKNOWN).map(({ name }) => name),
		disk: disk && { ...disk, pressure: classifyDisk(disk.free, levels) },
	};

	const worth = loadSnapshotWorthPushing(loadSnapshot, next);
	loadSnapshot = next;
	if (worth) pushMessageFn?.("systemLoadUpdated", next);
}

/**
 * Task session names from a pane map (excluding cleanup, dev-server,
 * project-terminal sessions).
 */
function filterTaskSessions(paneMap: Map<string, number[]>): string[] {
	return [...paneMap.keys()].filter((name) => parseDev3SessionName(name)?.kind === "task");
}

/** The shells of every task's terminals, dev servers included, and the servers that hold them. */
async function taskTerminals(
	paneMap: Map<string, number[]>,
	sessionNames: string[],
	tree: Map<number, number[]>,
	cmdlines: Map<number, string>,
): Promise<{ panes: Map<number, string>; terminalServers: Set<number> }> {
	const panes = new Map<number, string>();
	const terminalServers = new Set<number>();
	for (const name of sessionNames) {
		const shells = [...(paneMap.get(name) ?? []), ...(paneMap.get(devServerSessionForTaskSession(name)) ?? [])];
		for (const pid of shells) panes.set(pid, name.slice(TASK_SESSION_PREFIX.length));
	}
	for (const taskId of await listNativeTaskIds()) {
		for (const { hostPid, shellPid } of nativeTaskPaneRoots(tree, await readNativePanes(taskId))) {
			terminalServers.add(hostPid);
			panes.set(shellPid, taskId.slice(0, 8));
		}
	}
	const allPanes = new Set([...paneMap.values()].flat());
	for (const [parent, children] of tree) {
		if (/(^|\/)tmux(\s|$)/.test(cmdlines.get(parent) ?? "") && children.some((pid) => allPanes.has(pid))) terminalServers.add(parent);
	}
	return { panes, terminalServers };
}

async function poll() {
	pollTimer = null;
	const run: PollRun = { startedAt: Date.now(), stage: "tmux" };
	currentPoll = run;
	try {
		if (!pushMessageFn) return;

		// One tmux call for all sessions AND all their pane PIDs — this poller
		// used to spawn `tmux list-sessions` + 2 `list-panes` per session,
		// synchronously, which stalled the main loop under load.
		const paneMap = await getAllSessionPanePids(DEFAULT_TMUX_SOCKET);
		const sessionNames = filterTaskSessions(paneMap);
		// Shared process info — TTL-cached in port-scanner, so port-scanner poller
		// firing in the same cycle reuses this result without a second ps spawn.
		// Collected even with zero sessions: the memory widget must still show
		// system memory on an empty board.
		// A boosted tick must not be served the 5 s shared cache — it would render
		// the same numbers three times and call it live.
		run.stage = "process-table";
		const { tree, resources, cmdlines } = await collectProcessInfo(
			isBoosted() ? { maxAgeMs: BOOSTED_POLL_INTERVAL_MS / 2 } : undefined,
		);
		// A real sample always holds at least `ps` and this app. An empty one is a
		// failed probe (timed out, spawn error), and its zeros would read as every
		// task going idle — keep the last figures instead.
		if (resources.size === 0) return;

		run.stage = "process-owners";
		const facts = await (processFacts ??= bindProcessFacts());
		const tasks = await indexTasks();
		const terminals = await taskTerminals(paneMap, sessionNames, tree, cmdlines);
		const owners = processOwners.attribute({
			table: { tree, cmdlines, resources },
			appPid: process.pid,
			...terminals,
			started: startedProcesses(),
			engine: engineProcesses(),
			isKnownTask: (shortId) => tasks?.has(shortId) ?? true,
			facts,
		});
		const sample: Sample = { resources, cmdlines, usage: usageByOwner(owners, resources), owners, tree, tasks };

		for (const [shortId, usage] of sample.usage.tasks) {
			const prev = usageData.get(shortId);
			if (prev && Math.abs(usage.cpu - prev.cpu) <= 1 && Math.abs(usage.rss - prev.rss) <= 1024 * 1024) continue;
			usageData.set(shortId, usage);
			pushMessageFn?.("resourceUsageUpdated", { taskId: shortId, usage });
		}
		// Nothing of the task runs any more: its last figures must not stay on the card.
		for (const shortId of usageData.keys()) {
			if (sample.usage.tasks.has(shortId)) continue;
			usageData.delete(shortId);
			pushMessageFn?.("resourceUsageUpdated", { taskId: shortId, usage: { cpu: 0, rss: 0 } });
		}

		// A failing platform probe must cost the snapshot, not the whole tick —
		// per-task usage above has already been pushed.
		run.stage = "system-memory";
		try {
			await collectSystemMemory(sample, facts);
		} catch (err) {
			log.warn("System memory snapshot failed", { error: String(err) });
		}
		run.stage = "system-load";
		try {
			await collectSystemLoad(sample, facts);
		} catch (err) {
			log.warn("System load snapshot failed", { error: String(err) });
		}
	} catch (err) {
		log.error("Resource monitor poll cycle failed", { error: String(err) });
	} finally {
		if (currentPoll === run) {
			currentPoll = null;
			if (watchdogTimer) schedulePoll(currentIntervalMs());
		} else if (abandonedPolls.has(run)) {
			log.info("A stalled resource monitor poll finally settled", { stage: abandonedPolls.get(run), afterMs: Date.now() - run.startedAt });
			abandonedPolls.delete(run);
		}
	}
}

function schedulePoll(delayMs: number): void {
	if (pollTimer) clearTimeout(pollTimer);
	pollTimer = setTimeout(() => void traceJob("resource poll", poll), delayMs);
}

/** Restart the loop if a tick is stuck or nothing is scheduled. Silent while healthy. */
function checkPollLoop(): void {
	const run = currentPoll;
	if (run) {
		const stalledMs = Date.now() - run.startedAt;
		if (stalledMs < STALL_AFTER_MS || abandonedPolls.size >= MAX_ABANDONED_POLLS) return;
		abandonedPolls.set(run, run.stage);
		currentPoll = null;
		log.warn("Resource monitor poll stalled; starting a fresh one", { stage: run.stage, stalledMs, abandoned: abandonedPolls.size });
		schedulePoll(0);
		return;
	}
	if (!pollTimer) {
		log.warn("Resource monitor poll was not scheduled; restarting it");
		schedulePoll(0);
	}
}

function isBoosted(): boolean {
	return Date.now() < boostUntil;
}

function currentIntervalMs(): number {
	return isBoosted() ? BOOSTED_POLL_INTERVAL_MS : POLL_INTERVAL_MS;
}

/**
 * Ask for the fast tick, e.g. while the tmux sessions popover is open. Renew it
 * before {@link BOOST_TTL_MS} elapses or it lapses back to the slow cadence on
 * its own. Pulls the next tick forward so opening the popover does not wait out
 * the remainder of a 10 s interval.
 */
export function boostResourceMonitor(): void {
	const wasBoosted = isBoosted();
	boostUntil = Date.now() + BOOST_TTL_MS;
	// A tick in flight reschedules at the boosted interval when it ends; starting
	// another now would run two loops side by side.
	if (!pollTimer || wasBoosted) return;
	schedulePoll(0);
}

/** Drop back to the slow tick immediately (the popover closed). */
export function clearResourceMonitorBoost(): void {
	boostUntil = 0;
}

/** Whether the fast tick is currently in force. */
export function isResourceMonitorBoosted(): boolean {
	return isBoosted();
}

export function startResourceMonitor(push: PushMessageFn, engineHeaps: () => readonly number[] = () => []): void {
	pushMessageFn = push;
	engineHeapsMb = engineHeaps;
	previousCpuTimes = sumCpuTimes(cpus());
	log.info("Resource monitor started", { intervalMs: POLL_INTERVAL_MS });
	// Keep the machine awake while the app runs (per setting) or while remote
	// access is active (forced on). Owned by a timer of its own, so a stuck
	// tick here cannot stop it.
	startSleepInhibitWatch(async () => (await import("./remote-access-server")).isRemoteAccessActive);
	if (watchdogTimer) clearInterval(watchdogTimer);
	watchdogTimer = setInterval(checkPollLoop, WATCHDOG_INTERVAL_MS);
	schedulePoll(POLL_INTERVAL_MS);
}

export function stopResourceMonitor(): void {
	shutdownCaffeinate();
	if (watchdogTimer) {
		clearInterval(watchdogTimer);
		watchdogTimer = null;
	}
	if (pollTimer) {
		clearTimeout(pollTimer);
		pollTimer = null;
	}
	// A tick in flight finishes as an orphan and does not reschedule.
	currentPoll = null;
	abandonedPolls.clear();
	usageData.clear();
	processOwners.clear();
	memorySnapshot = null;
	previousSwapOutCount = null;
	loadSnapshot = null;
	previousCpuTimes = null;
	boostUntil = 0;
}

/**
 * Latest system-memory snapshot, or null before the first poll completes.
 * The header widget renders nothing until this is non-null — a placeholder pill
 * would cause exactly the header layout shift the UX manifest warns about.
 */
export function getSystemMemorySnapshot(): SystemMemorySnapshot | null {
	return memorySnapshot;
}

/** Latest CPU/disk snapshot, or null before the second poll (busy % needs a delta). */
export function getSystemLoadSnapshot(): SystemLoadSnapshot | null {
	return loadSnapshot;
}

/**
 * Get cached resource usage for a task (by short ID — first 8 chars of taskId).
 */
export function getResourceUsage(taskId: string): ResourceUsage | undefined {
	return usageData.get(taskId.slice(0, 8));
}
