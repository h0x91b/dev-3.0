import type { DevServerSummary, DevServerSummaryEntry, PortInfo, Project, Task } from "../shared/types";
import { resolveDevServers, type ResolvedDevServer } from "../shared/dev-servers";
import { tmux, TASK_SESSION_PREFIX, DEV_SERVER_SESSION_PREFIX, devServerSessionForTaskSession, devServerSessionName, taskSessionName, PANE_PID_FORMAT, ALL_PANE_PIDS_FORMAT } from "./tmux";
import { getPortAssignments } from "./port-pool";
import { resolveOperationalProjectConfig } from "./repo-config";
import { createLogger } from "./logger";
import { traceJob } from "./stall-breadcrumbs";
import { runProbeText } from "./probe-spawn";
import { LISTEN_SCAN_TIMEOUT_MS, runLsof } from "./lsof-scan";
import { cleanupTaskTunnels } from "./port-tunnels";
import { classifyAgainstStartSnapshot, getTaskStartSnapshot, mergePortInfos } from "./dev-server-ports";

const log = createLogger("port-scanner");

// All process-inspection primitives here are ASYNC on purpose. They used to be
// Bun.spawnSync and ran on the main event loop from two 10-second pollers —
// with 30+ active sessions that meant 100+ synchronous forks per cycle, and
// under system load (agents compiling/testing) each fork slows 10-100x. The
// resulting multi-second loop stalls froze the whole UI, including terminal
// WebSocket upgrades ("Connecting..." forever). Do not reintroduce spawnSync
// in any code reachable from a poller or an RPC handler.

/**
 * A healthy `ps -eo` over the whole table takes ~120 ms, and seconds under heavy
 * load. One that runs past this is stuck, and both pollers share its promise.
 */
const PROCESS_TABLE_TIMEOUT_MS = 15_000;

// ── Shared process info cache ─────────────────────────────────────

const PROCESS_INFO_CACHE_MS = 5_000;

export type ProcessInfoResult = {
	tree: Map<number, number[]>;
	resources: Map<number, { rss: number; cpu: number }>;
	/**
	 * Full command line per PID, for the memory-headroom breakdown (grouping
	 * heavy processes per application needs the executable path). Populated from
	 * the SAME ps call — never enumerate the process table twice.
	 */
	cmdlines: Map<number, string>;
};

let _processInfoCache: { promise: Promise<ProcessInfoResult>; startedAt: number } | null = null;

/** Reset the process info cache. Exposed for test isolation. */
export function clearProcessInfoCache(): void {
	_processInfoCache = null;
}

/**
 * Parse `ps -eo pid=,ppid=,rss=,%cpu=,args=` output. Exported for tests.
 *
 * The four numeric fields are matched positionally and everything after them is
 * the command line verbatim — `args` is unbounded and routinely contains spaces
 * ("/Applications/Visual Studio Code - Insiders.app/…"), so whitespace-splitting
 * the whole line mangles it. A line with no args (kernel threads) still parses.
 */
export function parseProcessInfoOutput(output: string): ProcessInfoResult {
	const tree = new Map<number, number[]>();
	const resources = new Map<number, { rss: number; cpu: number }>();
	const cmdlines = new Map<number, string>();
	for (const line of output.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const m = trimmed.match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)(?:\s+(.*))?$/);
		if (!m) continue;
		const pid = parseInt(m[1], 10);
		const ppid = parseInt(m[2], 10);
		const rss = parseInt(m[3], 10);
		const cpu = parseFloat(m[4]);
		if (isNaN(pid) || isNaN(ppid)) continue;
		let children = tree.get(ppid);
		if (!children) {
			children = [];
			tree.set(ppid, children);
		}
		children.push(pid);
		if (!isNaN(rss) && !isNaN(cpu)) {
			resources.set(pid, { rss: rss * 1024, cpu });
		}
		const args = m[5]?.trim();
		if (args) cmdlines.set(pid, args);
	}
	return { tree, resources, cmdlines };
}

