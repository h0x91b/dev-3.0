import { describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => [] as [string, Record<string, unknown>][]);
vi.mock("../../logger", () => ({ createLogger: () => ({ info: (message: string, facts: Record<string, unknown>) => logged.push([message, facts]) }) }));

import type { HarnessAccountWorker } from "../account-worker";
import { HarnessWorkerPool } from "../worker-pool";
import { OWN_AGENT_NAME } from "../../../shared/own-agent-name";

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
	it("logs each start with how many workers live, never the account's own id", () => {
		logged.length = 0;
		const { run } = world(2);
		for (const chat of ["one", "two", "three"]) run("someone@example.com", chat);
		expect(logged).toEqual([1, 2].map((workers) => [`Started a ${OWN_AGENT_NAME} worker`, { account: expect.stringMatching(/^[0-9a-f]{8}$/), workers, maximum: 2 }]));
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

	describe("at the maximum", () => {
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
	});
});
