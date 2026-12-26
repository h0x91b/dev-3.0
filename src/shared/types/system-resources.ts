import type { GlobalSettings } from "./global-settings";
// ---- Listening ports ----

export interface PortInfo {
	port: number;
	pid: number;
	processName: string; // "node", "bun", "python3"
}

// ---- Exposed ports (Cloudflare tunnels for dev servers) ----

export type ExposedPortKind = "quick" | "shared";

/**
 * A dev-server port (or group of ports) being shared publicly through a
 * Cloudflare quick-tunnel. `kind: "quick"` is one cloudflared per port
 * → its own random `*.trycloudflare.com` URL. `kind: "shared"` is one
 * cloudflared shared between multiple ports of the same task — those ports
 * are reached via `<url>/p/<port>/...` on the headless server which proxies
 * the request to localhost:<port>. Shared mode lets a frontend and backend
 * talk to each other via relative URLs (no CORS, no hardcoded URLs).
 *
 * State is runtime-only — never persists to tasks.json. Tunnels are torn
 * down on explicit stop, after two consecutive port-scan misses (~20 s),
 * on task removal, and on app shutdown.
 */
export interface ExposedPort {
	taskId: string;
	kind: ExposedPortKind;
	/**
	 * For `quick`, exactly one element — the dev-server port. For `shared`,
	 * the full set of ports reachable through this tunnel.
	 */
	ports: number[];
	url: string | null;
	state: "starting" | "connected" | "failed";
	startedAt: number;
}

// ---- Resource usage ----

export interface ResourceUsage {
	cpu: number;
	rss: number;
}

// ---- System memory (header headroom widget) ----

/**
 * The OS's own verdict on memory scarcity — NOT a percentage threshold we
 * invented. Kept separate from `headroom` on purpose: headroom is a quantity
 * ("can I start another task?"), pressure is a signal ("is the machine hurting?").
 */
export type MemoryPressure = "normal" | "warn" | "critical";

/** Heaviest memory consumers, grouped per application rather than per process. */
export interface MemoryConsumerGroup {
	/** Display name — macOS `.app` bundle name, else executable basename. */
	name: string;
	/** Summed resident memory across the group's processes, in bytes. */
	rss: number;
	/** How many processes the group contains (why one app holds 9 GB). */
	processCount: number;
	/** Executable path of the group's heaviest process. */
	path: string;
	/** Full command line of the heaviest process, length-capped. */
	cmdline: string;
}

export interface MemoryTaskConsumer {
	/** Short task id (first 8 chars), matching `resourceUsageUpdated`. Always set. */
	shortId: string;
	/**
	 * Full task id, or null when the task could not be resolved (its board entry
	 * is gone but its tmux session is still alive). Navigation needs the full id,
	 * so a null here means the row shows its number but is not clickable.
	 */
	taskId: string | null;
	title: string;
	projectId: string;
	rss: number;
}

/**
 * Processes still running inside one finished task's worktree — the app's own
 * leak, grouped per task so the breakdown can name who left them behind.
 */
export interface WorktreeOrphanGroup {
	/** First 8 chars of the task id, read off the worktree path. */
	shortId: string;
	/** Null when no task record survives — the number is still real. */
	taskId: string | null;
	title: string;
	projectId: string;
	/** Command line of the group's root process, for the row's tooltip. */
	command: string;
	pids: number[];
	processCount: number;
	rss: number;
}

