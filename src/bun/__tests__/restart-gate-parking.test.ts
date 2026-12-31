/**
 * A restart a person asked for against chats at work, on a synthetic clock with the host's real heartbeat reading.
 * A chat is its loop only: a model request, then a tool batch that completes `everyMs` later and asks the gate to pause.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../data", () => ({ getProject: vi.fn(), addTaskFocusMs: vi.fn() }));
vi.mock("../user-activity", () => ({ getUserIdleSeconds: vi.fn() }));

import { msUntilClientsQuiet, pagesHoldingDrafts, recordClientBeat, resetClientBeats } from "../focus-tracker";
import { CommandDesk } from "../harness/command-desk";
import type { CommandEnd } from "../harness/command-process";
import { COMMAND_UPDATE_WAIT_MS, type Lease, PARK_LIMIT_MS, PARK_REST_MS, RESTART_TYPING_QUIET_MS, RestartGate } from "../restart-gate";
import type { RestartSource } from "../../shared/restart-wait";

const MIN = 60_000;
let pages: Map<string, { typedAt: number | null; draft: boolean }>;

function beat(id: string): void {
	const page = pages.get(id)!;
	const now = Date.now();
	recordClientBeat({ clientId: id, visible: true, desktop: true, focused: true, inputIdleMs: 0, typingIdleMs: page.typedAt === null ? null : now - page.typedAt, unsavedInput: page.draft }, now);
}

function act(id: string, draft = pages.get(id)?.draft ?? false): void {
	pages.set(id, { typedAt: Date.now(), draft });
	beat(id);
}

/** Time passes; every page beats each 2 s and "desk" is clicked every `clickMs`. */
async function wait(ms: number, clickMs = 0): Promise<void> {
	for (let at = 1_000; at <= ms; at += 1_000) {
		await vi.advanceTimersByTimeAsync(1_000);
		if (clickMs && at % clickMs === 0) act("desk");
		if (at % 2_000 === 0) for (const id of pages.keys()) beat(id);
	}
}

function hostGate(): RestartGate {
	return new RestartGate({
		now: () => Date.now(),
		stuckMs: 60 * MIN,
		untilQuiet: (now, since, by) => msUntilClientsQuiet(RESTART_TYPING_QUIET_MS, now, since, by),
		draftsHeld: pagesHoldingDrafts,
	});
}

function chat(gate: RestartGate, key: string, everyMs: number) {
	const it = { requests: 0, batches: 0, thaws: 0, commits: 0, parkedAt: null as number | null };
	let lease: Lease = gate.admitTurn(key)!;
	const request = () => {
		it.requests++;
		setTimeout(() => {
			it.batches++;
			const paused = gate.pauseBatch(lease, () => void it.commits++, () => {
				it.thaws++;
				it.parkedAt = null;
				lease = gate.hold(key);
				request();
			});
			if (paused) it.parkedAt = Date.now();
			else request();
		}, everyMs);
	};
	request();
	return it;
}

const restarted = () => vi.fn(async () => ({ restarting: true }));

beforeEach(() => {
	vi.useFakeTimers({ now: 1_000_000 });
	resetClientBeats();
	pages = new Map();
	act("desk");
	act("other");
});

afterEach(() => vi.useRealTimers());

/** Two chats at 20 s and 45 s boundaries, a click every 25 s and a draft forgotten in the other window. */
async function busyDesk(source: RestartSource) {
	const gate = hostGate();
	const start = Date.now();
	const fast = chat(gate, "harness:p1:t1", 20_000);
	const slow = chat(gate, "harness:p2:t2", 45_000);
	act("other", true);
	const perform = restarted();
	expect(gate.requestRestart({ source, perform })).toEqual({ state: "deferred", working: 2 });
	return { gate, start, fast, slow, perform };
}

