import { describe, expect, it } from "vitest";
import { buildRoutableAccounts, routeAccount } from "../../shared/account-routing";
import type { AgentAccount, AgentAccountsState } from "../../shared/agent-accounts";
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

describe("Auto routing of agy accounts", () => {
	const A = agyAccount("A", "a@example.com");
	const B = agyAccount("B", "b@example.com");

	it("picks the account with more room left in the Gemini 5h window", () => {
		const result = route([A, B], report(dump("a@example.com", { "gemini-5h": 89, "gemini-weekly": 20 }), dump("b@example.com", { "gemini-5h": 30, "gemini-weekly": 20 })), "gemini-4-neon-high");
		expect(result.picked).toBe(true);
		expect(result.accountId).toBe("B");
	});

	it("waits for the earliest reset when every account is exhausted", () => {
		const rep = report(
			dump("a@example.com", { "gemini-5h": 100, "gemini-weekly": 40 }, { resetH: { "gemini-5h": 2 } }),
			dump("b@example.com", { "gemini-5h": 100, "gemini-weekly": 40 }, { resetH: { "gemini-5h": 1 } }),
		);
		const result = route([A, B], rep, "gemini-4-neon-high");
		expect(result.picked).toBe(false);
		expect(result.reason).toEqual({ code: "none", earliestResetAt: NOW + 1 * H });
	});

	it("never picks an excluded account, and a manual pick is not routing at all", () => {
		const rep = report(dump("a@example.com", { "gemini-5h": 5, "gemini-weekly": 5 }), dump("b@example.com", { "gemini-5h": 60, "gemini-weekly": 5 }));
		const result = route([A, B], rep, "gemini-4-neon-high", ["A"]);
		expect(result.accountId).toBe("B");
		expect(result.assessed.find((a) => a.id === "A")?.status).toBe("excluded");
	});
});

