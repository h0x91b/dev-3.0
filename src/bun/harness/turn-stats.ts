import type { HarnessSubagentUsage, HarnessTokens, HarnessTurnPhase, HarnessTurnStats, HarnessUsage } from "../../shared/harness-conversation";

/** How often a running turn's numbers go out at most; a model call's go out at once. */
export const TURN_STATS_PUSH_MS = 250;

interface ReplyUsage {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
	cacheWrite1h?: unknown;
	cost?: { total?: unknown };
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * One running turn's numbers, kept from its events as they arrive. `elapsedMs` is the host's own clock, so a view
 * in a browser with another clock still shows the right time.
 */
export class TurnStatsTracker {
	private readonly startedAt: number;
	private waitingSince: number | null = null;
	private waited = 0;
	private modelCalls = 0;
	private toolCalls = 0;
	private failedToolCalls = 0;
	private readonly tokens: HarnessTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	private subagentTokens = 0;
	private cost = 0;
	private priced = false;
	private phase: HarnessTurnPhase | undefined;
	private retryDue = 0;
	private silent = false;
	private session: { before: HarnessUsage; now: HarnessUsage } | null = null;

	constructor(
		private readonly now: () => number,
		/** True when the provider's replies are billed by a subscription: a list price is not the bill there. */
		private readonly subscription: (provider: string) => boolean,
	) {
		this.startedAt = now();
	}

	/** An assistant reply ended; one with no tokens never reached the model. */
	reply(message: unknown): void {
		const { usage, provider } = (message ?? {}) as { usage?: ReplyUsage; provider?: unknown };
		if (!usage) return;
		const parts: HarnessTokens = { input: count(usage.input), output: count(usage.output), cacheRead: count(usage.cacheRead), cacheWrite: count(usage.cacheWrite), cacheWrite1h: count(usage.cacheWrite1h) };
		if (parts.input + parts.output + parts.cacheRead + parts.cacheWrite === 0) return;
		this.modelCalls++;
		this.add(parts);
		if (typeof provider === "string" && this.subscription(provider)) return;
		this.cost += count(usage.cost?.total);
		this.priced = true;
	}

	toolEnded(failed: boolean): void {
		this.toolCalls++;
		if (failed) this.failedToolCalls++;
	}

	subagentEnded(usage: HarnessSubagentUsage): void {
		this.add(usage);
		this.subagentTokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
		if (!usage.priced || usage.billing === "subscription") return;
		this.cost += usage.cost;
		this.priced = true;
	}

	/** A live approval opened (true) or closed (false): the time between is waiting on the user. */
	waiting(on: boolean): void {
		if (on && this.waitingSince === null) this.waitingSince = this.now();
		else if (!on && this.waitingSince !== null) {
			this.waited += this.now() - this.waitingSince;
			this.waitingSince = null;
		}
	}

	/**
	 * The session read before the turn and the newest one: tokens and cost become their difference, the same source
	 * `/usage` reads, so compaction, codemode and subagent spending all count (review 2720 W2).
	 */
	sessionRead(before: HarnessUsage, now: HarnessUsage): void {
		this.session = { before, now };
	}

	setPhase(phase: HarnessTurnPhase | undefined): void {
		this.phase = phase;
		if (phase?.kind === "retrying") this.retryDue = this.now() + phase.delayMs;
	}

	/** Its worker fell silent (true) or answers again (false), whatever it was at. */
	notResponding(on: boolean): void {
		this.silent = on;
	}

	/** The numbers so far; `final` drops the phase, which only a running turn has. */
	snapshot(final = false): HarnessTurnStats {
		const now = this.now();
		return {
			elapsedMs: Math.max(0, now - this.startedAt),
			waitedMs: this.waited + (this.waitingSince === null ? 0 : now - this.waitingSince),
			modelCalls: this.modelCalls,
			toolCalls: this.toolCalls,
			failedToolCalls: this.failedToolCalls,
			...this.spent(),
			subagentTokens: this.subagentTokens,
			...(this.silent && !final ? { phase: { kind: "not-responding" as const } } : this.phase && !final ? { phase: this.phase.kind === "retrying" ? { ...this.phase, delayMs: Math.max(0, this.retryDue - now) } : this.phase } : {}),
		};
	}

	/** From the session reads when both are in, else from the turn's own events. */
	private spent(): Pick<HarnessTurnStats, "tokens" | "costUsd"> {
		const events = { tokens: { ...this.tokens }, costUsd: this.priced ? this.cost : null };
		if (!this.session) return events;
		const { before, now } = this.session;
		const keys = ["input", "output", "cacheRead", "cacheWrite"] as const;
		// A total that shrank means the reads are of different sessions or branches: the events are all there is.
		if (keys.some((key) => now.tokens[key] < before.tokens[key])) return events;
		const tokens: HarnessTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
		for (const key of keys) tokens[key] = now.tokens[key] - before.tokens[key];
		const hour = (now.tokens.cacheWrite1h ?? 0) - (before.tokens.cacheWrite1h ?? 0);
		if (hour > 0) tokens.cacheWrite1h = hour;
		return { tokens, costUsd: now.costUsd === null ? null : Math.max(0, now.costUsd - (before.costUsd ?? 0)) };
	}

	private add(parts: HarnessTokens): void {
		this.tokens.input += parts.input;
		this.tokens.output += parts.output;
		this.tokens.cacheRead += parts.cacheRead;
		this.tokens.cacheWrite += parts.cacheWrite;
		if (parts.cacheWrite1h) this.tokens.cacheWrite1h = (this.tokens.cacheWrite1h ?? 0) + parts.cacheWrite1h;
	}
}

/**
 * The session's usage, read again from its file after each model call. Reads never overlap: calls that end during a
 * read get one more read after it, so the newest call is always counted once and the numbers match `/usage`.
 */
export class LiveUsage {
	private reading = false;
	private again = false;
	private closed = false;
	latest: HarnessUsage | null = null;

	constructor(
		private readonly read: () => Promise<HarnessUsage>,
		private readonly onRead: () => void,
	) {}

	refresh(): void {
		if (this.closed) return;
		if (this.reading) {
			this.again = true;
			return;
		}
		this.reading = true;
		void this.read()
			.then(
				(usage) => {
					if (this.closed) return;
					this.latest = usage;
					this.onRead();
				},
				() => {
					// A read that failed leaves the last numbers up; the next call or the turn's end reads again.
				},
			)
			.finally(() => {
				this.reading = false;
				if (!this.again) return;
				this.again = false;
				this.refresh();
			});
	}

	close(): void {
		this.closed = true;
	}
}

/** At most one send per `ms`, the newest state winning; `now()` sends at once and cancels what was pending. */
export class TrailingThrottle {
	private timer: ReturnType<typeof setTimeout> | null = null;
	private last = Number.NEGATIVE_INFINITY;
	private closed = false;

	constructor(
		private readonly send: () => void,
		private readonly ms: number,
		private readonly clock: () => number = Date.now,
	) {}

	soon(): void {
		if (this.closed || this.timer) return;
		const wait = this.last + this.ms - this.clock();
		if (wait <= 0) return this.now();
		this.timer = setTimeout(() => this.now(), wait);
	}

	now(): void {
		if (this.closed) return;
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.last = this.clock();
		this.send();
	}

	close(): void {
		this.closed = true;
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}
}