describe("a restart a person asked for pauses the agents and waits for the person", () => {
	it.each(["update"] as const)("%s: each chat stops at its first batch; clicks and a forgotten draft hold only the restart", async (source) => {
		const { gate, start, fast, slow, perform } = await busyDesk(source);
		await wait(45_000, 25_000);
		expect([fast.parkedAt! - start, slow.parkedAt! - start]).toEqual([20_000, 45_000]);

		await wait(15 * MIN, 25_000);
		expect(fast).toMatchObject({ requests: 1, batches: 1, thaws: 0, commits: 0 });
		expect(slow).toMatchObject({ requests: 1, batches: 1, thaws: 0, commits: 0 });
		expect(perform).not.toHaveBeenCalled();
		expect(gate.state()).toMatchObject({ phase: "waiting", working: 0, typing: true });

		await wait(RESTART_TYPING_QUIET_MS + 2_000);
		expect(gate.state()).toMatchObject({ typing: false, drafts: 1 });
		await wait(10 * MIN);
		expect(perform).not.toHaveBeenCalled();

		act("other", false);
		await wait(RESTART_TYPING_QUIET_MS - 2_000);
		expect(perform).not.toHaveBeenCalled();
		await wait(4_000);
		expect(perform).toHaveBeenCalledOnce();
		expect(gate.isSealed()).toBe(true);
		await wait(5 * MIN);
		for (const each of [fast, slow]) expect(each).toMatchObject({ requests: 1, batches: 1, thaws: 0, commits: 1 });
	});

	it("cancel lets each chat go on once, from where it stopped", async () => {
		const { gate, fast, slow, perform } = await busyDesk("update");
		await wait(MIN, 25_000);
		expect(gate.cancel()).toBe(true);
		expect(gate.cancel()).toBe(false);
		for (const each of [fast, slow]) expect(each).toMatchObject({ requests: 2, batches: 1, thaws: 1, commits: 0 });
		await wait(10 * MIN, 25_000);
		for (const each of [fast, slow]) expect(each.thaws).toBe(1);
		expect(fast.batches).toBeGreaterThan(20);
		expect(perform).not.toHaveBeenCalled();
	});

	it("a failed update lets each chat go on once and keeps none paused", async () => {
		const gate = hostGate();
		const fast = chat(gate, "harness:p1:t1", 20_000);
		const slow = chat(gate, "harness:p2:t2", 45_000);
		const perform = vi.fn(async () => { throw new Error("swap failed"); });
		gate.requestRestart({ source: "update", perform });
		await wait(5_000);
		act("desk");
		await wait(45_000);
		expect(perform).toHaveBeenCalledOnce();
		expect(gate.state()).toMatchObject({ phase: "idle", working: 2, failure: { message: "swap failed" } });
		for (const each of [fast, slow]) expect(each).toMatchObject({ thaws: 1, commits: 1, requests: 2 });
		await wait(5 * MIN);
		for (const each of [fast, slow]) expect(each.thaws).toBe(1);
		expect(perform).toHaveBeenCalledOnce();
	});
});