/**
 * Collect ALL process info in a single `ps` call.
 * Returns a process tree (parent → children) and per-PID resource data (rss, cpu).
 *
 * Results are cached for PROCESS_INFO_CACHE_MS so that both pollers
 * (port-scanner and resource-monitor) share a single spawn per cycle.
 * The cache stores the promise, so concurrent callers share one spawn too.
 *
 * `maxAgeMs` lets a caller that needs fresher numbers than the shared TTL —
 * the boosted resource-monitor tick behind the open tmux popover — bypass a
 * cache entry older than it can live with, while still sharing the spawn with
 * anyone polling in the same moment.
 */
export function collectProcessInfo(options?: { maxAgeMs?: number }): Promise<ProcessInfoResult> {
	const now = Date.now();
	const maxAge = options?.maxAgeMs ?? PROCESS_INFO_CACHE_MS;
	if (_processInfoCache && now - _processInfoCache.startedAt < maxAge) return _processInfoCache.promise;

	const promise = runProbeText(["ps", "-eo", "pid=,ppid=,rss=,%cpu=,args="], PROCESS_TABLE_TIMEOUT_MS).then(parseProcessInfoOutput);
	_processInfoCache = { promise, startedAt: now };
	return promise;
}

/**
 * Get pane PIDs for a tmux session.
 */
export async function getSessionPanePids(socket: string, sessionName: string): Promise<number[]> {
	try {
		const rows = await tmux.listPanes(PANE_PID_FORMAT, { target: sessionName, socket });
		return rows.map((row) => row.panePid).filter((pid) => pid > 0);
	} catch {
		return [];
	}
}

/**
 * Pane PIDs for EVERY session on a tmux server, in one `tmux list-panes -a`
 * call. The pollers use this instead of one `list-panes -t` per session —
 * with N sessions that collapses 2N tmux spawns per cycle into 1.
 */
export async function getAllSessionPanePids(socket: string): Promise<Map<string, number[]>> {
	const map = new Map<string, number[]>();
	let rows: Array<{ panePid: number; sessionName: string }>;
	try {
		rows = await tmux.listPanes(ALL_PANE_PIDS_FORMAT, { scope: "server", socket });
	} catch {
		return map;
	}
	for (const row of rows) {
		if (!row.sessionName || row.panePid <= 0) continue;
		let pids = map.get(row.sessionName);
		if (!pids) {
			pids = [];
			map.set(row.sessionName, pids);
		}
		pids.push(row.panePid);
	}
	return map;
}

/**
 * Recursively get all descendant PIDs of a given PID.
 *
 * Built on a single `ps -eo pid,ppid` snapshot (via {@link buildProcessTree}),
 * NOT `pgrep -P`. `pgrep` returns nothing when spawned from the packaged GUI
 * `.app` (its KERN_PROC_PPID sysctl is blocked under the hardened runtime /
 * sandbox), whereas `ps` enumerates the full table unaffected. Using `pgrep`
 * here silently orphaned the dev-server process tree on Stop. See decision 095.
 */
export async function getDescendantPids(pid: number): Promise<number[]> {
	return collectDescendants(pid, await buildProcessTree());
}

/**
 * Parse lsof output and filter by PID set.
 * Expected format from: lsof -i -P -n -sTCP:LISTEN -F pcn
 *
 * lsof -F output uses field identifiers:
 *   p<pid>   — process ID
 *   c<name>  — command name
 *   n<name>  — network name (contains :port)
 */
export function parseLsofOutput(output: string, pidSet: Set<number>): PortInfo[] {
	const ports: PortInfo[] = [];
	const seenPorts = new Set<number>();

	let currentPid = 0;
	let currentName = "";

	for (const line of output.split("\n")) {
		if (!line) continue;
		const tag = line[0];
		const value = line.slice(1);

		if (tag === "p") {
			currentPid = parseInt(value, 10);
			currentName = "";
		} else if (tag === "c") {
			currentName = value;
		} else if (tag === "n") {
			if (!pidSet.has(currentPid)) continue;
			// Extract port from network name like "*:3000" or "127.0.0.1:8080"
			const colonIdx = value.lastIndexOf(":");
			if (colonIdx < 0) continue;
			const port = parseInt(value.slice(colonIdx + 1), 10);
			if (isNaN(port) || port < 1 || port > 65535 || seenPorts.has(port)) continue;
			seenPorts.add(port);
			ports.push({ port, pid: currentPid, processName: currentName });
		}
	}

	ports.sort((a, b) => a.port - b.port);
	return ports;
}

