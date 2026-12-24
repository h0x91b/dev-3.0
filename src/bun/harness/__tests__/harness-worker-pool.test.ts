import { describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => [] as [string, Record<string, unknown>][]);
vi.mock("../../logger", () => ({ createLogger: () => ({ info: (message: string, facts: Record<string, unknown>) => logged.push([message, facts]) }) }));

import type { HarnessAccountWorker } from "../account-worker";
import { CHATS_ON_WARM_WORKER, HarnessWorkerPool, MAX_HARNESS_WORKERS } from "../worker-pool";

/** A worker as the pool sees it, with its turns started and ended by hand. */
class FakeWorker {
	readonly turns: string[] = [];
	readonly held: string[] = [];
	notResponding = false;
	isAlive = true;
	retiring = false;
	busyOtherwise = false;
	private onWarm: (() => void) | null = null;
	constructor(readonly account: string, private readonly slow: boolean) {}
	get starting() { return this.onWarm !== null && this.isAlive; }
	get chatCount() { return new Set([...this.turns, ...this.held]).size; }
	warmUp(done: () => void) { if (this.slow) this.onWarm = done; }
	/** Its pi is loaded. */
	warm() {
		const done = this.onWarm;
		this.onWarm = null;
		done?.();
	}
	get load() { return this.turns.length + this.held.length; }
	get idle() { return this.load === 0 && !this.busyOtherwise; }
	serves(chat: string) { return this.turns.includes(chat) || this.held.includes(chat); }
	hold(chat: string) { this.held.push(chat); }
	start(chat: string) { this.held.splice(this.held.indexOf(chat), 1); this.turns.push(chat); }
	end(chat: string) {
		this.turns.splice(this.turns.indexOf(chat), 1);
		if (this.retiring && this.idle) this.isAlive = false;
	}
	retire() {
		this.retiring = true;
		if (this.idle) this.isAlive = false;
	}
	async terminate() { this.isAlive = false; }
}

/** `slow`: a worker stays cold until its `warm()`. */
function world(max?: number, { slow = false, starting }: { slow?: boolean; starting?: number } = {}) {
	const pool = new HarnessWorkerPool(max, starting);
	const spawned: FakeWorker[] = [];
	const pick = (account: string, chat?: string, { extensionSet = "", config = "" } = {}) =>
		pool.place({ accountId: account, extensionSet, config }, chat, () => {
			const worker = new FakeWorker(account, slow);
			spawned.push(worker);
			return worker as unknown as HarnessAccountWorker;
		}) as unknown as FakeWorker;
	/** A turn of `chat` that has started. */
	const run = (account: string, chat: string) => {
		const worker = pick(account, chat);
		worker.start(chat);
		return worker;
	};
	const of = (account: string) => spawned.filter((each) => each.isAlive && !each.retiring && each.account === account);
	return { pool, spawned, pick, run, of };
}

