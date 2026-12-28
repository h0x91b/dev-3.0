import { describe, expect, it } from "vitest";
import { routeAccount, type RoutableAccount } from "../../shared/account-routing";
import type { AgentRateLimitSnapshot } from "../../shared/rate-limits";

const NOW = 1_783_200_000_000;
const H = 3_600_000;
const MIN = 60_000;

interface Reading {
	s?: number;
	sResetH?: number;
	w?: number;
	wResetH?: number;
	ageMin?: number;
	source?: "claude" | "codex";
	shortMinutes?: number;
	longMinutes?: number;
}

function snap({ s = 0, sResetH = 3, w, wResetH = 96, ageMin = 1, source = "claude", shortMinutes = 300, longMinutes = 10080 }: Reading): AgentRateLimitSnapshot {
	const windows = [{ id: source === "claude" ? "five_hour" : "primary", usedPercent: s, resetsAt: NOW + sResetH * H, windowMinutes: shortMinutes }];
	if (w != null) windows.push({ id: source === "claude" ? "seven_day" : "secondary", usedPercent: w, resetsAt: NOW + wResetH * H, windowMinutes: longMinutes });
	return { source, capturedAt: NOW - ageMin * MIN, windows, creditsBalance: null, monthlyCredits: null, planType: null };
}

function acc(id: string, reading: Reading | null, extra: Partial<RoutableAccount> = {}): RoutableAccount {
	return { id, label: id, metered: false, excluded: false, dedupeKey: id, snapshot: reading ? snap(reading) : null, ...extra };
}

describe("routeAccount — the design scenarios", () => {
	it("s1: a much lower short window wins even when the other week resets sooner", () => {
		const r = routeAccount({ accounts: [acc("A", { s: 70, w: 40, wResetH: 24 }), acc("B", { s: 30, w: 40, wResetH: 96 })], now: NOW });
		expect(r.accountId).toBe("B");
		expect(r.reason).toEqual({ code: "lowest-short", short: 30, nextShort: 70 });
	});

	it("s4: an exhausted week is out despite a quiet short window", () => {
		const r = routeAccount({ accounts: [acc("A", { s: 5, w: 97, wResetH: 60 }), acc("B", { s: 45, w: 30, wResetH: 100 })], now: NOW });
		expect(r.accountId).toBe("B");
		expect(r.assessed[0].status).toBe("weekly-floor");
	});

	it("s11: nothing eligible → no pick, earliest blocking reset, never the metered one", () => {
		const r = routeAccount({
			accounts: [
				acc("A", { s: 100, sResetH: 1.2, w: 60, wResetH: 50 }),
				acc("B", { s: 10, w: 30 }, { excluded: true }),
				acc("K", null, { metered: true }),
			],
			now: NOW,
		});
		expect(r.picked).toBe(false);
		expect(r.reason).toEqual({ code: "none", earliestResetAt: NOW + 1.2 * H });
		expect(r.assessed.map((a) => a.status)).toEqual(["hot", "excluded", "metered"]);
	});

	it("works the last accounts until one is really spent, the least used first", () => {
		const nearly = [acc("A", { s: 98, w: 60 }), acc("B", { s: 93, w: 60 }), acc("C", { s: 100, w: 20 }), acc("D", { s: 10, w: 100 })];
		expect(routeAccount({ accounts: nearly, now: NOW })).toMatchObject({ picked: true, accountId: "B" });
		expect(routeAccount({ accounts: [...nearly, acc("E", { s: 89, w: 60 })], now: NOW }).accountId).toBe("E");
		expect(routeAccount({ accounts: nearly.slice(2), now: NOW }).picked).toBe(false);
	});

	it("takes an account nobody measured only where asked to, and only while there is no reading at all", () => {
		const unknown = acc("U", null);
		const pick = (...accounts: RoutableAccount[]) => routeAccount({ accounts, now: NOW, takeUnmeasured: true });
		expect(pick(unknown).accountId).toBe("U");
		expect(pick(unknown, acc("A", { s: 95, w: 60 })).accountId).toBe("A");
		expect(pick(unknown, acc("A", { s: 100, w: 60 })).picked).toBe(false);
		expect(routeAccount({ accounts: [unknown], now: NOW }).picked).toBe(false);
	});

	it("s12: an excluded account is skipped even when it is the emptiest", () => {
		const r = routeAccount({ accounts: [acc("A", { s: 35, w: 50 }), acc("B", { s: 20, w: 40 }, { excluded: true })], now: NOW });
		expect(r.accountId).toBe("A");
		expect(r.reason.code).toBe("only");
	});
});

