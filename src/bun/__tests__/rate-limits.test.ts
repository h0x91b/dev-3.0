import { describe, expect, it } from "vitest";
import {
	kimiUsageUrl,
	extractCodexSnapshotFromRolloutLines,
	findAgySnapshotByEmail,
	findRateLimitSnapshot,
	rateLimitLoginKey,
	formatResetDelta,
	formatStatusLineSegment,
	hasReportedLimits,
	isRateLimitSnapshotRecent,
	isUnlimitedRateLimitSnapshot,
	latestRateLimitSnapshot,
	mergeCodexRateLimitSnapshots,
	parseAgyQuotaDump,
	parseClaudeStatusLinePayload,
	parseCodexAppServerRateLimits,
	parseCodexRateLimits,
	parseKimiUsage,
	RATE_LIMIT_ACTIVITY_WINDOW_MS,
	rateLimitActivityAt,
	scopeRateLimitSnapshots,
	headerPillWindows,
	windowLabel,
	worstSnapshotWindow,
	worstWindow,
	withElapsedResets,
} from "../../shared/rate-limits";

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

	it("parses a single window when only five_hour is present", () => {
		const snap = parseClaudeStatusLinePayload({ rate_limits: { five_hour: { used_percentage: 3 } } }, NOW);
		expect(snap!.windows).toHaveLength(1);
		expect(snap!.windows[0].resetsAt).toBeNull();
	});

	it("returns null without rate_limits (older Claude Code) and before the session's first API response", () => {
		expect(parseClaudeStatusLinePayload({ session_id: "s" }, NOW)).toBeNull();
		expect(parseClaudeStatusLinePayload(null, NOW)).toBeNull();
		expect(parseClaudeStatusLinePayload("garbage", NOW)).toBeNull();
		// Pro/Max sessions also lack rate_limits until the first response.
		expect(parseClaudeStatusLinePayload({ cost: { total_cost_usd: 0, total_api_duration_ms: 0 } }, NOW)).toBeNull();
		expect(parseClaudeStatusLinePayload({ rate_limits: null, cost: { total_cost_usd: 0 } }, NOW)).toBeNull();
	});

	// h0x91b/dev-3.0#1948: an Enterprise session sends cost but never rate_limits.
	it("turns a cost-only payload after an API response into a live reading with no limits", () => {
		const snap = parseClaudeStatusLinePayload(
			{ cost: { total_cost_usd: 1.309, total_duration_ms: 15_474_770, total_api_duration_ms: 812_000 } },
			NOW,
		);
		expect(snap).not.toBeNull();
		expect(snap!.capturedAt).toBe(NOW);
		expect(snap!.windows).toEqual([]);
		expect(hasReportedLimits(snap!)).toBe(false);
		// Session cost is never turned into a quota, a budget or a percentage.
		expect(snap!.monthlyCredits).toBeNull();
		expect(snap!.creditsBalance).toBeNull();
		expect(snap!.spendLimit).toBeUndefined();
		expect(formatStatusLineSegment(snap, NOW)).toBe("");
	});

	it("parses a Claude apps gateway spend limit with its dollars", () => {
		const snap = parseClaudeStatusLinePayload(
			{
				rate_limits: {
					spend_limit: { used_percentage: 62.8, resets_at: 1_783_508_400, used_usd: 314.12, limit_usd: 500, period: "monthly" },
				},
			},
			NOW,
		);
		expect(snap!.windows).toEqual([{ id: "spend_limit", usedPercent: 62.8, resetsAt: 1_783_508_400_000, windowMinutes: null }]);
		expect(snap!.spendLimit).toEqual({ usedUsd: 314.12, limitUsd: 500, period: "monthly" });
		expect(hasReportedLimits(snap!)).toBe(true);
		expect(windowLabel(snap!.windows[0])).toBe("spend");
	});

	it("keeps a spend limit whose dollars have not arrived yet without inventing them", () => {
		const snap = parseClaudeStatusLinePayload(
			{ rate_limits: { spend_limit: { used_percentage: 40, resets_at: 1_783_508_400, period: "fortnightly" } } },
			NOW,
		);
		expect(snap!.windows[0].usedPercent).toBe(40);
		expect(snap!.spendLimit).toEqual({ usedUsd: null, limitUsd: null, period: null });
	});

	it("keeps the timed windows in the pill when a spend limit rides along", () => {
		const snap = parseClaudeStatusLinePayload(
			{
				rate_limits: {
					five_hour: { used_percentage: 10 },
					seven_day: { used_percentage: 20 },
					spend_limit: { used_percentage: 99 },
				},
			},
			NOW,
		)!;
		expect(headerPillWindows(snap).map((w) => w.id)).toEqual(["five_hour", "seven_day"]);
		const spendOnly = parseClaudeStatusLinePayload({ rate_limits: { spend_limit: { used_percentage: 99 } } }, NOW)!;
		expect(headerPillWindows(spendOnly).map((w) => w.id)).toEqual(["spend_limit"]);
	});
});