/**
 * Parse lsof output (`-F pcn` format, same as {@link parseLsofOutput}) and
 * return the holders of the given PORTS, regardless of which process owns
 * them. Used to detect port conflicts and orphaned dev-server processes.
 */
export function parsePortHolders(output: string, portSet: Set<number>): PortInfo[] {
	const holders: PortInfo[] = [];
	const seenPorts = new Set<number>();

	let currentPid = 0;
	let currentName = "";

	for (const line of output.split("\n")) {
		if (!line) continue;
		const tag = line[0];
		const value = line.slice(1);

		if (tag === "p") {
			currentPid = parseInt(value, 10);
			currentName = "";
		} else if (tag === "c") {
			currentName = value;
		} else if (tag === "n") {
			const colonIdx = value.lastIndexOf(":");
			if (colonIdx < 0) continue;
			const port = parseInt(value.slice(colonIdx + 1), 10);
			if (isNaN(port) || !portSet.has(port) || seenPorts.has(port)) continue;
			seenPorts.add(port);
			holders.push({ port, pid: currentPid, processName: currentName });
		}
	}

	holders.sort((a, b) => a.port - b.port);
	return holders;
}

/**
 * Which processes are currently LISTENing on the given ports.
 * Optionally accepts pre-fetched lsof output to avoid redundant calls.
 */
export async function findPortHolders(ports: number[], lsofOutput?: string): Promise<PortInfo[]> {
	if (ports.length === 0) return [];
	const output = lsofOutput ?? (await getLsofOutput());
	if (!output) return [];
	return parsePortHolders(output, new Set(ports));
}

/**
 * Poll until none of the given ports has a LISTENing holder, or `timeoutMs`
 * elapses. Returns the holders still present at the end (empty = all free).
 */
export async function waitForPortsFree(ports: number[], timeoutMs: number, pollMs = 150): Promise<PortInfo[]> {
	if (ports.length === 0) return [];
	let holders = await findPortHolders(ports);
	for (let waited = 0; holders.length > 0 && waited < timeoutMs; waited += pollMs) {
		await new Promise((resolve) => setTimeout(resolve, pollMs));
		holders = await findPortHolders(ports);
	}
	return holders;
}

let listenScan: { promise: Promise<string | null>; abort: AbortController } | null = null;

/**
 * Every listening TCP socket on the machine (`lsof -F pcn`), or null when the
 * scan was not measured (timed out, aborted, lsof missing) — which is NOT "no
 * ports". Single-flight: concurrent callers share the scan already running, and
 * the next one starts only after that scan's process group is gone.
 */
export function scanListeningSockets(): Promise<string | null> {
	if (listenScan) return listenScan.promise;
	const abort = new AbortController();
	const promise = runLsof(["-i", "-P", "-n", "-sTCP:LISTEN", "-F", "pcn"], LISTEN_SCAN_TIMEOUT_MS, abort.signal)
		.then((result) => (result === null ? null : result.exitCode === 0 ? result.stdout : ""))
		.finally(() => {
			listenScan = null;
		});
	listenScan = { promise, abort };
	return promise;
}

/** {@link scanListeningSockets} for one-shot callers that read a failed scan as "no ports". */
export async function getLsofOutput(): Promise<string> {
	return (await scanListeningSockets()) ?? "";
}

/**
 * Build a complete process tree from a single `ps` call.
 * Returns a Map of parent PID → child PIDs.
 * Replaces per-PID `pgrep -P` calls with one O(1) spawn.
 */
export async function buildProcessTree(): Promise<Map<number, number[]>> {
	return (await collectProcessInfo()).tree;
}

/**
 * Get all descendants of a PID from a pre-built process tree (in-memory BFS).
 */
export function collectDescendants(pid: number, tree: Map<number, number[]>): number[] {
	const descendants: number[] = [];
	const queue = [pid];
	while (queue.length > 0) {
		const current = queue.shift()!;
		const children = tree.get(current);
		if (children) {
			for (const child of children) {
				descendants.push(child);
				queue.push(child);
			}
		}
	}
	return descendants;
}

/**
 * Native pane records, injected like {@link setNativeDevServerProbe}: the native
 * registry sits behind `bun:ffi` and this file is reachable from the renderer's
 * module graph. Without a reader, native tasks are skipped.
 */
