import { describe, expect, it } from "vitest";
import { extractCodexSnapshotFromRolloutLines, findRateLimitSnapshot, parseAgyQuotaDump, parseClaudeStatusLinePayload, parseCodexRateLimits, parseKimiUsage, worstWindow } from "../../shared/rate-limits";

const NOW = 1_783_200_000_000; // fixed epoch ms

describe("parseClaudeStatusLinePayload", () => {
	const payload = {
		session_id: "s",
		rate_limits: {
			five_hour: { used_percentage: 12, resets_at: 1_783_246_800 },
			seven_day: { used_percentage: 77.4, resets_at: 1_783_508_400 },
		},
	};

	it("parses both windows and converts resets_at to ms", () => {
		const snap = parseClaudeStatusLinePayload(payload, NOW);
		expect(snap).not.toBeNull();
		expect(snap!.source).toBe("claude");
		expect(snap!.capturedAt).toBe(NOW);
		expect(snap!.activeAt).toBe(NOW);
		expect(snap!.windows).toHaveLength(2);
		expect(snap!.windows[0]).toEqual({ id: "five_hour", usedPercent: 12, resetsAt: 1_783_246_800_000, windowMinutes: 300 });
		expect(snap!.windows[1].usedPercent).toBe(77.4);
	});

	it("returns null without rate_limits (older Claude Code) and before the session's first API response", () => {
		expect(parseClaudeStatusLinePayload({ session_id: "s" }, NOW)).toBeNull();
		expect(parseClaudeStatusLinePayload(null, NOW)).toBeNull();
		expect(parseClaudeStatusLinePayload("garbage", NOW)).toBeNull();
		// Pro/Max sessions also lack rate_limits until the first response.
		expect(parseClaudeStatusLinePayload({ cost: { total_cost_usd: 0, total_api_duration_ms: 0 } }, NOW)).toBeNull();
		expect(parseClaudeStatusLinePayload({ rate_limits: null, cost: { total_cost_usd: 0 } }, NOW)).toBeNull();
	});
});

describe("parseCodexRateLimits", () => {
	it("handles the enterprise usage-based shape (null windows, credits only) and returns null for empty/garbage", () => {
		const snap = parseCodexRateLimits(
			{
				limit_id: "codex",
				primary: null,
				secondary: null,
				credits: { has_credits: true, unlimited: false, balance: "42.5" },
				plan_type: "enterprise_cbp_usage_based",
			},
			NOW,
		);
		expect(snap).not.toBeNull();
		expect(snap!.windows).toHaveLength(0);
		expect(snap!.creditsBalance).toBe("42.5");
		expect(snap!.planType).toBe("enterprise_cbp_usage_based");
		expect(parseCodexRateLimits({ primary: null, secondary: null, credits: { has_credits: false } }, NOW)).toBeNull();
		expect(parseCodexRateLimits(null, NOW)).toBeNull();
	});
});

describe("extractCodexSnapshotFromRolloutLines", () => {
	const event = (ts: string, percent: number) =>
		JSON.stringify({
			timestamp: ts,
			type: "event_msg",
			payload: { type: "token_count", rate_limits: { primary: { used_percent: percent, window_minutes: 300 } } },
		});

	it("returns the LAST rate_limits event, and null without any", () => {
		const lines = [event("2026-07-05T10:00:00Z", 10), '{"type":"other"}', event("2026-07-05T11:00:00Z", 42)];
		const snap = extractCodexSnapshotFromRolloutLines(lines);
		expect(snap!.windows[0].usedPercent).toBe(42);
		expect(snap!.capturedAt).toBe(Date.parse("2026-07-05T11:00:00Z"));
		expect(extractCodexSnapshotFromRolloutLines(['{"type":"other"}', ""])).toBeNull();
	});
});