describe("the worker pool", () => {
	it("gives every running chat a worker of its own up to 32 in all, then spreads the rest evenly", () => {
		const { pool, spawned, run } = world();
		for (let i = 0; i < 250; i++) run("a", `chat-${i}`);
		expect(MAX_HARNESS_WORKERS).toBe(32);
		expect(pool.size).toBe(32);
		const loads = spawned.map((each) => each.load);
		expect([Math.min(...loads), Math.max(...loads)]).toEqual([7, 8]);
	});

	it("logs each start with how many workers live, never the account's own id", () => {
		logged.length = 0;
		const { run } = world(2);
		for (const chat of ["one", "two", "three"]) run("someone@example.com", chat);
		expect(logged).toEqual([1, 2].map((workers) => ["Started a dev3 Agent worker", { account: expect.stringMatching(/^[0-9a-f]{8}$/), workers, maximum: 2 }]));
	});

	it("counts a chat from the moment its worker is picked: a burst does not pile onto the first", () => {
		const { spawned, pick } = world();
		for (let i = 0; i < 5; i++) pick("a", `chat-${i}`);
		expect(spawned.map((each) => each.load)).toEqual([1, 1, 1, 1, 1]);
	});

	it("reuses an idle worker instead of starting one: the chat's own first, else the oldest", () => {
		const { spawned, run } = world();
		const [one, two] = [run("a", "one"), run("a", "two")];
		one.end("one");
		two.end("two");
		expect(run("a", "two")).toBe(two);
		two.end("two");
		expect(run("a", "new")).toBe(one);
		expect(spawned).toHaveLength(2);
	});

	it("sends a chat elsewhere when the worker it ran in is busier than another", () => {
		const { run } = world(2);
		const [one, two] = [run("a", "one"), run("a", "two")];
		one.end("one");
		expect(run("a", "other")).toBe(one);
		expect(run("a", "third")).toBe(one);
		// Both chats of `one` run; `two` has a single turn.
		expect(run("a", "one")).toBe(two);
	});

	it("keeps a chat and its subagents together, however busy their worker is", () => {
		const { spawned, run } = world();
		const parent = run("a", "chat");
		for (let i = 0; i < 6; i++) expect(run("a", "chat")).toBe(parent);
		parent.end("chat");
		// The parent's turn is over; its children still run there, so its next one joins them.
		expect(run("a", "chat")).toBe(parent);
		expect(spawned).toHaveLength(1);
	});

	it("lists models in any worker, without a new one while one lives", () => {
		const { spawned, pick, run } = world();
		const worker = run("a", "chat");
		expect(pick("a")).toBe(worker);
		expect(worker.load).toBe(1);
		expect(spawned).toHaveLength(1);
	});

	it("never shares a worker between accounts, extension sets or settings", () => {
		const { pick } = world(1);
		const plain = pick("a", "one");
		const extended = pick("a", "two", { extensionSet: "x@1" });
		const other = pick("b", "three");
		const rekeyed = pick("a", "four", { config: "new key" });
		expect(new Set([plain, extended, other, rekeyed]).size).toBe(4);
		expect(plain.retiring).toBe(true);
	});

	it("leaves a silent worker's turns to it and sends new ones elsewhere", () => {
		const { run } = world(1);
		const silent = run("a", "one");
		silent.notResponding = true;
		expect(run("a", "two")).not.toBe(silent);
		expect(silent).toMatchObject({ isAlive: true, turns: ["one"] });
	});

	describe("while workers load", () => {
		it("loads only a few at once, and shares them out evenly among the chats of a burst", () => {
			const { spawned, run } = world(32, { slow: true, starting: 4 });
			for (let i = 0; i < 20; i++) run("a", `chat-${i}`);
			expect(spawned.map((each) => each.load)).toEqual([5, 5, 5, 5]);
		});

		it("starts the next as one is warm, until every running chat could have its own", () => {
			const { pool, spawned, run } = world(32, { slow: true, starting: 4 });
			for (let i = 0; i < 10; i++) run("a", `chat-${i}`);
			for (let i = 0; i < spawned.length; i++) {
				spawned[i].warm();
				expect(spawned.filter((each) => each.starting).length).toBeLessThanOrEqual(4);
			}
			expect(pool.size).toBe(10);
			// A chat's next turn moves to one of the workers started meanwhile.
			spawned[0].end("chat-0");
			expect(run("a", "chat-0").load).toBe(1);
		});

		it("does not pass the maximum when it starts ahead", () => {
			const { pool, spawned, run } = world(6, { slow: true, starting: 4 });
			for (let i = 0; i < 100; i++) run("a", `chat-${i}`);
			for (let i = 0; i < spawned.length; i++) spawned[i].warm();
			expect(pool.size).toBe(6);
		});

		it("prefers a warm worker to a cold one that is as busy", () => {
			const { spawned, run } = world(32, { slow: true, starting: 2 });
			run("a", "one");
			run("a", "two");
			spawned[1].warm();
			run("a", "three");
			expect(spawned.map((each) => each.starting)).toEqual([true, false, true]);
			expect(run("a", "four")).toBe(spawned[1]);
		});

		it("fills a warm worker with a few chats before one more goes to a cold one", () => {
			const { spawned, run } = world(32, { slow: true, starting: 2 });
			run("a", "one");
			run("a", "two");
			spawned[0].warm();
			for (let i = 1; i < CHATS_ON_WARM_WORKER; i++) expect(run("a", `more-${i}`)).toBe(spawned[0]);
			expect(run("a", "last")).not.toBe(spawned[0]);
		});

		it("gives a chat its own worker when no other loads, however few chats the warm one has", () => {
			const { spawned, run } = world(32, { slow: true });
			run("a", "one");
			spawned[0].warm();
			expect(run("a", "two")).not.toBe(spawned[0]);
		});

		it("starts none for a chat's subagents: they stay with it", () => {
			const { pool, spawned, run } = world(32, { slow: true });
			for (let i = 0; i < 7; i++) run("a", "chat");
			spawned[0].warm();
			expect(pool.size).toBe(1);
		});

		it("does not hold back the first chat of another account", () => {
			const { run } = world(32, { slow: true, starting: 1 });
			expect(run("b", "two")).not.toBe(run("a", "one"));
		});

		it("lets the next one load when a loading worker dies", () => {
			const { spawned, run } = world(32, { slow: true, starting: 1 });
			run("a", "one");
			spawned[0].isAlive = false;
			expect(run("a", "two")).toBe(spawned[1]);
		});
	});

	describe("at the maximum", () => {
		it("takes an idle worker of another account", () => {
			const { pool, run, of } = world(4);
			const workers = ["1", "2", "3", "4"].map((chat) => run("a", chat));
			workers[2].end("3");
			run("b", "5");
			expect(workers.map((each) => each.isAlive)).toEqual([true, true, false, true]);
			expect([of("a").length, of("b").length, pool.size]).toEqual([3, 1, 4]);
		});

		it("goes over it rather than refuse or stop a turn, and comes back as turns end", () => {
			const { pool, run } = world(2);
			const [one, two] = [run("a", "one"), run("a", "two")];
			const late = run("b", "three");
			expect([one, two, late].map((each) => each.isAlive)).toEqual([true, true, true]);
			expect([pool.size, pool.surplus()]).toEqual([3, true]);
			const leaving = [one, two].find((each) => each.retiring) as FakeWorker;
			leaving.end(leaving.turns[0]);
			expect([pool.size, pool.surplus()]).toEqual([2, false]);
		});

		it("moves workers to the account whose chats are packed tighter, one at a time and never by ending a turn", () => {
			const { pool, spawned, run, of } = world(8);
			for (let i = 0; i < 16; i++) run("a", `a${i}`);
			for (let i = 0; i < 16; i++) run("b", `b${i}`);
			expect(spawned.filter((each) => each.retiring && each.isAlive)).toHaveLength(1);
			// Turns end and start again until both hold an even share.
			for (let round = 0; round < 40; round++) {
				for (const worker of [...spawned]) {
					const chat = worker.isAlive ? worker.turns[0] : undefined;
					if (!chat) continue;
					worker.end(chat);
					run(worker.account, chat);
				}
			}
			expect([of("a").length, of("b").length]).toEqual([4, 4]);
			expect(pool.size).toBe(8);
			expect(spawned.reduce((sum, each) => sum + each.turns.length, 0)).toBe(32);
			// Settled: more turns start no more workers.
			const before = spawned.length;
			for (const worker of [...of("a"), ...of("b")]) {
				const chat = worker.turns[0];
				worker.end(chat);
				run(worker.account, chat);
			}
			expect(spawned).toHaveLength(before);
		});

		it("does not end an idle worker that still answers a model list", () => {
			const { run } = world(1);
			const listing = run("a", "one");
			listing.end("one");
			listing.busyOtherwise = true;
			run("b", "two");
			expect(listing.isAlive).toBe(true);
		});
	});

	it("keeps the last worker past its idle time, and no other", () => {
		const { pool, run } = world();
		run("a", "one");
		expect(pool.keep()).toBe(true);
		run("a", "two");
		expect(pool.keep()).toBe(false);
	});
});