export type NativePaneRecordsReader = {
	listTaskIds: () => string[];
	readPanes: (taskId: string) => Array<{ hostPid: number; shellPid: number; command: string[] }>;
};

let nativePaneRecordsReader: NativePaneRecordsReader | null = null;

export function setNativePaneRecordsReader(reader: NativePaneRecordsReader): void {
	nativePaneRecordsReader = reader;
}

type NativePaneRecord = { hostPid: number; shellPid: number; command: string[] };

/** Ids of the tasks that own a native pane set on disk — read from records, no process spawned. */
export function listNativeTaskIds(): string[] {
	return nativePaneRecordsReader?.listTaskIds() ?? [];
}

function readNativePanes(taskId: string): NativePaneRecord[] {
	return nativePaneRecordsReader?.readPanes(taskId) ?? [];
}

/**
 * The live shell of every native pane a task owns, from the on-disk records only.
 * A pane counts when its host (which spawns the shell directly) still has that
 * shell as a child — no ownership recovery, so pollers can call it every tick.
 * `panes` lets a caller that already read the records pass them in.
 */
export function nativeTaskPaneRoots(
	taskId: string,
	tree: Map<number, number[]>,
	panes: NativePaneRecord[] = readNativePanes(taskId),
): Array<{ shellPid: number; command: string[] }> {
	return panes
		.filter((pane) => tree.get(pane.hostPid)?.includes(pane.shellPid))
		.map(({ shellPid, command }) => ({ shellPid, command }));
}

/** Every PID of a native task's panes: each live shell and all its descendants. */
export function nativeTaskPids(
	taskId: string,
	tree: Map<number, number[]>,
	panes?: NativePaneRecord[],
): Set<number> {
	const pids = new Set<number>();
	for (const { shellPid } of nativeTaskPaneRoots(taskId, tree, panes)) {
		pids.add(shellPid);
		for (const d of collectDescendants(shellPid, tree)) pids.add(d);
	}
	return pids;
}

/**
 * Build the full PID set (pane PIDs + all descendants) for a tmux session.
 * Also includes PIDs from the corresponding dev server session (dev3-dev-*)
 * if one exists, so that ports opened by `runDevServer` are detected.
 *
 * When `paneMap` (from {@link getAllSessionPanePids}) is provided, pane PIDs
 * come from it with zero extra spawns. When `processTree` is provided,
 * descendants come from in-memory BFS.
 */
export async function collectTaskPids(
	socket: string,
	sessionName: string,
	processTree?: Map<number, number[]>,
	paneMap?: Map<string, number[]>,
): Promise<Set<number>> {
	const sessionNames = [sessionName];

	// Dev server sessions (dev3-dev-XXXX) run in a separate tmux session
	// that is not tracked as a PtySession. Include their PIDs too.
	if (sessionName.startsWith(TASK_SESSION_PREFIX) && !sessionName.startsWith(DEV_SERVER_SESSION_PREFIX)) {
		sessionNames.push(devServerSessionForTaskSession(sessionName));
	}

	const panePids: number[] = [];
	for (const name of sessionNames) {
		if (paneMap) {
			panePids.push(...(paneMap.get(name) ?? []));
		} else {
			panePids.push(...(await getSessionPanePids(socket, name)));
		}
	}

	const tree = processTree ?? (await buildProcessTree());
	const allPids = new Set<number>(panePids);
	for (const pid of panePids) {
		for (const d of collectDescendants(pid, tree)) {
			allPids.add(d);
		}
	}
	return allPids;
}

/**
 * Scan listening TCP ports for a tmux session.
 * Optionally accepts pre-fetched lsof output to avoid redundant calls.
 */
export async function scanTaskPorts(
	socket: string,
	sessionName: string,
	lsofOutput?: string,
	processTree?: Map<number, number[]>,
	paneMap?: Map<string, number[]>,
): Promise<PortInfo[]> {
	const allPids = await collectTaskPids(socket, sessionName, processTree, paneMap);
	if (allPids.size === 0) return [];

	const output = lsofOutput ?? (await getLsofOutput());
	if (!output) return [];
	return parseLsofOutput(output, allPids);
}

