import type { HarnessEvent } from "./protocol";

export const MAX_RETRIES = 3;
export const RECOVERY_WINDOW_MS = 5 * 60_000;

export function retryAfterMs(value?: string, now = Date.now()): number {
	if (!value) return 0;
	const delay = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Math.ceil(Number(value) * 1000) : Date.parse(value) - now;
	return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}

/**
 * `minimum` is the provider's own wait, never shortened. Up to as long again as the backoff is added at random
 * (`random` in 0..1): chats that fail in one moment must not all come back in one.
 */
export function retryDelay(used: number, minimum = 0, random = Math.random()): number {
	const backoff = 1000 * 2 ** used;
	return Math.max(backoff, minimum) + Math.floor(backoff * random);
}

export function permanentFailure(error: string): boolean {
	return /\b(?:40[0134]|422|unauthorized|forbidden|authentication|validation|billing|quota exceeded|insufficient[_ ]quota|out of budget|invalid[_ ](?:request|api[_ ]?key)|not signed in|context length|usage limit)\b/i.test(error);
}

export function transientFailure(error: string): boolean {
	return !permanentFailure(error) && /\b(?:408|429|5\d\d|ETIMEDOUT|EPIPE|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|connection (?:lost|closed|reset)|network error|socket hang up|timed? out|timeout|overloaded|rate limit(?:ed)?)\b/i.test(error);
}

/** pi resets its local counter after each reply. Translate the remaining turn budget into its per-reply limits. */
export class TurnRetries {
	private local = 0;
	private after = 0;
	private denied = false;
	/** Drawn once per attempt: pi asks for its settings more than once, and each answer must be the same. */
	private jitter: number;

	constructor(private used = 0, private readonly random: () => number = Math.random) {
		this.jitter = random();
	}

	response({ status, headers }: { status: number; headers: Record<string, string> }): void {
		this.denied = status >= 400 && status < 500 && status !== 408 && status !== 429;
		this.after = retryAfterMs(Object.entries(headers).find(([key]) => key.toLowerCase() === "retry-after")?.[1]);
	}

	/** dev3 answers this failure itself (an image left out): pi must not retry it, nor spend the turn's budget on it. */
	hold(): void {
		this.denied = true;
	}

	/** That answer is on its way: the call it starts has its retries again. */
	forgive(): void {
		this.denied = false;
		this.after = 0;
	}

	get blocked(): boolean {
		return this.denied || this.after > 2_147_483_647;
	}

	get retryAt(): number | undefined {
		return this.after ? Date.now() + this.after : undefined;
	}

	settings = () => {
		const delay = retryDelay(this.used, this.after, this.jitter);
		return {
			enabled: !this.blocked && this.used < MAX_RETRIES,
			maxRetries: this.local + MAX_RETRIES - this.used,
			baseDelayMs: Math.ceil(delay / 2 ** this.local),
			maxAgentDelayMs: delay,
		};
	};

	event(event: HarnessEvent): void {
		if (event.type === "message_end") {
			const msg = event.message as { role?: string; stopReason?: string; errorMessage?: string };
			if (msg?.role === "assistant" && msg.stopReason === "error" && permanentFailure(msg.errorMessage ?? "")) this.denied = true;
		}
		if (event.type === "auto_retry_start") {
			this.local++;
			event.attempt = ++this.used;
			event.maxAttempts = MAX_RETRIES;
			this.jitter = this.random();
			this.after = 0;
		}
		if (event.type === "auto_retry_end") this.local = 0;
	}
}

/** A host-side delay precedes a replacement worker. Stop cancels it without handing off a prompt. */
export function waitToRetry(ms: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted || ms <= 0) return Promise.resolve();
	return new Promise((resolve) => {
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		signal.addEventListener("abort", finish, { once: true });
	});
}
