import { describe, expect, it } from "vitest";
import type { ProcessFacts } from "../process-facts";
import { type OwnerInput, ProcessOwners, usageByOwner } from "../process-owners";

const RENDER = "aaaaaaaa";
const TESTS = "bbbbbbbb";
const LAUNCHER = 10, APP = 11, TMUX = 20;

interface Row { pid: number; parent: number; cpu: number; cmd: string; env?: string; group?: number; responsible?: number; cwd?: string }

function input(rows: Row[], rest: Partial<OwnerInput> = {}): OwnerInput {
	const tree = new Map<number, number[]>();
	for (const { pid, parent } of rows) tree.set(parent, [...(tree.get(parent) ?? []), pid]);
	const row = (pid: number) => rows.find((each) => each.pid === pid);
	const facts: ProcessFacts = {
		taskEnv: (pid) => row(pid)?.env ?? null,
		group: (pid) => row(pid)?.group ?? pid,
		cwd: (pid) => row(pid)?.cwd ?? null,
		responsible: (pid) => row(pid)?.responsible ?? null,
		threads: () => [],
		counters: () => null,
	};
	return {
		table: { tree, cmdlines: new Map(rows.map(({ pid, cmd }) => [pid, cmd])), resources: new Map(rows.map(({ pid, cpu }) => [pid, { cpu, rss: 1 }])) },
		appPid: APP, panes: new Map(), terminalServers: new Set(), started: new Map(), engine: new Set(), facts,
		isKnownTask: (id) => id === RENDER || id === TESTS,
		...rest,
	};
}

const app: Row[] = [
	{ pid: LAUNCHER, parent: 1, cpu: 0, cmd: "/Applications/dev-3.0.app/Contents/MacOS/launcher", responsible: LAUNCHER },
	{ pid: APP, parent: LAUNCHER, cpu: 11, cmd: "./bun main.js", group: LAUNCHER, responsible: LAUNCHER },
	{ pid: 12, parent: APP, cpu: 1, cmd: "git status", group: LAUNCHER, responsible: LAUNCHER },
	{ pid: 13, parent: 1, cpu: 16, cmd: "/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/x", responsible: LAUNCHER },
	{ pid: 14, parent: 1, cpu: 0, cmd: "/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.Networking.xpc/Contents/MacOS/x", responsible: LAUNCHER },
];

describe("process owners", () => {
	it("counts the engine's own process as dev3's, and what it starts as the task's", () => {
		const rows: Row[] = [...app, { pid: 50, parent: APP, cpu: 7, cmd: "dev3-harness harness-process.js" }, { pid: 51, parent: 50, cpu: 40, cmd: "/bin/bash -c build" }];
		const table = input(rows, { engine: new Set([50]), started: new Map([[12, null], [51, `${RENDER}-1`]]) });
		const usage = usageByOwner(new ProcessOwners().attribute(table), table.table.resources);
		expect(usage.app.cpu).toBe(11 + 1 + 16 + 7);
		expect(usage.tasks.get(RENDER)?.cpu).toBe(40);
	});

	it("charges a task's work to the task, never to the app, also once it is detached", () => {
		const owners = new ProcessOwners();
		const command: Row[] = [
			// The shell's environment is not readable on macOS; dev3 noted whose it is when it started it.
			{ pid: 100, parent: APP, cpu: 1, cmd: "/bin/bash -c render", responsible: LAUNCHER },
			{ pid: 101, parent: 100, cpu: 900, cmd: "/opt/chrome --headless", group: 101, responsible: LAUNCHER },
		];
		const detached: Row[] = [
			{ pid: 200, parent: 1, cpu: 50, cmd: "/cache/webkit-1/Playwright.app/Contents/MacOS/Playwright", env: `${TESTS}-1`, responsible: LAUNCHER },
			{ pid: 201, parent: 1, cpu: 70, cmd: "/cache/webkit-1/com.apple.WebKit.WebContent.xpc/Contents/MacOS/x", responsible: LAUNCHER },
		];
		const terminal: Row[] = [
			// The server keeps the environment of whichever task started it first.
			{ pid: TMUX, parent: 1, cpu: 2, cmd: "tmux -L dev3", env: `${RENDER}-1` },
			{ pid: 300, parent: TMUX, cpu: 30, cmd: "bun test" },
		];
		const known = { started: new Map([[12, null], [100, `${RENDER}-1`]]), panes: new Map([[300, TESTS]]), terminalServers: new Set([TMUX]) };
		const first = input([...app, ...command, ...detached, ...terminal], known);
		const usage = usageByOwner(owners.attribute(first), first.table.resources);
		expect(usage.app.cpu).toBe(11 + 1 + 16 + 2);
		expect(usage.tasks.get(RENDER)?.cpu).toBe(901);
		expect(usage.tasks.get(TESTS)?.cpu).toBe(50 + 70 + 30);
		expect([...usage.unknownPids, ...usage.outsidePids]).toEqual([]);

		// The shell has ended and its browser lives on under launchd.
		const later = input([...app, { ...command[1], parent: 1 }], { started: new Map([[12, null]]) });
		expect(owners.attribute(later).get(101)).toEqual({ kind: "task", shortId: RENDER });
	});

	it("charges a process it cannot place to nobody", () => {
		const rows: Row[] = [
			...app,
			{ pid: 100, parent: APP, cpu: 5, cmd: "mystery", responsible: LAUNCHER },
			{ pid: 101, parent: 1, cpu: 5, cmd: "ssh: mux", env: "cccccccc-1", responsible: LAUNCHER },
			// Two tasks run this browser, so its page belongs to either.
			{ pid: 200, parent: 1, cpu: 0, cmd: "/cache/webkit-1/Playwright.app/x", env: `${RENDER}-1` },
			{ pid: 201, parent: 1, cpu: 0, cmd: "/cache/webkit-1/Playwright.app/x", env: `${TESTS}-1` },
			{ pid: 202, parent: 1, cpu: 9, cmd: "/cache/webkit-1/com.apple.WebKit.WebContent.xpc/x", responsible: LAUNCHER },
			{ pid: 400, parent: 1, cpu: 40, cmd: "/Applications/Drive.app/x" },
		];
		const given = input(rows, { started: new Map([[12, null], [999, `${RENDER}-1`]]) });
		const usage = usageByOwner(new ProcessOwners().attribute(given), given.table.resources);
		expect(usage.unknownPids.sort()).toEqual([100, 101, 202]);
		expect(usage.outsidePids).toEqual([400]);
		expect([...usage.tasks.values()].reduce((sum, { cpu }) => sum + cpu, 0)).toBe(0);
	});
});