/**
 * The task's assigned pool ports that are LISTENing under a foreign PID and
 * appeared only after its dev server started — published on its behalf (a
 * container runtime daemon owns every published port). Empty unless this
 * process currently holds a dev-server start snapshot for the task, so a
 * squatter on an idle task's port is never reported as one of its ports.
 */
function publishedAssignedPorts(taskId: string, lsofOutput: string): PortInfo[] {
	if (!lsofOutput) return [];
	const snapshot = getTaskStartSnapshot(taskId);
	if (!snapshot || snapshot.assignedPorts.length === 0) return [];
	const holders = parsePortHolders(lsofOutput, new Set(snapshot.assignedPorts));
	return classifyAgainstStartSnapshot(taskId, null, holders, true).published;
}

// ── Dev-server board summaries ─────────────────────────────────────

/**
 * Native dev-server state for one task, or null when the task is not native.
 * Injected rather than imported: the aux-pane and backend modules reach
 * `bun:ffi` through the Windows job API, and this file is reachable from the
 * renderer's module graph, where that import cannot be bundled.
 */
export type NativeDevServerProbe = (
	task: Task,
	socket: string,
	serverName: string,
	tree: Map<number, number[]>,
) => Promise<{ alive: boolean; rootPid: number | null } | null>;

let nativeDevServerProbe: NativeDevServerProbe | null = null;

export function setNativeDevServerProbe(probe: NativeDevServerProbe): void {
	nativeDevServerProbe = probe;
}

/** taskId → serialized summary, so an unchanged board pushes nothing. */
const devServerCache = new Map<string, string>();
const devServerData = new Map<string, DevServerSummary>();
/** taskId → the branch-config read behind the declared server list, which touches disk. */
const devScriptCache = new Map<string, { at: number; servers: ResolvedDevServer[] }>();
const DEV_SCRIPT_TTL_MS = 60_000;

function ascendingPorts(infos: PortInfo[]): number[] {
	return [...new Set(infos.map((info) => info.port))].sort((a, b) => a - b);
}

async function declaredServersFor(project: Project, task: Task): Promise<ResolvedDevServer[]> {
	const cached = devScriptCache.get(task.id);
	if (cached && Date.now() - cached.at < DEV_SCRIPT_TTL_MS) return cached.servers;
	const resolved = await resolveOperationalProjectConfig(project, task.worktreePath ?? undefined, {
		foreignCode: task.foreignCode,
	});
	const servers = resolveDevServers(resolved).servers;
	devScriptCache.set(task.id, { at: Date.now(), servers });
	return servers;
}

/** Exported for tests: the whole board control is a function of this. */
export async function buildDevServerSummary(
	project: Project,
	task: Task,
	socket: string,
	lsofOutput: string,
	tree: Map<number, number[]>,
	paneMap?: Map<string, number[]>,
): Promise<DevServerSummary> {
	const declared = await declaredServersFor(project, task);
	if (declared.length === 0) return emptyDevServerSummary(task.id);

	const entries: DevServerSummaryEntry[] = [];
	for (const server of declared) {
		const devSession = devServerSessionName(task.id, server.name);
		const nativeState = nativeDevServerProbe ? await nativeDevServerProbe(task, socket, server.name, tree) : null;
		const running = nativeState ? nativeState.alive : paneMap?.has(devSession) === true;
		if (!running) {
			entries.push({ name: server.name, isDefault: server.isDefault, running: false, ports: [] });
			continue;
		}
		const rootPid = nativeState?.rootPid ?? null;
		const pids = nativeState
			? new Set(rootPid ? [rootPid, ...collectDescendants(rootPid, tree)] : [])
			: await collectTaskPids(socket, devSession, tree, paneMap);
		const owned = pids.size > 0 && lsofOutput ? parseLsofOutput(lsofOutput, pids) : [];
		entries.push({ name: server.name, isDefault: server.isDefault, running: true, ports: ascendingPorts(owned) });
	}

	const runningCount = entries.filter((entry) => entry.running).length;
	if (runningCount === 0) {
		// An assigned port already taken while the servers are down is the bind
		// crash-loop waiting to happen — worth colouring red before the user
		// presses start, not after the devScript dies.
		const assigned = getPortAssignments(task.id);
		const holders = lsofOutput && assigned.length > 0 ? parsePortHolders(lsofOutput, new Set(assigned)) : [];
		return {
			...emptyDevServerSummary(task.id),
			hasDevScript: true,
			declaredCount: declared.length,
			conflictPorts: ascendingPorts(holders),
			servers: entries,
		};
	}

	// A containerised devScript never owns its published socket — the container
	// runtime's daemon does — so ownership alone leaves a running server looking
	// like it serves nothing (same fix as the task-level scan, issue #1427).
	const published = publishedAssignedPorts(task.id, lsofOutput);
	const ports = [...new Set([...entries.flatMap((entry) => entry.ports), ...published.map((info) => info.port)])];
	return {
		taskId: task.id,
		hasDevScript: true,
		running: true,
		ports: ports.sort((a, b) => a - b),
		conflictPorts: [],
		declaredCount: declared.length,
		runningCount,
		servers: entries,
	};
}

