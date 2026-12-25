import { describe, expect, it } from "vitest";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport, RateLimitWindow } from "../../shared/rate-limits";
import { KEEP_ALIVE_RATE_LIMIT_BUFFER_MS, keepAliveRateLimitWaitUntil } from "../../shared/keep-alive";

const NOW = 1_000_000;

function win(usedPercent: number, resetsAt: number | null): RateLimitWindow {
	return { id: "w", usedPercent, resetsAt, windowMinutes: null };
}

function snap(source: "claude" | "codex", accountId: string | null, windows: RateLimitWindow[]): AgentRateLimitSnapshot {
	return { source, accountId, capturedAt: NOW, windows, creditsBalance: null, monthlyCredits: null, planType: null };
}

function report(snapshots: AgentRateLimitSnapshot[]): AgentRateLimitsReport {
	return { snapshots, generatedAt: NOW };
}

describe("keepAliveRateLimitWaitUntil", () => {
	it("returns reset + buffer for the matching login only, never a different account or source", () => {
		const r = report([snap("claude", "acct-1", [win(100, NOW + 5_000)])]);
		expect(keepAliveRateLimitWaitUntil(r, "claude", "acct-1", NOW)).toBe(NOW + 5_000 + KEEP_ALIVE_RATE_LIMIT_BUFFER_MS);
		expect(keepAliveRateLimitWaitUntil(r, "claude", "acct-2", NOW)).toBeNull();
		expect(keepAliveRateLimitWaitUntil(r, "codex", "acct-1", NOW)).toBeNull();
	});
});
