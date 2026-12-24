import type { vi as Vi } from "vitest";

/**
 * `vi.waitFor` polls every 50 ms by default, so a condition that turns true one tick
 * later still costs 50 ms — 455 calls made that most of some files' run time. A
 * caller's own `interval` still wins. `decisions/2026/12/20/faster-vi-waitfor-polling.md`
 */
export const TEST_WAIT_FOR_INTERVAL_MS = 10;

/** Turns of the event loop to try before the first pause: most conditions need only work that is already queued. */
const TURNS_BEFORE_PAUSE = 50;
const realSetImmediate = globalThis.setImmediate;
const FILE_WORK = new Set(["FSReqPromise", "FSReqCallback", "CloseReq"]);

const nextTurn = () => new Promise<void>((resolve) => realSetImmediate(resolve));

let holds = 0;
export const clockHeld = () => holds > 0;

/** Lets work that is already queued run, while the automatic test clock stands still. */
export async function settle(work: () => Promise<void>): Promise<void> {
	holds++;
	try {
		await work();
	} finally {
		holds--;
	}
}

export async function turns(count: number): Promise<void> {
	for (let turn = 0; turn < count; turn++) await nextTurn();
}

/** Until no file call is pending for two turns in a row: one call often starts the next. */
export async function fileWorkDone(maxTurns = Infinity): Promise<void> {
	for (let quiet = 0, turn = 0; quiet < 2 && turn < maxTurns; turn++) {
		await nextTurn();
		quiet = process.getActiveResourcesInfo().some((name) => FILE_WORK.has(name)) ? 0 : quiet + 1;
	}
}

const WRAPPED = Symbol.for("dev3.fasterWaitFor");

/** Under fake timers vitest advances time by `interval` per check, so that also moves 10 ms per check. */
export function pollWaitForFaster(vi: typeof Vi): void {
	const original = vi.waitFor as typeof vi.waitFor & { [WRAPPED]?: true };
	if (original[WRAPPED]) return;
	const wrapped = (async (callback: () => unknown, options?: number | { timeout?: number; interval?: number }) => {
		let check = callback;
		for (let turn = 0; turn < TURNS_BEFORE_PAUSE; turn++) {
			try {
				const result = callback();
				if (typeof (result as PromiseLike<unknown> | null)?.then !== "function") {
					// What made it true may still be writing; the pause between checks used to cover that.
					if (turn > 0) await settle(() => fileWorkDone(TURNS_BEFORE_PAUSE));
					return result;
				}
				// An async check may take long, so vitest's own loop, which has the timeout, takes it over.
				let first: unknown = result;
				check = () => {
					const taken = first ?? callback();
					first = undefined;
					return taken;
				};
				break;
			} catch {
				await nextTurn();
			}
		}
		return original(
			check,
			typeof options === "number"
				? { timeout: options, interval: TEST_WAIT_FOR_INTERVAL_MS }
				: { interval: TEST_WAIT_FOR_INTERVAL_MS, ...options },
		);
	}) as typeof vi.waitFor & { [WRAPPED]?: true };
	wrapped[WRAPPED] = true;
	vi.waitFor = wrapped;
}