describe("worstWindow", () => {
	it("picks the most-used window across snapshots, and null without windows", () => {
		const report = {
			generatedAt: NOW,
			snapshots: [
				parseClaudeStatusLinePayload({ rate_limits: { five_hour: { used_percentage: 12 }, seven_day: { used_percentage: 77 } } }, NOW)!,
				parseCodexRateLimits({ primary: { used_percent: 50 } }, NOW)!,
			],
		};
		const worst = worstWindow(report);
		expect(worst!.source).toBe("claude");
		expect(worst!.window.id).toBe("seven_day");
		expect(worstWindow({ generatedAt: NOW, snapshots: [] })).toBeNull();
	});
});

describe("findRateLimitSnapshot / rateLimitLoginKey", () => {
	const base = { capturedAt: 1, windows: [], creditsBalance: null, monthlyCredits: null, planType: null };
	const system = { ...base, source: "claude" as const, accountId: null };
	const pinned = { ...base, source: "claude" as const, accountId: null, configDir: "/p/.claude" };
	const managed = { ...base, source: "claude" as const, accountId: "acc" };
	const report = { snapshots: [pinned, system, managed], generatedAt: 1 };

	it("never hands a pinned dir's reading to the system row", () => {
		expect(findRateLimitSnapshot(report, "claude", null)).toBe(system);
		expect(findRateLimitSnapshot(report, "claude", null, "/p/.claude")).toBe(pinned);
		expect(findRateLimitSnapshot(report, "claude", "acc")).toBe(managed);
		expect(findRateLimitSnapshot(report, "claude", null, "/other/.claude")).toBeNull();
	});
});

describe("parseKimiUsage", () => {
	const real = {
		limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: "100", used: "100", resetTime: "2026-11-05T11:34:45.366762Z" } }],
		usages: {
			limit_5h: { used_ratio: 1, reset_time: "2026-11-05T11:34:44Z" },
			limit_month_total: { used_ratio: 0.0691, reset_time: "2026-12-05T00:00:00Z" },
			limit_month_code: { used_ratio: 0.0691, reset_time: "2026-12-05T00:00:00Z" },
		},
	};

	it("reads the 5-hour and monthly windows of a real response", () => {
		const snap = parseKimiUsage(real, NOW)!;
		expect(snap.source).toBe("kimi");
		expect(snap.capturedAt).toBe(NOW);
		const [five, month] = snap.windows;
		expect(five).toMatchObject({ id: "five_hour", windowMinutes: 300, resetsAt: Date.parse("2026-11-05T11:34:44Z") });
		expect(five.usedPercent).toBe(100);
		expect(month).toMatchObject({ id: "monthly", windowMinutes: null, resetsAt: Date.parse("2026-12-05T00:00:00Z") });
		expect(month.usedPercent).toBeCloseTo(6.91, 5);
	});
});

describe("parseAgyQuotaDump", () => {
	const NOW = Date.parse("2026-11-20T10:00:00Z");
	const dump = (quota: unknown) => ({ capturedAt: NOW, email: "me@example.com", planTier: "Pro", quota });

	it("turns each live bucket into a window: used = 1 - remaining, reset from the ISO time", () => {
		const snapshot = parseAgyQuotaDump(
			dump({
				"gemini-weekly": { remaining_fraction: 0.753, reset_time: "2026-11-23T10:00:00Z", reset_in_seconds: 259200 },
				"claude-5h": { remaining_fraction: 1, reset_in_seconds: 600 },
			}),
			"abc123",
		)!;
		expect(snapshot.source).toBe("agy");
		expect(snapshot.accountId).toBe("abc123");
		expect(snapshot.accountLabel).toBe("me@example.com");
		expect(snapshot.planType).toBe("Pro");
		expect(snapshot.windows).toEqual([
			{ id: "gemini-weekly", usedPercent: 25, resetsAt: Date.parse("2026-11-23T10:00:00Z"), windowMinutes: 10080 },
			{ id: "claude-5h", usedPercent: 0, resetsAt: NOW + 600_000, windowMinutes: null },
		]);
	});
});

