/**
 * What the main thread was doing, for the stall line in `loop-monitor.ts`. Names are constants from the code and
 * the rest is durations: never pass a path, a title, a project name or an argument. Imports nothing, because the
 * logger and the spawn wrapper use it. See decisions/2026/12/25/stall-stacks-from-a-watchdog-thread.md.
 */

export interface Crumb {
	name: string;
	/** Blocking work: total time in the stall. A job: how long its longest run had been going. */
	ms: number;
	/** Left out when it is 1. */
	count?: number;
}

export interface StallCrumbs {
	/** Synchronous work that held the thread. Parts of it can nest, so the sum may exceed the stall. */
	blocking?: Crumb[];
	/** Asynchronous jobs open at some point of the stall. They overlap it; that alone does not make them its cause. */
	inFlight?: Crumb[];
	/** Requests answered since the last tick, newest first: what they did after their first `await`, and packing the answer, has no crumb. */
	answered?: string[];
}

const MAX_CRUMBS = 8;
/** Shorter blocking work explains no stall. */
const MIN_BLOCKING_MS = 5;

const blocked = new Map<string, { ms: number; count: number }>();
const running = new Set<{ name: string; startedAt: number }>();
const finished = new Map<string, { ms: number; count: number }>();
const answered = new Set<string>();

/** Times synchronous work on this thread. */
export function traceBlocking<T>(name: string, work: () => T): T {
	const startedAt = performance.now();
	try {
		return work();
	} finally {
		const ms = performance.now() - startedAt;
		const seen = blocked.get(name);
		if (seen) {
			seen.ms += ms;
			seen.count++;
		} else blocked.set(name, { ms, count: 1 });
	}
}

/** One request from a window or the CLI. `name` holds the method a handler exists for, never what the caller sent. */
export function traceRequest<T>(name: string, answer: () => T): T {
	const note = () => {
		answered.delete(name);
		answered.add(name);
	};
	let result: T;
	try {
		result = traceBlocking(name, answer);
	} catch (error) {
		note();
		throw error;
	}
	if (result instanceof Promise) return result.finally(note) as T;
	note();
	return result;
}

/** Keeps an asynchronous job in the list of what is in flight until it settles. */
export async function traceJob<T>(name: string, job: () => Promise<T>): Promise<T> {
	const entry = { name, startedAt: performance.now() };
	running.add(entry);
	try {
		return await job();
	} finally {
		running.delete(entry);
		addJob(finished, name, performance.now() - entry.startedAt);
	}
}

function addJob(jobs: Map<string, { ms: number; count: number }>, name: string, ms: number): void {
	const seen = jobs.get(name);
	jobs.set(name, { ms: Math.max(ms, seen?.ms ?? 0), count: (seen?.count ?? 0) + 1 });
}

function longestFirst(entries: ReadonlyMap<string, { ms: number; count: number }>, minMs: number): Crumb[] | undefined {
	const crumbs = [...entries]
		.filter(([, { ms }]) => ms >= minMs)
		.sort((a, b) => b[1].ms - a[1].ms)
		.slice(0, MAX_CRUMBS)
		.map(([name, { ms, count }]) => ({ name, ms: Math.round(ms), ...(count > 1 ? { count } : {}) }));
	return crumbs.length > 0 ? crumbs : undefined;
}

/** Everything since the last {@link forgetCrumbs}, plus the jobs still open. */
export function stallCrumbs(): StallCrumbs {
	const now = performance.now();
	const jobs = new Map(finished);
	for (const { name, startedAt } of running) addJob(jobs, name, now - startedAt);
	return {
		blocking: longestFirst(blocked, MIN_BLOCKING_MS), inFlight: longestFirst(jobs, 0),
		...(answered.size > 0 ? { answered: [...answered].reverse().slice(0, MAX_CRUMBS) } : {}),
	};
}

/** Called on every tick of the loop monitor, so a crumb lives a quarter of a second in a healthy app. */
export function forgetCrumbs(): void {
	blocked.clear();
	finished.clear();
	answered.clear();
}

const KNOWN_PROGRAMS = new Set(["bash", "bun", "claude", "codex", "cp", "gh", "git", "launchctl", "log", "lsof", "mkdir", "osascript", "pgrep", "ps", "rm", "sh", "sysctl", "test", "tmux", "which", "zsh"]);

/** `git status`, `tmux`, or `other`: a program may be the user's own, and its arguments are never named. */
export function programCrumb(cmd: readonly string[]): string {
	const program = cmd[0]?.split(/[\\/]/).pop()?.replace(/\.exe$/i, "") ?? "";
	if (!KNOWN_PROGRAMS.has(program)) return "other";
	if (program !== "git") return program;
	let at = 1;
	while (cmd[at]?.startsWith("-")) at += cmd[at] === "-C" || cmd[at] === "-c" ? 2 : 1;
	const verb = cmd[at] ?? "";
	return GIT_VERBS.has(verb) ? `git ${verb}` : "git";
}

const GIT_VERBS = new Set(["add", "branch", "cat-file", "checkout", "commit", "config", "diff", "fetch", "for-each-ref", "log", "ls-files", "ls-remote", "merge", "merge-base", "merge-tree", "push", "rebase", "reset", "rev-list", "rev-parse", "show", "show-ref", "stash", "status", "symbolic-ref", "update-ref", "worktree"]);