/** The summary of a task with no dev server at all — also the card's "no control" state. */
export function emptyDevServerSummary(taskId: string): DevServerSummary {
	return {
		taskId,
		hasDevScript: false,
		running: false,
		ports: [],
		conflictPorts: [],
		declaredCount: 0,
		runningCount: 0,
		servers: [],
	};
}

let devPollInFlight = false;

async function pollDevServers(
	sessions: Array<{ taskId: string; tmuxSocket: string }>,
	lsofOutput: string,
	tree: Map<number, number[]>,
	paneMaps: Map<string, Map<string, number[]>>,
): Promise<void> {
	if (devPollInFlight) return;
	devPollInFlight = true;
	try {
		await collectDevServers(sessions, lsofOutput, tree, paneMaps);
	} catch (err) {
		log.error("Dev-server poll cycle failed", { error: String(err) });
	} finally {
		devPollInFlight = false;
	}
}

async function collectDevServers(
	sessions: Array<{ taskId: string; tmuxSocket: string }>,
	lsofOutput: string,
	tree: Map<number, number[]>,
	paneMaps: Map<string, Map<string, number[]>>,
): Promise<void> {
	const active = new Set(sessions.map((s) => s.taskId));
	for (const taskId of [...devServerCache.keys()]) {
		if (active.has(taskId)) continue;
		devServerCache.delete(taskId);
		devServerData.delete(taskId);
		devScriptCache.delete(taskId);
		// The card has to lose its control when the whole session goes away —
		// silence would leave the last known state frozen on the board.
		pushMessageFn?.("devServerUpdated", emptyDevServerSummary(taskId));
	}
	if (sessions.length === 0) return;

	const { loadProjects, loadVirtualProjects, loadTasksUnfiltered } = await import("./data");
	const known = new Map<string, { project: Project; task: Task }>();
	for (const project of [...(await loadProjects()), ...(await loadVirtualProjects())]) {
		for (const task of await loadTasksUnfiltered(project)) {
			if (active.has(task.id)) known.set(task.id, { project, task });
		}
	}

	for (const { taskId, tmuxSocket } of sessions) {
		const entry = known.get(taskId);
		if (!entry) continue;
		try {
			const summary = await buildDevServerSummary(
				entry.project,
				entry.task,
				tmuxSocket,
				lsofOutput,
				tree,
				paneMaps.get(tmuxSocket),
			);
			const serialized = JSON.stringify(summary);
			if (devServerCache.get(taskId) === serialized) continue;
			devServerCache.set(taskId, serialized);
			devServerData.set(taskId, summary);
			pushMessageFn?.("devServerUpdated", summary);
		} catch (err) {
			log.warn("Dev-server scan failed for task", { taskId: taskId.slice(0, 8), error: String(err) });
		}
	}
}

/** Cached board summaries, for a renderer that connects mid-flight. */
export function getDevServerSummaries(): DevServerSummary[] {
	return [...devServerData.values()];
}

/**
 * Drop the cached dev-server read for a task so the next cycle re-pushes it.
 * Called right after a start/stop, where the poll interval would otherwise
 * leave the card lying for up to ten seconds.
 */
export function clearDevServerSummaryForTask(taskId: string): void {
	devServerCache.delete(taskId);
	devServerData.delete(taskId);
	devScriptCache.delete(taskId);
}

