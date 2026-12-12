import { describe, expect, it } from "vitest";
import { agyQuotaFamily, autoCandidateCount, buildRoutableAccounts, routeAccount } from "../../shared/account-routing";
import type { AgentAccount, AgentAccountsState } from "../../shared/agent-accounts";
import { parseAgyIdentity } from "../../shared/agent-accounts";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport } from "../../shared/rate-limits";

const NOW = 1_783_200_000_000;
const H = 3_600_000;

/** What `parseAgyQuotaDump` makes of a dump: one window per bucket, the email on the snapshot. */
function dump(email: string, buckets: Record<string, number>, extra: { resetH?: Record<string, number> } = {}): AgentRateLimitSnapshot {
	return {
		source: "agy",
		accountId: `hash-of-${email}`,
		accountLabel: email,
		capturedAt: NOW - 60_000,
		activeAt: NOW - 60_000,
		windows: Object.entries(buckets).map(([id, used]) => ({
			id,
			usedPercent: used,
			resetsAt: NOW + (extra.resetH?.[id] ?? (id.endsWith("weekly") ? 96 : 3)) * H,
			windowMinutes: id.endsWith("weekly") ? 10080 : 300,
		})),
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
	};
}

const report = (...snapshots: AgentRateLimitSnapshot[]): AgentRateLimitsReport => ({ snapshots, generatedAt: NOW });

function agyAccount(id: string, email: string | null): AgentAccount {
	return { id, kind: "agy", label: email ?? id, identity: email ? { email, organization: null, plan: null, planLabel: null, accountId: null } : null, auth: "oauth", api: null, createdAt: 0 };
}

function state(accounts: AgentAccount[]): AgentAccountsState {
	return {
		claude: { accounts: [], activeId: null, systemConfigDir: "/h/.claude", systemIdentity: { email: "claude@x", organization: null, plan: null, planLabel: null, accountId: "c" } },
		codex: { accounts: [], activeId: null, currentIdentity: null },
		omp: { accounts: [], activeId: null },
		pi: { accounts: [], activeId: null },
		agy: { supported: true, accounts, activeId: null },
	};
}

const route = (accounts: AgentAccount[], rep: AgentRateLimitsReport | null, model?: string | null, exclusions: string[] = []) =>
	routeAccount({ accounts: buildRoutableAccounts("agy", state(accounts), rep, exclusions, undefined, model), now: NOW });

describe("agy quota family of a model", () => {
	it("is Gemini for a gemini slug or no model, and third-party for anything else", () => {
		expect(agyQuotaFamily("gemini-4-neon-high")).toBe("gemini");
		expect(agyQuotaFamily("Gemini-4")).toBe("gemini");
		expect(agyQuotaFamily(undefined)).toBe("gemini");
		expect(agyQuotaFamily("")).toBe("gemini");
		expect(agyQuotaFamily("claude-sonnet-5")).toBe("3p");
		expect(agyQuotaFamily("gpt-oss-120b")).toBe("3p");
	});
});

