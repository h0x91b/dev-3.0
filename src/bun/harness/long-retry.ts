/**
 * What happens once the short retries of a turn are used up on a failure that passes by itself: the turn ends, and dev3
 * tries again later, for as long as it takes. A wait is one line in the task's ledger and one entry in this process's
 * clock, so it holds no worker, lock or lease, and a restart only has to read it back.
 * Decision: `decisions/2026/12/24/long-retry-until-service-answers.md`.
 */
import { networkInterfaces } from "node:os";
import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";
import type { HarnessProviderFailure } from "../../shared/harness-provider-failure";
import { latestRun, type LedgerRecord, pendingApproval } from "./ledger";
import { pidAlive } from "./lock";
import { transientFailure } from "./retry";

const STEPS_MS = [30_000, 60_000, 120_000, 300_000];
/** Chats due at one moment start this far apart, plus as much again at random. */
export const SPREAD_MS = 400;
const TICK_MS = 5_000;
/** A tick this late means the computer slept. */
const SLEPT_MS = 20_000;

/** `attempt` counts from 1. `notBefore`: the provider named a time, which is never shortened. */
export function longRetryDue(attempt: number, now: number, notBefore = 0, random = Math.random()): number {
	const step = STEPS_MS[Math.min(Math.max(attempt, 1), STEPS_MS.length) - 1];
	return Math.max(now + step, notBefore) + Math.floor(step * 0.1 * random);
}

/** Whether the same request may well be answered later, with nobody changing anything. */
export function passesByItself(error: string, failure?: HarnessProviderFailure): boolean {
	// A limit with no time to come back at may be a used-up plan: the user decides.
	if (failure) return failure.kind === "renewal" || (failure.kind === "rate-limit" && failure.retryAt !== undefined);
	return transientFailure(error) && !/\b429\b|rate.?limit|too many requests/i.test(error);
}

export interface LongRetryPlan {
	runId: string;
	/** The number of the wait that comes next; 1 again once a try got any work done. */
	attempt: number;
	/** When the turn that goes on began: its messages are all newer. */
	origin: string;
	notBefore?: number;
	/** The subscription was spent: it goes on there after the reset, or on another one of the same provider. */
	limit?: true;
	/** It goes on once the user has signed in to AWS again, never by the clock. */
	afterSignIn?: true;
}

/** How the newest run goes on later, or null when it did not fail that way or holds nothing to go on from. */
export function longRetryPlan(records: readonly LedgerRecord[], messages: readonly HarnessTranscriptMessage[]): LongRetryPlan | null {
	const run = latestRun(records);
	if (!run || run.planned) return null;
	const { start, end } = run;
	if (end?.stoppedBy || run.marked("cancelled") || end?.outcome === "refused" || pendingApproval(records)) return null;
	const { longRetry } = start;
	const origin = longRetry?.origin ?? start.checkpoint?.origin ?? start.at;
	const since = (at: string) => messages.filter((message) => (message.role === "user" || message.role === "assistant") && Date.parse(message.at) >= Date.parse(at));
	// A `/compact` stores no message, and a message pi never stored waits in its own way (`unsent-prompt.ts`).
	if (since(origin).length === 0) return null;
	const worked = since(start.at).some((message) => message.role === "user" || (message.role === "assistant" && (!message.error || message.blocks.length > 0)));
	const errored = end?.outcome === "error" && !end.stopCause;
	const afterSignIn = errored && end.failure?.session === "aws-sso";
	// A key that is spent needs its owner: nobody knows when it is filled again.
	const limit = errored && end.failure?.kind === "usage-limit" && (start.payment === "subscription" || !!start.subscriptionOnly);
	const failed = errored && (afterSignIn || limit || passesByItself(end.error ?? "", end.failure));
	// A try that died with its worker or with dev3 before it did anything is one more failed try.
	const lost = longRetry && !worked && (end ? end.outcome === "interrupted" && (end.stopCause === "unresponsive-worker" || end.stopCause === "worker-stopped") : !pidAlive(start.pid));
	if (!failed && !lost) return null;
	const notBefore = Date.parse(end?.failure?.retryAt ?? "");
	return { runId: start.runId, origin, attempt: longRetry && !worked ? longRetry.attempt + 1 : 1, ...(notBefore ? { notBefore } : {}), ...(limit ? { limit } : {}), ...(afterSignIn ? { afterSignIn } : {}) };
}

/** This computer's own addresses; empty while it has no network. It asks no one. */
export function networkAddresses(): string {
	return Object.values(networkInterfaces())
		.flatMap((addresses) => (addresses ?? []).filter((each) => !each.internal && !/^(?:fe80|169\.254)/i.test(each.address)).map((each) => each.address))
		.sort()
		.join(" ");
}

interface Waiting {
	due: number;
	notBefore: number;
	/** `early`: the network or the computer came back, so its waits begin at the first step again. */
	start: (early: boolean) => void;
	early: boolean;
}

/** Every waiting chat of this process. It starts them one by one, and all of them at once when the network returns. */
export class LongRetryClock {
	private readonly waiting = new Map<string, Waiting>();
	private timer: ReturnType<typeof setTimeout> | undefined;
	private ticked = 0;
	private addresses = "";
	private free = 0;

	constructor(private readonly deps: { addresses?: () => string } = {}) {}

	private read(): string {
		try {
			return (this.deps.addresses ?? networkAddresses)();
		} catch {
			return this.addresses;
		}
	}

	set(key: string, wait: { due: number; notBefore?: number }, start: (early: boolean) => void): void {
		if (this.waiting.size === 0) {
			this.ticked = Date.now();
			this.addresses = this.read();
		}
		this.waiting.set(key, { due: wait.due, notBefore: wait.notBefore ?? 0, start, early: false });
		this.plan();
	}

	has(key: string): boolean {
		return this.waiting.has(key);
	}

	delete(key: string): void {
		this.waiting.delete(key);
		if (this.waiting.size === 0) clearTimeout(this.timer);
	}

	private plan(): void {
		clearTimeout(this.timer);
		if (this.waiting.size === 0) return;
		const due = Math.min(...[...this.waiting.values()].map((each) => each.due));
		this.timer = setTimeout(() => this.tick(), Math.min(Math.max(due, this.free) - Date.now(), TICK_MS));
		this.timer.unref?.();
	}

	private tick(): void {
		const now = Date.now();
		const addresses = this.read();
		const back = now - this.ticked > SLEPT_MS || (addresses !== "" && addresses !== this.addresses);
		this.ticked = now;
		this.addresses = addresses;
		if (back) {
			for (const each of this.waiting.values()) {
				each.due = Math.min(each.due, Math.max(now, each.notBefore));
				each.early = true;
			}
		}
		const next = [...this.waiting].filter(([, each]) => each.due <= now).sort(([, a], [, b]) => a.due - b.due)[0];
		if (next && now >= this.free) {
			const [key, { start, early }] = next;
			this.waiting.delete(key);
			this.free = now + SPREAD_MS + Math.floor(SPREAD_MS * Math.random());
			start(early);
		}
		this.plan();
	}
}