// ── Background poller ──────────────────────────────────────────────

const POLL_INTERVAL_MS = 10_000;
/** Cap of the backoff after consecutive unmeasured lsof scans. */
const MAX_POLL_BACKOFF_MS = 120_000;

type PushMessageFn = (name: string, payload: unknown) => void;
type ActiveSessionsFn = () => Array<{ taskId: string; tmuxSocket: string }>;

let pollTimer: ReturnType<typeof setTimeout> | null = null;
// Exactly one poll chain may exist. `pollGeneration` retires a chain on stop/start,
// and a reschedule request while a cycle runs is folded into that cycle's finally —
// never a second timer, which would become a second chain (and a second lsof) forever.
let pollGeneration = 0;
let runningGeneration: number | null = null;
let pollSoonDelayMs: number | null = null;
let failedLsofScans = 0;
let pushMessageFn: PushMessageFn | null = null;
let getActiveSessionsFn: ActiveSessionsFn | null = null;

// Cache: taskId → PortInfo[] (serialized for comparison)
const portCache = new Map<string, string>();
// Cache: taskId → PortInfo[] (actual objects)
const portData = new Map<string, PortInfo[]>();

function nextPollDelayMs(): number {
	if (failedLsofScans === 0) return POLL_INTERVAL_MS;
	return Math.min(POLL_INTERVAL_MS * 2 ** failedLsofScans, MAX_POLL_BACKOFF_MS);
}

function armPoll(delayMs: number): void {
	if (pollTimer) clearTimeout(pollTimer);
	const generation = pollGeneration;
	pollTimer = setTimeout(() => void traceJob("port scan", () => poll(generation)), delayMs);
}

async function poll(generation: number) {
	if (generation !== pollGeneration || runningGeneration === generation) return;
	pollTimer = null;
	runningGeneration = generation;
	try {
		if (!getActiveSessionsFn || !pushMessageFn) return;

		// Native sessions are scanned with ps/lsof, which win32 does not have.
		const bound = getActiveSessionsFn().filter((s) => s.tmuxSocket !== "" || process.platform !== "win32");
		const sessions = [...bound];
		// Pane records are read once per task per cycle. A native task whose primary
		// shell exited keeps surviving aux panes (a dev server) but has no bound
		// session, so it is found from the records instead.
		const nativePanes = new Map<string, NativePaneRecord[]>();
		if (process.platform !== "win32") {
			for (const s of bound) if (s.tmuxSocket === "") nativePanes.set(s.taskId, readNativePanes(s.taskId));
			for (const taskId of listNativeTaskIds()) {
				if (nativePanes.has(taskId)) continue;
				const panes = readNativePanes(taskId);
				if (panes.length > 0) nativePanes.set(taskId, panes);
			}
		}
		let processTree: Map<number, number[]> | undefined;
		if (nativePanes.size > 0) {
			processTree = (await collectProcessInfo()).tree;
			// An empty table is a failed `ps`, and would make every native pane look dead.
			if (processTree.size === 0) {
				log.warn("Port scan skipped: process table is empty");
				return;
			}
			for (const [taskId, panes] of nativePanes) {
				if (bound.some((s) => s.taskId === taskId)) continue;
				if (nativeTaskPaneRoots(taskId, processTree, panes).length > 0) sessions.push({ taskId, tmuxSocket: "" });
			}
		}
		const activeTaskIds = new Set(sessions.map((s) => s.taskId));

		// Clean up stale cache entries. Same hook tears down any port-tunnels
		// the gone task left behind — no need to wait for the liveness timer
		// when the whole tmux session is already dead.
		for (const taskId of portCache.keys()) {
			if (!activeTaskIds.has(taskId)) {
				portCache.delete(taskId);
				portData.delete(taskId);
				cleanupTaskTunnels(taskId);
			}
		}

		if (sessions.length === 0) return;

		// One ps + one lsof + one tmux list-panes -a for the whole cycle.
		// collectProcessInfo is TTL-cached — shared with the resource-monitor
		// poller firing in the same cycle.
		processTree ??= (await collectProcessInfo()).tree;
		const lsofOutput = await scanListeningSockets();
		if (lsofOutput === null) {
			// Not measured is not "no ports": keep every task's last known ports.
			failedLsofScans++;
			log.warn("Port scan skipped: lsof did not answer", { failedScans: failedLsofScans, nextPollMs: nextPollDelayMs() });
			return;
		}
		failedLsofScans = 0;
		const socketNames = new Set(sessions.map((s) => s.tmuxSocket));
		// "" marks a native session: it has no tmux server to ask.
		socketNames.delete("");
		const paneMaps = new Map<string, Map<string, number[]>>();
		for (const socketName of socketNames) {
			paneMaps.set(socketName, await getAllSessionPanePids(socketName));
		}

		for (const { taskId, tmuxSocket } of sessions) {
			const sessionName = taskSessionName(taskId);
			try {
				const owned = tmuxSocket === ""
					? parseLsofOutput(lsofOutput, nativeTaskPids(taskId, processTree, nativePanes.get(taskId)))
					: await scanTaskPorts(tmuxSocket, sessionName, lsofOutput, processTree, paneMaps.get(tmuxSocket));
				// A containerised devScript never owns its published socket — the
				// container runtime's daemon does — so ownership alone leaves the UI
				// showing no ports at all for such a task (issue #1427).
				const ports = mergePortInfos(owned, publishedAssignedPorts(taskId, lsofOutput));
				const serialized = JSON.stringify(ports);
				if (portCache.get(taskId) !== serialized) {
					portCache.set(taskId, serialized);
					portData.set(taskId, ports);
					pushMessageFn!("portsUpdated", { taskId, ports });
				}
				// (Port-tunnel liveness used to be driven here, but tunnels now
				// operate on the project's allocated `$DEV3_PORT0..N` slots —
				// not on detected listening ports — so user explicitly starts
				// and stops them. Autodetect was generating false positives for
				// the app's own infrastructure ports.)
			} catch (err) {
				log.warn("Port scan failed for task", { taskId: taskId.slice(0, 8), error: String(err) });
			}
		}

		// Deliberately NOT awaited: the dev-server read reaches for project config
		// on disk, and the port cycle's own schedule must not drift behind it.
		// It rides this cycle's lsof/process snapshot either way.
		void pollDevServers(sessions, lsofOutput, processTree, paneMaps);
	} catch (err) {
		log.error("Port scan poll cycle failed", { error: String(err) });
	} finally {
		if (runningGeneration === generation) runningGeneration = null;
		if (generation === pollGeneration) {
			const soon = pollSoonDelayMs;
			pollSoonDelayMs = null;
			armPoll(soon !== null && failedLsofScans === 0 ? soon : nextPollDelayMs());
		}
	}
}