describe("Auto routing of agy accounts", () => {
	const A = agyAccount("A", "a@example.com");
	const B = agyAccount("B", "b@example.com");

	it("picks the account with more room left in the Gemini 5h window", () => {
		const result = route([A, B], report(dump("a@example.com", { "gemini-5h": 89, "gemini-weekly": 20 }), dump("b@example.com", { "gemini-5h": 30, "gemini-weekly": 20 })), "gemini-4-neon-high");
		expect(result.picked).toBe(true);
		expect(result.accountId).toBe("B");
	});

	it("skips an account whose weekly window is exhausted", () => {
		const result = route([A, B], report(dump("a@example.com", { "gemini-5h": 5, "gemini-weekly": 98 }), dump("b@example.com", { "gemini-5h": 60, "gemini-weekly": 20 })), "gemini-4-neon-high");
		expect(result.accountId).toBe("B");
		expect(result.assessed.find((a) => a.id === "A")?.status).toBe("weekly-floor");
	});

	it("compares the 3p windows for a third-party model run inside agy", () => {
		const rep = report(
			dump("a@example.com", { "gemini-5h": 5, "gemini-weekly": 5, "3p-5h": 80, "3p-weekly": 10 }),
			dump("b@example.com", { "gemini-5h": 80, "gemini-weekly": 5, "3p-5h": 10, "3p-weekly": 10 }),
		);
		expect(route([A, B], rep, "claude-sonnet-5").accountId).toBe("B");
		expect(route([A, B], rep, "gemini-4-neon-high").accountId).toBe("A");
		expect(route([A, B], rep, undefined).accountId).toBe("A");
	});

	it("waits for the earliest reset when every account is exhausted", () => {
		const rep = report(
			dump("a@example.com", { "gemini-5h": 99, "gemini-weekly": 40 }, { resetH: { "gemini-5h": 2 } }),
			dump("b@example.com", { "gemini-5h": 95, "gemini-weekly": 40 }, { resetH: { "gemini-5h": 1 } }),
		);
		const result = route([A, B], rep, "gemini-4-neon-high");
		expect(result.picked).toBe(false);
		expect(result.reason).toEqual({ code: "none", earliestResetAt: NOW + 1 * H });
	});

	it("treats an account with no dump yet as an unknown tier, picked only when no known one is comfortable", () => {
		const onlyA = route([A, B], report(dump("a@example.com", { "gemini-5h": 40, "gemini-weekly": 10 })), "gemini-4-neon-high");
		expect(onlyA.accountId).toBe("A");
		const none = route([A, B], null, "gemini-4-neon-high");
		expect(none.picked).toBe(true);
		expect(none.reason.code).toBe("unknown");
		expect(none.assessed.every((a) => a.tier === "unknown")).toBe(true);
		const hot = route([A, B], report(dump("a@example.com", { "gemini-5h": 70, "gemini-weekly": 10 })), "gemini-4-neon-high");
		expect(hot.accountId).toBe("B");
	});

	it("never picks an excluded account, and a manual pick is not routing at all", () => {
		const rep = report(dump("a@example.com", { "gemini-5h": 5, "gemini-weekly": 5 }), dump("b@example.com", { "gemini-5h": 60, "gemini-weekly": 5 }));
		const result = route([A, B], rep, "gemini-4-neon-high", ["A"]);
		expect(result.accountId).toBe("B");
		expect(result.assessed.find((a) => a.id === "A")?.status).toBe("excluded");
	});

	it("never picks an account that is not signed in", () => {
		const unsigned = agyAccount("U", null);
		expect(buildRoutableAccounts("agy", state([unsigned, A]), null).map((a) => a.id)).toEqual(["A"]);
		expect(route([unsigned], null, "gemini-4-neon-high").picked).toBe(false);
	});

	it("counts two accounts with one email once, matching the dump by email in any letter case", () => {
		const twin = agyAccount("T", "A@Example.com");
		const accounts = buildRoutableAccounts("agy", state([A, twin]), report(dump("a@example.com", { "gemini-5h": 10, "gemini-weekly": 10 })));
		expect(accounts.every((a) => a.snapshot)).toBe(true);
		expect(autoCandidateCount(accounts)).toBe(1);
		const result = routeAccount({ accounts, now: NOW });
		expect(result.accountId).toBe("A");
		expect(result.assessed.find((a) => a.id === "T")?.status).toBe("duplicate");
	});

	it("keeps the system login out of Auto and does not read another harness's readings", () => {
		const accounts = buildRoutableAccounts("agy", state([A]), report({ ...dump("a@example.com", { "gemini-5h": 10 }), source: "claude" }));
		expect(accounts.map((a) => a.id)).toEqual(["A"]);
		expect(accounts[0].snapshot).toBeNull();
	});

	it("reads a dump that only carries the other family as having no limits for this model", () => {
		const rep = report(dump("a@example.com", { "gemini-5h": 10, "gemini-weekly": 10 }));
		expect(route([A], rep, "claude-sonnet-5").assessed[0].status).toBe("no-limits");
	});
});

describe("agy login identity", () => {
	it("reads only the email of the login file", () => {
		expect(parseAgyIdentity({ token: "T", auth_method: "oauth", id_token_email: "a@example.com" })?.email).toBe("a@example.com");
		expect(JSON.stringify(parseAgyIdentity({ token: "SECRET", id_token_email: "a@example.com" }))).not.toContain("SECRET");
		expect(parseAgyIdentity({ token: "T" })).toBeNull();
		expect(parseAgyIdentity({ id_token_email: "" })).toBeNull();
		expect(parseAgyIdentity(null)).toBeNull();
		expect(parseAgyIdentity("text")).toBeNull();
	});
});
