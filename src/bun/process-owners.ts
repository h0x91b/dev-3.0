/**
 * Whose work each process on the machine is: dev3's own, a task's, started from dev3 for no task we can name, or
 * nothing to do with dev3. The one place that decides it; every CPU and memory figure dev3 shows sums these answers.
 * A dev3 Agent task's commands are children of dev3's own process, so the process tree alone would charge them to the
 * app. decisions/2026/12/26/charge-processes-to-their-task.md
 */
import type { ResourceUsage } from "../shared/types";
import type { ProcessInfoResult } from "./port-scanner";
import type { ProcessFacts } from "./process-facts";
import { taskShortIdFromWorktreePath } from "./worktree-reaper";

export type ProcessOwner = { kind: "app" } | { kind: "unknown" } | { kind: "outside" } | { kind: "task"; shortId: string };

const APP: ProcessOwner = { kind: "app" };
const UNKNOWN: ProcessOwner = { kind: "unknown" };
const OUTSIDE: ProcessOwner = { kind: "outside" };
const ofTask = (shortId: string): ProcessOwner => ({ kind: "task", shortId });

/** The window's own processes on Linux, direct children of the app. */
const LINUX_WINDOW = /^\S*\/WebKit(Web|Network|GPU)Process(\s|$)/;
const SYSTEM_XPC = /^\/System\/.*\.xpc\//;
const SYSTEM_WEBKIT_NETWORK = /^\/System\/.*\/com\.apple\.WebKit\.Networking\.xpc\//;
/** Who adopts an orphan: init, or the user's systemd. */
const USER_SYSTEMD = /systemd --user/;

export interface OwnerInput {
	table: Pick<ProcessInfoResult, "tree" | "cmdlines" | "resources">;
	appPid: number;
	/** The shell of each task terminal → the task's short id. */
	panes: ReadonlyMap<number, string>;
	/** The tmux server and the native terminal hosts: dev3's own, whatever environment they were started with. */
	terminalServers: ReadonlySet<number>;
	/** `startedProcesses()`. */
	started: ReadonlyMap<number, string | null>;
	/** `engineProcesses()`. */
	engine: ReadonlySet<number>;
	/** An id from another dev3's board names nobody here. */
	isKnownTask: (shortId: string) => boolean;
	facts: ProcessFacts;
}

export class ProcessOwners {
	/** Answers of the last sample: a process keeps its owner after its parents exit. */
	private last = new Map<number, { cmdline: string; owner: ProcessOwner; taskEnv: string | null }>();
	private lastGroups = new Map<number, string>();