export function startPortScanPoller(
	push: PushMessageFn,
	getActiveSessions: ActiveSessionsFn,
): void {
	pushMessageFn = push;
	getActiveSessionsFn = getActiveSessions;
	stopPortScanPoller();
	log.info("Port scan poller started", { intervalMs: POLL_INTERVAL_MS });
	pollGeneration++;
	armPoll(POLL_INTERVAL_MS);
}

/**
 * Run the next poll cycle almost immediately. A dev server that just started or
 * stopped would otherwise leave the board's control stale for a whole interval,
 * which reads as a dead button.
 */
export function schedulePortScanSoon(delayMs = 400): void {
	if (runningGeneration !== null && runningGeneration === pollGeneration) {
		pollSoonDelayMs = Math.min(pollSoonDelayMs ?? delayMs, delayMs);
		return;
	}
	if (!pollTimer) return;
	armPoll(delayMs);
}

export function stopPortScanPoller(): void {
	pollGeneration++;
	pollSoonDelayMs = null;
	failedLsofScans = 0;
	if (pollTimer) {
		clearTimeout(pollTimer);
		pollTimer = null;
	}
	listenScan?.abort.abort();
}

/**
 * Get cached ports for a task (returns empty array if not scanned yet).
 */
export function getPortsForTask(taskId: string): PortInfo[] {
	return portData.get(taskId) ?? [];
}

/**
 * Drop the cached port scan for a task. Called after a dev-server teardown so
 * status/UI don't keep showing the dead server's ports for up to one poll
 * cycle (10s) after stop.
 */
export function clearPortDataForTask(taskId: string): void {
	portCache.delete(taskId);
	portData.delete(taskId);
}