describe("latestRateLimitSnapshot with limit-less readings", () => {
	it("skips a newer reading that reported no limits", () => {
		const limits = { ...parseClaudeStatusLinePayload({ rate_limits: { five_hour: { used_percentage: 34 } } }, NOW)!, accountId: "max" };
		const costOnly = { ...parseClaudeStatusLinePayload({ cost: { total_cost_usd: 2 } }, NOW + 60_000)!, accountId: "ent" };
		expect(latestRateLimitSnapshot({ snapshots: [limits, costOnly], generatedAt: NOW })?.accountId).toBe("max");
		expect(latestRateLimitSnapshot({ snapshots: [costOnly], generatedAt: NOW })).toBeNull();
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

	it("parses absolute resets_at windows (newer Codex)", () => {
		const snap = parseCodexRateLimits(
			{ primary: { used_percent: 55.5, window_minutes: 300, resets_at: 1_783_250_000 } },
			NOW,
		);
		expect(snap!.windows[0]).toEqual({ id: "primary", usedPercent: 55.5, resetsAt: 1_783_250_000_000, windowMinutes: 300 });
	});

	it("anchors relative resets_in_seconds to the event time (older Codex)", () => {
		const snap = parseCodexRateLimits(
			{ secondary: { used_percent: 10, window_minutes: 10080, resets_in_seconds: 3600 } },
			NOW,
		);
		expect(snap!.windows[0].resetsAt).toBe(NOW + 3_600_000);
	});
});

describe("parseCodexAppServerRateLimits", () => {
	it("parses the live monthly individual credit limit as a constraint, and null without usable limit data", () => {
		const snap = parseCodexAppServerRateLimits(
			{
				limitId: "codex",
				primary: null,
				secondary: null,
				credits: { hasCredits: true, unlimited: false, balance: null },
				individualLimit: { limit: "8824", used: "329.5322287082672", remainingPercent: 96, resetsAt: 1_785_542_400 },
				planType: "enterprise_cbp_usage_based",
			},
			NOW,
		);

		expect(snap?.monthlyCredits).toEqual({ limit: 8824, used: 329.5322287082672, remainingPercent: 96, resetsAt: 1_785_542_400_000 });
		expect(snap?.windows).toContainEqual({ id: "monthly_credits", usedPercent: 4, resetsAt: 1_785_542_400_000, windowMinutes: null });
		expect(parseCodexAppServerRateLimits({ individualLimit: null, primary: null, secondary: null }, NOW)).toBeNull();
		expect(parseCodexAppServerRateLimits(null, NOW)).toBeNull();
	});
});

describe("mergeCodexRateLimitSnapshots", () => {
	it("adds live monthly credits while retaining rollout windows as fallback", () => {
		const rollout = parseCodexRateLimits({ primary: { used_percent: 55, window_minutes: 300 } }, NOW)!;
		const live = parseCodexAppServerRateLimits(
			{ individualLimit: { limit: "1000", used: "250", remainingPercent: 75, resetsAt: 1_785_542_400 } },
			NOW + 1000,
		)!;

		const merged = mergeCodexRateLimitSnapshots(rollout, live);
		expect(merged?.windows.map((window) => window.id)).toEqual(["primary", "monthly_credits"]);
		expect(merged?.monthlyCredits?.used).toBe(250);
		expect(merged?.capturedAt).toBe(NOW + 1000);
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

	it("skips a torn trailing line and falls back to the previous event", () => {
		const lines = [event("2026-07-05T10:00:00Z", 10), '{"timestamp":"2026-07-05T11:00:00Z","payload":{"rate_limits":{"pri'];
		expect(extractCodexSnapshotFromRolloutLines(lines)!.windows[0].usedPercent).toBe(10);
	});
});

describe("withElapsedResets", () => {
	const now = 1_800_000_000_000;
	const snap = (resetsAt: number | null) => ({
		source: "claude" as const,
		accountId: null,
		capturedAt: now - 3 * 60 * 60_000,
		windows: [
			{ id: "five_hour", usedPercent: 97, resetsAt, windowMinutes: 300 },
			{ id: "seven_day", usedPercent: 61, resetsAt: now + 86_400_000, windowMinutes: 10_080 },
		],
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
	});

	it("reads a window past its reset as 0% and leaves the running one alone", () => {
		const out = withElapsedResets(snap(now - 60_000), now);
		expect(out.windows.map((w) => w.usedPercent)).toEqual([0, 61]);
		expect(out.capturedAt).toBe(now - 3 * 60 * 60_000);
	});

	it("returns the same reading when no window has reset", () => {
		const fresh = snap(now + 60_000);
		expect(withElapsedResets(fresh, now)).toBe(fresh);
		const unknown = snap(null);
		expect(withElapsedResets(unknown, now)).toBe(unknown);
	});
});

describe("formatResetDelta", () => {
	it("formats minutes, hours and days, and empty for unknown or past resets", () => {
		expect(formatResetDelta(NOW + 42 * 60_000, NOW)).toBe("42m");
		expect(formatResetDelta(NOW + (2 * 60 + 13) * 60_000, NOW)).toBe("2h13m");
		expect(formatResetDelta(NOW + (3 * 24 + 2) * 3_600_000, NOW)).toBe("3d2h");
		expect(formatResetDelta(null, NOW)).toBe("");
		expect(formatResetDelta(NOW - 1000, NOW)).toBe("");
	});
});

describe("rate-limit activity freshness", () => {
	it("uses the provider activity timestamp when live data was captured later", () => {
		const snapshot = parseCodexRateLimits({ primary: { used_percent: 42 } }, NOW)!;
		snapshot.capturedAt = NOW + 10 * 60_000;
		snapshot.activeAt = NOW;

		expect(rateLimitActivityAt(snapshot)).toBe(NOW);
		expect(isRateLimitSnapshotRecent(snapshot, NOW + RATE_LIMIT_ACTIVITY_WINDOW_MS - 1)).toBe(true);
		expect(isRateLimitSnapshotRecent(snapshot, NOW + RATE_LIMIT_ACTIVITY_WINDOW_MS + 1)).toBe(false);
	});

	it("selects the snapshot with the newest provider activity", () => {
		const older = parseClaudeStatusLinePayload({ rate_limits: { five_hour: { used_percentage: 100 } } }, NOW)!;
		const latest = parseCodexRateLimits({ primary: { used_percent: 24 } }, NOW + 1_000)!;
		latest.capturedAt = NOW + 10_000;

		expect(latestRateLimitSnapshot({ generatedAt: NOW + 10_000, snapshots: [older, latest] })).toBe(latest);
		expect(worstSnapshotWindow(latest)?.usedPercent).toBe(24);
	});

	it("recognizes an unlimited credits snapshot", () => {
		const unlimited = parseCodexRateLimits({ credits: { has_credits: true, unlimited: true } }, NOW)!;
		expect(isUnlimitedRateLimitSnapshot(unlimited)).toBe(true);
	});
});

describe("windowLabel", () => {
	it("maps ids and codex window minutes to compact labels", () => {
		expect(windowLabel({ id: "five_hour", usedPercent: 0, resetsAt: null, windowMinutes: 300 })).toBe("5h");
		expect(windowLabel({ id: "seven_day", usedPercent: 0, resetsAt: null, windowMinutes: 10080 })).toBe("7d");
		expect(windowLabel({ id: "primary", usedPercent: 0, resetsAt: null, windowMinutes: 300 })).toBe("5h");
		expect(windowLabel({ id: "secondary", usedPercent: 0, resetsAt: null, windowMinutes: 10080 })).toBe("7d");
		expect(windowLabel({ id: "primary", usedPercent: 0, resetsAt: null, windowMinutes: null })).toBe("primary");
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

	it("lets a nearly exhausted monthly credit limit drive the indicator", () => {
		const monthly = parseCodexAppServerRateLimits(
			{ individualLimit: { limit: "1000", used: "970", remainingPercent: 3, resetsAt: 1_785_542_400 } },
			NOW,
		)!;
		const worst = worstWindow({ generatedAt: NOW, snapshots: [monthly] });
		expect(worst?.window.id).toBe("monthly_credits");
		expect(worst?.window.usedPercent).toBe(97);
	});
});

describe("formatStatusLineSegment", () => {
	const snap = (pct5: number, pct7: number) =>
		parseClaudeStatusLinePayload(
			{ rate_limits: { five_hour: { used_percentage: pct5, resets_at: (NOW + 3_600_000) / 1000 }, seven_day: { used_percentage: pct7 } } },
			NOW,
		);

	it("renders both windows with percent and reset delta, warning at ≥80% and danger at ≥95%, and nothing for null", () => {
		const seg = formatStatusLineSegment(snap(12, 77), NOW);
		expect(seg).toContain("5h 12% ↻1h");
		expect(seg).toContain("7d 77%");
		expect(formatStatusLineSegment(snap(81, 10), NOW)).toContain("\x1b[33m5h 81%");
		expect(formatStatusLineSegment(snap(96, 10), NOW)).toContain("\x1b[31m5h 96%");
		expect(formatStatusLineSegment(snap(12, 10), NOW)).toContain("\x1b[90m5h 12%");
		expect(formatStatusLineSegment(null, NOW)).toBe("");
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

	it("keys each login apart", () => {
		const keys = new Set([system, pinned, managed].map(rateLimitLoginKey));
		expect(keys.size).toBe(3);
		expect(rateLimitLoginKey(system)).toBe("claude:system");
	});
});

describe("findAgySnapshotByEmail", () => {
	const base = { capturedAt: 1, windows: [], creditsBalance: null, monthlyCredits: null, planType: null };
	const agy = { ...base, source: "agy" as const, accountId: "hash-of-email", accountLabel: "Mixed@Example.com" };
	const claudeSameLabel = { ...base, source: "claude" as const, accountId: null, accountLabel: "mixed@example.com" };
	const report = { snapshots: [claudeSameLabel, agy], generatedAt: 1 };

	it("matches the agy reading by email, case-insensitively, and only among agy readings", () => {
		expect(findAgySnapshotByEmail(report, "mixed@example.com")).toBe(agy);
		expect(findAgySnapshotByEmail(report, "other@example.com")).toBeNull();
	});

	it("returns null without a report or an email", () => {
		expect(findAgySnapshotByEmail(null, "mixed@example.com")).toBeNull();
		expect(findAgySnapshotByEmail(report, null)).toBeNull();
		expect(findAgySnapshotByEmail(report, "")).toBeNull();
	});
});

describe("scopeRateLimitSnapshots", () => {
	const reading = (source: "claude" | "codex", configDir?: string) => ({
		source,
		accountId: null,
		...(configDir ? { configDir } : {}),
		capturedAt: 1,
		windows: [],
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
	});
	const all = [reading("claude", "/a/.claude"), reading("claude", "/b/.claude"), reading("claude"), reading("codex")];

	it("keeps everything with no scope, one pinned dir's Claude readings plus every other agent's, or only unpinned ones without a pin", () => {
		expect(scopeRateLimitSnapshots(all, undefined)).toHaveLength(4);
		expect(scopeRateLimitSnapshots(all, { configDir: "/a/.claude" })).toEqual([all[0], all[3]]);
		expect(scopeRateLimitSnapshots(all, { configDir: null })).toEqual([all[2], all[3]]);
	});
});

describe("headerPillWindows", () => {
	const w = (id: string, usedPercent: number, windowMinutes: number | null) => ({ id, usedPercent, resetsAt: null, windowMinutes });
	const snap = (windows: ReturnType<typeof w>[]) => ({
		source: "claude" as const,
		capturedAt: 1,
		windows,
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
	});

	it("lists the 5h window before the weekly one, and keeps monthly credits only when they are all there is", () => {
		const out = headerPillWindows(snap([w("seven_day", 55, 10080), w("five_hour", 7, 300)]));
		expect(out.map((x) => x.id)).toEqual(["five_hour", "seven_day"]);
		expect(headerPillWindows(snap([w("monthly_credits", 40, null), w("primary", 10, 300)])).map((x) => x.id)).toEqual(["primary"]);
		expect(headerPillWindows(snap([w("monthly_credits", 40, null)])).map((x) => x.id)).toEqual(["monthly_credits"]);
	});
});

describe("kimiUsageUrl", () => {
	it("appends v1/usages with or without a trailing slash or v1, and gives nothing for an unparseable base", () => {
		for (const base of ["https://api.example.test/coding/", "https://api.example.test/coding", "https://api.example.test/coding/v1/", "https://api.example.test/coding/V1"]) {
			expect(kimiUsageUrl(base)?.href, base).toBe("https://api.example.test/coding/v1/usages");
		}
		expect(kimiUsageUrl("not a url")).toBeNull();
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

	it("falls back to the 300-minute limits[] entry when limit_5h is missing", () => {
		const snap = parseKimiUsage({ limits: real.limits, usages: { limit_month_total: real.usages.limit_month_total } }, NOW)!;
		expect(snap.windows[0]).toMatchObject({ id: "five_hour", usedPercent: 100, resetsAt: Date.parse("2026-11-05T11:34:45.366762Z") });
		expect(snap.windows).toHaveLength(2);
	});

	it("keeps only the monthly window when that is all there is", () => {
		const snap = parseKimiUsage({ usages: { limit_month_total: real.usages.limit_month_total } }, NOW)!;
		expect(snap.windows.map((w) => w.id)).toEqual(["monthly"]);
	});

	it("accepts numbers sent as strings", () => {
		const snap = parseKimiUsage({ usages: { limit_5h: { used_ratio: "0.25", reset_time: "2026-11-05T11:34:44Z" } } }, NOW)!;
		expect(snap.windows[0].usedPercent).toBe(25);
	});

	it("returns null for anything without a window", () => {
		for (const bad of [null, undefined, "x", 3, [], {}, { usages: {} }, { usages: { limit_5h: { reset_time: "x" } } }]) {
			expect(parseKimiUsage(bad, NOW)).toBeNull();
		}
	});

	it("feeds the header pill only without Claude or Codex, and keeps two providers apart", () => {
		const kimi = { ...parseKimiUsage(real, NOW + 5_000)!, providerId: "p1" };
		const claude = parseClaudeStatusLinePayload({ rate_limits: { five_hour: { used_percentage: 3 } } }, NOW)!;
		expect(latestRateLimitSnapshot({ generatedAt: NOW, snapshots: [claude, kimi] })).toBe(claude);
		expect(latestRateLimitSnapshot({ generatedAt: NOW, snapshots: [kimi] })).toBe(kimi);
		expect(worstWindow({ generatedAt: NOW, snapshots: [claude, kimi] })!.source).toBe("claude");
		expect(rateLimitLoginKey(kimi)).not.toBe(rateLimitLoginKey({ ...kimi, providerId: "p2" }));
		expect(windowLabel(kimi.windows[1])).toBe("1mo");
	});

	it("keeps the pill on Claude or Codex when the Kimi reading is the freshest", () => {
		const claude = parseClaudeStatusLinePayload({ rate_limits: { five_hour: { used_percentage: 3 } } }, NOW)!;
		const codex = parseCodexRateLimits({ primary: { used_percent: 20 } }, NOW + 1_000)!;
		const kimi = { ...parseKimiUsage(real, NOW + 60_000)!, providerId: "p1" };
		expect(latestRateLimitSnapshot({ generatedAt: NOW, snapshots: [kimi, claude] })).toBe(claude);
		expect(latestRateLimitSnapshot({ generatedAt: NOW, snapshots: [kimi, claude, codex] })).toBe(codex);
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

	it("skips a disabled bucket and one that reports only an amount, and says null when nothing is left", () => {
		const quota = {
			a: { remaining_fraction: 0.5, disabled: true },
			b: { remaining_amount: 120, reset_time: "2026-11-23T10:00:00Z" },
			c: { remaining_fraction: 0.5 },
		};
		expect(parseAgyQuotaDump(dump(quota), "k")!.windows.map((w) => w.id)).toEqual(["c"]);
		expect(parseAgyQuotaDump(dump({ a: quota.a, b: quota.b }), "k")).toBeNull();
		expect(parseAgyQuotaDump(dump(null), "k")).toBeNull();
	});

	it("clamps a fraction outside 0..1 and leaves the email out when none was reported", () => {
		const snapshot = parseAgyQuotaDump({ ...dump({ over: { remaining_fraction: -0.2 }, under: { remaining_fraction: 1.4 } }), email: null }, "k")!;
		expect(snapshot.windows.map((w) => w.usedPercent)).toEqual([100, 0]);
		expect(snapshot).not.toHaveProperty("accountLabel");
	});

	it("labels a known bucket by its length and shows an unknown one as it is", () => {
		const [known, unknown] = parseAgyQuotaDump(dump({ "gemini-weekly": { remaining_fraction: 0.5 }, "mystery-pool": { remaining_fraction: 0.5 } }), "k")!.windows;
		expect(windowLabel(known!)).toBe("7d");
		expect(windowLabel(unknown!)).toBe("mystery-pool");
	});

	it("keys each account separately and feeds the header pill like any other agent", () => {
		const a = parseAgyQuotaDump(dump({ x: { remaining_fraction: 0.5 } }), "key-a")!;
		const b = parseAgyQuotaDump(dump({ x: { remaining_fraction: 0.5 } }), "key-b")!;
		expect(rateLimitLoginKey(a)).toBe("agy:key-a");
		expect(rateLimitLoginKey(a)).not.toBe(rateLimitLoginKey(b));
		expect(latestRateLimitSnapshot({ snapshots: [a], generatedAt: NOW })).toBe(a);
	});
});

describe("parseAgyQuotaDump with a real Google AI Ultra payload", () => {
	const NOW = Date.parse("2026-11-20T10:00:00Z");
	// Bucket order as agy sends it is not the display order.
	const QUOTA = {
		"3p-weekly": { remaining_fraction: 0.9, reset_time: "2026-11-27T10:00:00Z", reset_in_seconds: 604800 },
		"gemini-weekly": { remaining_fraction: 0.6, reset_time: "2026-11-26T10:00:00Z", reset_in_seconds: 518400 },
		"3p-5h": { remaining_fraction: 1, reset_time: "2026-11-20T15:00:00Z", reset_in_seconds: 18000 },
		"gemini-5h": { remaining_fraction: 0.25, reset_time: "2026-11-20T13:00:00Z", reset_in_seconds: 10800 },
	};
	const snapshot = () => parseAgyQuotaDump({ capturedAt: NOW, email: "me@example.com", planTier: "Google AI Ultra", quota: QUOTA }, "k")!;

	it("orders the buckets gemini-5h, gemini-weekly, 3p-5h, 3p-weekly and reads each one's used percent, reset, length and label", () => {
		expect(snapshot().windows.map((w) => w.id)).toEqual(["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"]);
		expect(snapshot().windows.map((w) => [w.usedPercent, w.windowMinutes])).toEqual([[75, 300], [40, 10080], [0, 300], [10, 10080]]);
		expect(snapshot().windows[0]!.resetsAt).toBe(Date.parse("2026-11-20T13:00:00Z"));
		expect(snapshot().planType).toBe("Google AI Ultra");
		expect(snapshot().windows.map(windowLabel)).toEqual(["5h", "7d", "5h", "7d"]);
	});

	it("leaves the other models out of the header pill, and answers null before the first conversation", () => {
		expect(headerPillWindows(snapshot()).map((w) => w.id)).toEqual(["gemini-5h", "gemini-weekly"]);
		const onlyOther = { ...snapshot(), windows: snapshot().windows.filter((w) => w.id.startsWith("3p")) };
		expect(headerPillWindows(onlyOther).map((w) => w.id)).toEqual(["3p-5h", "3p-weekly"]);
		expect(parseAgyQuotaDump({ capturedAt: NOW, email: "me@example.com", planTier: null, quota: undefined }, "k")).toBeNull();
	});
});
