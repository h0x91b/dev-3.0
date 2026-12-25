import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The at-most-once ledger on its own: what it guarantees (one delivery id, one
// execution, while the record survives) and what it refuses to pretend (global
// dedup after eviction, expiry, or a replacement process).
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { PaneInputLedger, type PaneInputExecution, type PaneInputLedgerOptions } from "../pane-input-ledger";
import { type PaneIncarnation, type PaneInputOutcome, type PaneInputProgram } from "../../shared/pane-input";

const TASK_ID = "ef0ea197-8cac-4134-99dc-1566191ccca7";

/** A native pin, with only the fields a case wants changed. */
function incarnation(over: Partial<Extract<PaneIncarnation, { backend: "native" }>> = {}): PaneIncarnation {
	return {
		backend: "native",
		taskId: TASK_ID,
		paneId: "pane-2",
		sessionId: "s",
		host: { pid: 1, startSignature: "host-sig" },
		shell: { pid: 2, startSignature: "shell-sig" },
		...over,
	};
}

function program(overrides: Partial<PaneInputProgram> = {}): PaneInputProgram {
	return {
		deliveryId: "d1",
		attempt: 1,
		incarnation: incarnation(),
		stages: [{ steps: [{ kind: "text", text: "hello" }] }],
		...overrides,
	};
}

function delivered(p: PaneInputProgram, acceptedThrough = 1): PaneInputOutcome {
	return { deliveryId: p.deliveryId, backend: "tmux", paneId: p.incarnation.paneId, status: "delivered", acceptedThrough };
}

/** Let the ledger's pane queue hop its microtasks — execution is deliberately deferred. */
function tick(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const MAX_RECORDS = 64;
const RETENTION_MS = 60_000;

/** A fresh ledger per case: nothing here can reach the production one. */
let ledger: PaneInputLedger;
let clock = 0;
const now = (): number => clock;

function makeLedger(opts: PaneInputLedgerOptions = {}): PaneInputLedger {
	return new PaneInputLedger({ now, retentionMs: RETENTION_MS, maxRecords: MAX_RECORDS, ...opts });
}

/** Shorthand so each case reads like the old free function. */
const run = (
	program: PaneInputProgram,
	execute: (execution: PaneInputExecution) => Promise<PaneInputOutcome>,
): Promise<PaneInputOutcome> => ledger.run(program, execute);

beforeEach(() => {
	clock = 1_000;
	ledger = makeLedger();
});
afterEach(() => vi.useRealTimers());

describe("one delivery id runs at most once while the record survives", () => {
	it("executes a first attempt, stamps the executor incarnation, and replays it instead of writing again", async () => {
		const execute = vi.fn(async () => delivered(program()));
		const first = await run(program(), execute);
		expect(execute).toHaveBeenCalledTimes(1);
		expect(first).toMatchObject({ status: "delivered", executor: ledger.incarnation });
		const second = await run(program(), execute);
		expect(execute).toHaveBeenCalledTimes(1);
		expect(second).toEqual(first);
	});

	it("lets an in-flight duplicate join the original instead of guessing", async () => {
		const gate = deferred<PaneInputOutcome>();
		const execute = vi.fn(() => gate.promise);
		const first = run(program(), execute);
		const duplicate = run(program(), execute);
		gate.resolve(delivered(program()));
		const [a, b] = await Promise.all([first, duplicate]);
		expect(execute).toHaveBeenCalledTimes(1);
		expect(b).toEqual(a);
	});
});

describe("a reused id with a different payload is refused, never executed", () => {
	it("rejects different text under the same delivery id", async () => {
		const execute = vi.fn(async () => delivered(program()));
		await run(program(), execute);
		const outcome = await run(
			program({ stages: [{ steps: [{ kind: "text", text: "something else" }] }] }),
			execute,
		);
		expect(execute).toHaveBeenCalledTimes(1);
		expect(outcome).toMatchObject({ status: "not-started", reason: "duplicate-mismatch", retryableAsNewDelivery: false });
	});
});

describe("the guarantee is scoped, and says so when the record is gone", () => {
	it("answers indeterminate for a resend with no record, rather than re-running it", async () => {
		const execute = vi.fn(async () => delivered(program()));
		const outcome = await run(program({ attempt: 2 }), execute);
		expect(execute).not.toHaveBeenCalled();
		expect(outcome).toMatchObject({
			status: "indeterminate",
			reason: "owner-process-replaced",
			possiblyAcceptedThrough: 1,
			executor: ledger.incarnation,
		});
	});

	it("treats a resend after the owning process was replaced as unknown, not as new", async () => {
		const execute = vi.fn(async () => delivered(program()));
		await run(program(), execute);
		// A replacement process starts with an empty ledger — same observable state.
		ledger = makeLedger();
		const outcome = await run(program({ attempt: 2 }), execute);
		expect(execute).toHaveBeenCalledTimes(1);
		expect(outcome).toMatchObject({ status: "indeterminate", reason: "owner-process-replaced" });
	});
});

describe("admission is bounded, in-flight entries included", () => {
	it(`refuses the ${MAX_RECORDS + 1}th concurrent delivery instead of forgetting one`, async () => {
		const gate = deferred<PaneInputOutcome>();
		const held: Promise<PaneInputOutcome>[] = [];
		for (let i = 0; i < MAX_RECORDS; i += 1) {
			held.push(
				run(
					program({ deliveryId: `d${i}`, incarnation: incarnation({ paneId: `pane-${i}`, sessionId: `s${i}` }) }),
					() => gate.promise,
				),
			);
		}
		const execute = vi.fn(async () => delivered(program({ deliveryId: "overflow" })));
		const refused = await run(program({ deliveryId: "overflow" }), execute);

		expect(execute).not.toHaveBeenCalled();
		expect(refused).toMatchObject({ status: "not-started", reason: "executor-saturated", retryableAsNewDelivery: true });

		gate.resolve(delivered(program()));
		await Promise.all(held);
	});
});

describe("an aborted executor must confirm it stopped before anything else runs", () => {
	beforeEach(() => {
		ledger = makeLedger({ graceMs: 20, confirmMs: 20 });
	});

	it("releases the pane only after the executor confirms the backend stopped", async () => {
		const order: string[] = [];
		let seenAbort = false;
		const first = run(program({ deliveryId: "aborting", deadlineMs: 30 }), async (execution) => {
			order.push("first:start");
			await new Promise<void>((resolve) => execution.signal.addEventListener("abort", () => resolve(), { once: true }));
			seenAbort = true;
			// Confirmed stop: only now may a successor touch this pane.
			await new Promise((resolve) => setTimeout(resolve, 5));
			order.push("first:stopped");
			return delivered(program({ deliveryId: "aborting" }));
		});
		const second = run(program({ deliveryId: "after" }), async () => {
			order.push("second:start");
			return delivered(program({ deliveryId: "after" }));
		});

		await Promise.all([first, second]);
		expect(seenAbort).toBe(true);
		expect(order).toEqual(["first:start", "first:stopped", "second:start"]);
	});

	// An executor that never confirms may still be writing, so the incarnation is closed
	// rather than handed to a successor.
	it("quarantines the pane incarnation when the stop is never confirmed", async () => {
		const wedged = program({ deliveryId: "wedged", deadlineMs: 30 });
		const outcome = await run(wedged, () => new Promise<PaneInputOutcome>(() => undefined));

		expect(outcome).toMatchObject({
			status: "indeterminate",
			reason: "backend-failure",
			executor: ledger.incarnation,
		});
		if (outcome.status !== "indeterminate") return;
		expect(outcome.detail).toContain("did not confirm its backend stopped");
	});

	// The one thing a released queue must never allow: the old executor waking up later
	// and writing while a successor is running.
	it("never lets a late executor overlap a successor", async () => {
		const writes: string[] = [];
		const late = program({ deliveryId: "late", deadlineMs: 30 });
		await run(late, async () => {
			await new Promise((resolve) => setTimeout(resolve, 200));
			writes.push("late");
			return delivered(late);
		});
		// Quarantined, so nothing else was admitted for this incarnation at all.
		const blocked = vi.fn(async () => {
			writes.push("successor");
			return delivered(program({ deliveryId: "blocked" }));
		});
		await run(program({ deliveryId: "blocked" }), blocked);
		await new Promise((resolve) => setTimeout(resolve, 250));

		expect(blocked).not.toHaveBeenCalled();
		expect(writes).toEqual(["late"]);
	});

	it("settles a rejected executor, so a thrown program cannot saturate the ledger", async () => {
		for (let i = 0; i < MAX_RECORDS; i += 1) {
			const boom = run(
				program({ deliveryId: `boom${i}`, incarnation: incarnation({ paneId: `pane-${i}`, sessionId: `s${i}` }) }),
				async () => {
					throw new Error("executor exploded");
				},
			);
			await expect(boom).rejects.toThrow("executor exploded");
		}
		const execute = vi.fn(async () => delivered(program({ deliveryId: "after" })));
		const outcome = await run(program({ deliveryId: "after" }), execute);
		expect(execute).toHaveBeenCalledTimes(1);
		expect(outcome.status).toBe("delivered");
	});
});

describe("programs for one pane are serialized", () => {
	it("never overlaps two programs targeting the same pane", async () => {
		const order: string[] = [];
		const firstGate = deferred<PaneInputOutcome>();
		const first = run(program({ deliveryId: "a" }), () => {
			order.push("a:start");
			return firstGate.promise;
		});
		const second = run(program({ deliveryId: "b" }), async () => {
			order.push("b:start");
			return delivered(program({ deliveryId: "b" }));
		});

		await tick();
		expect(order).toEqual(["a:start"]);

		firstGate.resolve(delivered(program({ deliveryId: "a" })));
		await Promise.all([first, second]);
		expect(order).toEqual(["a:start", "b:start"]);
	});
});