	attribute({ table, appPid, panes, terminalServers, started, engine, isKnownTask, facts }: OwnerInput): Map<number, ProcessOwner> {
		const parents = new Map<number, number>();
		for (const [parent, children] of table.tree) for (const child of children) parents.set(child, parent);
		const cmdlineOf = (pid: number) => table.cmdlines.get(pid) ?? "";
		const known = (id: string | null | undefined) => {
			const shortId = id?.slice(0, 8);
			return shortId && isKnownTask(shortId) ? shortId : null;
		};
		const before = (pid: number) => {
			const last = this.last.get(pid);
			return last && last.cmdline === cmdlineOf(pid) ? last : undefined;
		};

		// The packaged app's launcher is the parent of its process, and what macOS holds responsible for its window.
		const answersForApp = facts.responsible(appPid);
		const appParent = parents.get(appPid);
		const appHost = answersForApp !== null && (answersForApp === appPid || answersForApp === appParent) ? answersForApp : null;

		const taskEnvs = new Map<number, string | null>();
		for (const pid of table.resources.keys()) {
			const last = before(pid);
			taskEnvs.set(pid, last ? last.taskEnv : facts.taskEnv(pid));
		}
		/** dev3 itself, whose children can be a task's. */
		const isHost = (pid: number) => pid === appPid || engine.has(pid);
		/** What the process itself says, before anyone is asked about its parents. */
		const direct = (pid: number): ProcessOwner | null => {
			if (isHost(pid) || pid === appHost || terminalServers.has(pid)) return APP;
			const pane = panes.get(pid);
			if (pane) return ofTask(pane);
			// A note can outlive its process, and the pid be someone else's by now.
			const note = isHost(parents.get(pid) ?? 0) ? started.get(pid) : undefined;
			if (note !== undefined) return note ? ofTask(note.slice(0, 8)) : APP;
			const shortId = known(taskEnvs.get(pid));
			return shortId ? ofTask(shortId) : null;
		};

		const groupOf = new Map([...table.resources.keys()].map((pid) => [pid, facts.group(pid)]));
		const appGroup = facts.group(appPid);
		const groups = new Map<number, string | null>();
		const liveGroups = new Set<number>();
		for (const [pid, group] of groupOf) {
			if (group === null || group === appGroup) continue;
			liveGroups.add(group);
			const owner = direct(pid);
			if (owner?.kind !== "task") continue;
			groups.set(group, groups.has(group) && groups.get(group) !== owner.shortId ? null : owner.shortId);
		}
		for (const [group, shortId] of this.lastGroups) if (liveGroups.has(group) && !groups.has(group)) groups.set(group, shortId);

		let windowHosts: number | null = null;
		/** With one WebKit user among all that macOS charges to the app, it is our window. A task's own web view would be a second. */
		const windowIsAlone = () => (windowHosts ??= [...table.cmdlines].filter(([pid, cmdline]) => SYSTEM_WEBKIT_NETWORK.test(cmdline) && facts.responsible(pid) === appHost).length) <= 1;

		const owners = new Map<number, ProcessOwner>();
		const ownerOf = (pid: number): ProcessOwner => {
			const done = owners.get(pid);
			if (done) return done;
			owners.set(pid, OUTSIDE); // Ends a cycle; replaced below.
			const owner = direct(pid) ?? inherited(pid);
			owners.set(pid, owner);
			return owner;
		};
		const byPlace = (pid: number): ProcessOwner | null => {
			const cwd = facts.cwd(pid);
			const shortId = known(cwd && taskShortIdFromWorktreePath(cwd));
			return shortId ? ofTask(shortId) : null;
		};
		const inherited = (pid: number): ProcessOwner => {
			const parent = parents.get(pid) ?? 0;
			const from = parent > 1 ? ownerOf(parent) : OUTSIDE;
			if (from.kind === "task" || from.kind === "unknown") return from;
			if (from.kind === "app") {
				if (!isHost(parent) && !terminalServers.has(parent)) return APP;
				if (LINUX_WINDOW.test(cmdlineOf(pid))) return APP;
				return byPlace(pid) ?? UNKNOWN;
			}
			return parent <= 1 || USER_SYSTEMD.test(cmdlineOf(parent)) ? orphaned(pid) : OUTSIDE;
		};
		const orphaned = (pid: number): ProcessOwner => {
			const last = before(pid)?.owner;
			if (last?.kind === "task" || last?.kind === "app") return last;
			const group = groups.get(groupOf.get(pid) ?? 0);
			if (group) return ofTask(group);
			const cmdline = cmdlineOf(pid);
			const sibling = SYSTEM_XPC.test(cmdline) ? null : bundleTask(cmdline);
			if (sibling) return ofTask(sibling);
			const responsible = facts.responsible(pid);
			if (responsible !== null && responsible !== pid && responsible !== appHost) {
				const owner = ownerOf(responsible);
				if (owner.kind === "task") return owner;
			}
			const place = byPlace(pid);
			if (place) return place;
			if (appHost === null || responsible !== appHost) return OUTSIDE;
			return SYSTEM_XPC.test(cmdline) && windowIsAlone() ? APP : UNKNOWN;
		};
		/** An XPC service shipped beside its app (Playwright's WebKit): the one task that runs something from that folder. */
		const bundleTask = (cmdline: string): string | null => {
			const folder = cmdline.match(/^(\/.+?\/)[^/]+\.xpc\//)?.[1];
			if (!folder) return null;
			const tasks = new Set<string>();
			for (const [pid, other] of table.cmdlines) {
				if (!other.startsWith(folder)) continue;
				const owner = direct(pid);
				if (owner?.kind === "task") tasks.add(owner.shortId);
			}
			return tasks.size === 1 ? [...tasks][0] : null;
		};

		for (const pid of table.resources.keys()) ownerOf(pid);

		this.last = new Map([...table.resources.keys()].map((pid) => [pid, { cmdline: cmdlineOf(pid), owner: owners.get(pid)!, taskEnv: taskEnvs.get(pid) ?? null }]));
		this.lastGroups = new Map([...groups].flatMap(([group, shortId]) => (shortId ? [[group, shortId] as const] : [])));
		return owners;
	}

	clear(): void {
		this.last.clear();
		this.lastGroups.clear();
	}
}

export interface OwnedUsage {
	app: ResourceUsage;
	/** By task short id. */
	tasks: Map<string, ResourceUsage>;
	unknownPids: number[];
	outsidePids: number[];
}

export function usageByOwner(owners: ReadonlyMap<number, ProcessOwner>, resources: ReadonlyMap<number, ResourceUsage>): OwnedUsage {
	const usage: OwnedUsage = { app: { cpu: 0, rss: 0 }, tasks: new Map(), unknownPids: [], outsidePids: [] };
	for (const [pid, owner] of owners) {
		const own = resources.get(pid);
		if (!own) continue;
		if (owner.kind === "unknown") usage.unknownPids.push(pid);
		else if (owner.kind === "outside") usage.outsidePids.push(pid);
		else {
			const sum = owner.kind === "app" ? usage.app : (usage.tasks.get(owner.shortId) ?? { cpu: 0, rss: 0 });
			sum.cpu += own.cpu;
			sum.rss += own.rss;
			if (owner.kind === "task") usage.tasks.set(owner.shortId, sum);
		}
	}
	return usage;
}
