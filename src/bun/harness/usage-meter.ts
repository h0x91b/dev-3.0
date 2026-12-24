import { claudeRefusedUntil, isUsageLimitError, usageWindowsFromEvent, usageWindowsFromHeaders } from "../../shared/harness-usage";
import type { RateLimitWindow } from "../../shared/rate-limits";
import { type HarnessEvent, USAGE_LIMITS_EVENT } from "./protocol";

/** Collects what the provider says of the sign-in's limits during one model call, and reports it once the call ends. */
export class UsageMeter {
	private windows: RateLimitWindow[] = [];
	private refusedUntil: number | null | undefined;

	constructor(private readonly emit: (event: HarnessEvent) => void) {}

	response(provider: string, headers: Record<string, string>): void {
		this.keep(usageWindowsFromHeaders(provider, headers));
		this.refusedUntil = provider === "anthropic" ? claudeRefusedUntil(headers) : undefined;
	}

	streamEvent(data: unknown): void {
		this.keep(usageWindowsFromEvent(data));
	}

	ended(reply: { provider?: string; stopReason?: string; errorMessage?: string }): void {
		const { windows, refusedUntil } = this;
		this.windows = [];
		this.refusedUntil = undefined;
		if (!reply.provider) return;
		const refused = reply.stopReason === "error" && (refusedUntil !== undefined || isUsageLimitError(reply.errorMessage ?? ""));
		const answered = reply.stopReason !== "error" && reply.stopReason !== "aborted";
		if (!windows.length && !refused && !answered) return;
		this.emit({ type: USAGE_LIMITS_EVENT, provider: reply.provider, windows, ...(refused ? { refused: true, refusedUntil: refusedUntil ?? null } : answered ? { answered: true } : {}) });
	}

	private keep(windows: RateLimitWindow[]): void {
		if (windows.length) this.windows = windows;
	}
}