export interface SystemMemorySnapshot {
	/** Bytes still available — the number the header pill shows. */
	headroom: number;
	/** Bytes in use, defined to match the OS's own activity monitor. */
	used: number;
	total: number;
	/** Reclaimable file cache: neither used nor free. Shown for honesty. */
	cached: number;
	pressure: MemoryPressure;
	/** True when `pressure` came from a fallback heuristic, not the OS. */
	pressureEstimated: boolean;
	swapUsed: number;
	swapTotal: number;
	/** The swap-out counter moved since the previous sample. */
	swapping: boolean;
	/** Heaviest consumers OUTSIDE dev3 — the comparison that ends the argument. */
	topConsumers: MemoryConsumerGroup[];
	/** dev3's own processes alone: its main process, window, terminal servers and helpers, without `engineRss`. */
	appRss: number;
	/** The JS heaps of the dev3 Agent workers, threads of the main process. Null while none runs. */
	engineRss: number | null;
	/** Tasks with a live process. */
	activeTaskCount: number;
	/**
	 * UPPER BOUND on task memory: shared pages (runtimes, shared libraries) are
	 * counted once per process, so this overstates. Deliberately the least
	 * flattering available figure — labelled as approximate in the UI.
	 */
	tasksRssApprox: number;
	topTasks: MemoryTaskConsumer[];
	/** Median task RSS, or null with no active tasks — never a guessed stand-in. */
	medianTaskRss: number | null;
	/** Started from dev3, for no task it can name. */
	unknownRss: number;
	/** The heaviest programs behind `unknownRss`. */
	unknownNames: string[];
}

/** One application's CPU share, grouped like `MemoryConsumerGroup`. */
export interface CpuConsumerGroup {
	name: string;
	/** `ps` %cpu summed over the group: 100 = one full core. */
	cpu: number;
	processCount: number;
	path: string;
	cmdline: string;
}

export interface CpuTaskConsumer extends Omit<MemoryTaskConsumer, "rss"> {
	/** `ps` %cpu summed over the task's process tree: 100 = one full core. */
	cpu: number;
}

export interface SystemLoadSnapshot {
	/** Share of all cores busy since the previous sample, 0..1. */
	cpuBusy: number;
	/** Judged on `cpuBusy`; load average is shown alongside, never classified. */
	cpuPressure: MemoryPressure;
	cores: number;
	/** 1/5/15-minute load average; all zeros on Windows, which has none. */
	loadAvg: [number, number, number];
	topCpuConsumers: CpuConsumerGroup[];
	/** dev3's own processes alone, `ps` %cpu, without `engineCpu`. */
	appCpu: number;
	/** The dev3 Agent worker threads of the main process. Null while none runs, or when they cannot be told apart. */
	engineCpu: number | null;
	/** The engine runs and is inside `appCpu`, because this platform does not tell its threads apart. */
	appIncludesEngine: boolean;
	/** Tasks using any CPU, and what all of them use. */
	busyTaskCount: number;
	tasksCpu: number;
	topCpuTasks: CpuTaskConsumer[];
	/** Started from dev3, for no task it can name. */
	unknownCpu: number;
	unknownNames: string[];
	/** Volume holding the dev3 data dir (and default worktrees); null if unreadable. */
	disk: { free: number; total: number; pressure: MemoryPressure } | null;
}

/** On-disk size of one task's worktree, from an on-demand scan. */
export interface WorktreeDiskUsage {
	shortId: string;
	taskId: string;
	title: string;
	projectId: string;
	bytes: number;
}

export interface ResourceLevels {
	/** Share of all cores busy over one poll, in %. Load average is not judged. */
	cpuBusyWarnPercent: number;
	cpuBusyCriticalPercent: number;
	/** Free space on the dev3 data volume, in decimal GB (what Finder shows). */
	diskWarnGb: number;
	diskCriticalGb: number;
}

export const DEFAULT_RESOURCE_LEVELS: ResourceLevels = {
	cpuBusyWarnPercent: 80,
	cpuBusyCriticalPercent: 95,
	diskWarnGb: 20,
	diskCriticalGb: 5,
};

/** Choices offered in Settings for each level. */
export const RESOURCE_LEVEL_CHOICES: { [K in keyof ResourceLevels]: readonly number[] } = {
	cpuBusyWarnPercent: [50, 60, 70, 80, 90],
	cpuBusyCriticalPercent: [70, 80, 90, 95],
	diskWarnGb: [10, 20, 50, 100, 200],
	diskCriticalGb: [2, 5, 10, 20, 50],
};

export function resolveResourceLevels(settings: Pick<GlobalSettings, "resourceLevels">): ResourceLevels {
	return { ...DEFAULT_RESOURCE_LEVELS, ...settings.resourceLevels };
}