describe("an automatic update waits for background commands, ten minutes at most", () => {
	let dir: string;
	beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "dev3-update-wait-"))));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	/** One chat works through 20 s batches while a command of another one runs. Without `source` nothing has asked for a restart yet. */
	async function building(source: RestartSource | null = "update-auto") {
		const gate = hostGate();
		const ends = new Map<string, (end: CommandEnd) => void>();
		const stop = vi.fn();
		const desk = new CommandDesk({ now: () => Date.now(), runner: { start: async (spec, onEnd) => void ends.set(spec.command, onEnd), stop, read: async () => null, check: async () => ({ quietMs: null }), detach: (_, moved) => moved({ text: "", bytes: 0, dropped: 0 }) }, holdMs: 0, serviceHoldMs: 0 });
		gate.subscribe(() => desk.restartChanged(gate.commandMode(), (id) => gate.cutsCommand(id)));
		const start = (command: string, service = false, restartable = false) => desk.run(
			{ projectId: "p2", owner: { projectId: "p", taskId: "t", chatId: null }, key: "t2", dir, lease: () => gate.holdCommand("harness:p2:t2"), changed: () => {}, ended: async () => {} },
			"run", { action: "run", id: `id-${command}`, background: true, ...(service ? { service: true as const } : {}), ...(restartable ? { restartable: true as const } : {}), toolCallId: command, command, cwd: dir, env: {}, shell: { shell: "sh", args: [] }, feed: { channel: "c", unread: new Int32Array(1) } },
		);
		const end = (command: string) => ends.get(command)!({ cause: "exited", exitCode: 0, durationMs: 1, output: { text: "", bytes: 0, dropped: 0 } });
		await start("build");
		const works = chat(gate, "harness:p1:t1", 20_000);
		const perform = restarted();
		await wait(MIN);
		if (source) gate.requestRestart({ source, perform });
		return { gate, desk, start, end, stop, works, perform };
	}

	it("the other chat works on, a later command adds no time, and past the ten minutes it pauses and dev3 restarts", async () => {
		const { start, stop, works, perform } = await building();
		await wait(9 * MIN);
		await start("late");
		await wait(MIN - 2_000);
		expect(works).toMatchObject({ batches: 32, thaws: 0, parkedAt: null });
		expect(perform).not.toHaveBeenCalled();
		await wait(22_000);
		expect(works).toMatchObject({ thaws: 0, commits: 1 });
		expect(perform).toHaveBeenCalledOnce();
		expect(stop).not.toHaveBeenCalled();
	});

	it("restarts at the next batch once the commands end, and lets a paused chat go on when another starts", async () => {
		const { gate, start, end, works, perform } = await building();
		const other = gate.hold("harness:p3:t3");
		end("build");
		await wait(20_000);
		expect(works.parkedAt).not.toBeNull();
		await start("again");
		expect(works).toMatchObject({ thaws: 1, parkedAt: null });
		other.release();
		await wait(MIN);
		expect(perform).not.toHaveBeenCalled();
		end("again");
		await wait(21_000);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("under constant typing a command that never ends holds nobody past ten minutes: each chat pauses once and dev3 restarts once", async () => {
		const { gate, start, works, perform } = await building();
		const reopened = vi.fn();
		await wait(COMMAND_UPDATE_WAIT_MS, 25_000);
		gate.whenReopened("message", reopened);
		expect(gate.admitTurn("harness:p3:t3")).toBeNull();
		await start("late");
		await wait(8 * MIN, 25_000);
		expect(gate.state()).toMatchObject({ working: 0, typing: true, turnsWait: true, automatic: true, paused: [{ taskId: "t1" }] });
		expect(works.thaws).toBe(0);
		expect(perform).not.toHaveBeenCalled();
		await wait(RESTART_TYPING_QUIET_MS + 2_000);
		expect(perform).toHaveBeenCalledOnce();
		expect(works).toMatchObject({ thaws: 0, commits: 1 });
		expect(reopened).not.toHaveBeenCalled();
	});

	it("lets the agents work on after fifteen minutes, pauses them again only once nobody types, and a person can take it over", async () => {
		const { gate, end, works, perform } = await building();
		const reopened = vi.fn();
		await wait(COMMAND_UPDATE_WAIT_MS, 25_000);
		gate.whenReopened("message", reopened);
		await wait(PARK_LIMIT_MS + 2_000, 25_000);
		expect(works.thaws).toBe(1);
		expect(reopened).toHaveBeenCalledOnce();
		expect(gate.state()).toMatchObject({ gaveWay: "typing", turnsWait: false, paused: [] });
		await wait(PARK_REST_MS + 10 * MIN, 25_000);
		expect(works.thaws).toBe(1);
		expect(works.parkedAt).toBeNull();

		gate.requestRestart({ source: "update", perform: restarted() });
		// Theirs waits for the command that still runs, then pauses the agents.
		expect(gate.state()).toMatchObject({ automatic: false, gaveWay: null, turnsWait: false, commands: 1 });
		end("build");
		await wait(1_000);
		expect(gate.state()).toMatchObject({ turnsWait: true, commands: 0 });
		await wait(PARK_LIMIT_MS * 2, 25_000);
		expect(works.thaws).toBe(1);
		expect(works.parkedAt).not.toBeNull();
		await wait(RESTART_TYPING_QUIET_MS + 2_000);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("a person's restart waits for the command, lets the agents work, and one begun meanwhile holds it once and starts nothing new", async () => {
		const { gate, start, end, works, perform } = await building("update");
		await wait(40 * MIN);
		expect(works.batches).toBe(123);
		expect(gate.state()).toMatchObject({ commands: 1, turnsWait: false, automatic: false });
		await start("begun meanwhile");
		end("build");
		await wait(25_000);
		// The agents pause now, so no command can follow the one that is left.
		expect(works.parkedAt).not.toBeNull();
		expect(gate.admitTurn("harness:p3:t3")).toBeNull();
		expect(gate.state()).toMatchObject({ commands: 1, turnsWait: true });
		expect(perform).not.toHaveBeenCalled();
		end("begun meanwhile");
		await wait(RESTART_TYPING_QUIET_MS + MIN);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("Restart Now cuts off only the commands it named, and a service holds nothing", async () => {
		const { gate, desk, start, end, perform } = await building(null);
		await start("server", true);
		await start("wait", false, true);
		await start("unseen");
		expect(desk.restartCommands()).toMatchObject({ commands: [{ id: "id-build" }, { id: "id-unseen" }], services: [] });
		gate.requestRestart({ source: "update", perform, cutCommands: ["id-build"] });
		await wait(5 * MIN);
		expect(gate.state()).toMatchObject({ commands: 1, turnsWait: true });
		expect(perform).not.toHaveBeenCalled();
		end("unseen");
		await wait(RESTART_TYPING_QUIET_MS + MIN);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("a wait for commands can be cancelled, turned into Restart Now, and never outlasts a logout", async () => {
		const { gate, end, works, perform } = await building("update");
		await wait(MIN);
		expect(gate.cancel()).toBe(true);
		end("build");
		await wait(5 * MIN);
		expect(perform).not.toHaveBeenCalled();
		expect(works.parkedAt).toBeNull();

		const again = await building("quit");
		again.gate.requestRestart({ source: "quit", perform: again.perform, cutCommands: "all" });
		await wait(25_000);
		expect(again.perform).toHaveBeenCalledOnce();
	});
});
