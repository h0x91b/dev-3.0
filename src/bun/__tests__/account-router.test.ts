import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAccount, AgentAccountsState } from "../../shared/agent-accounts";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport } from "../../shared/rate-limits";

const state = vi.hoisted(() => ({ accounts: null as unknown, report: null as unknown, settings: {} as Record<string, unknown>, env: {} as Record<string, string> }));

vi.mock("../agent-accounts", () => ({ listAgentAccounts: vi.fn(async () => state.accounts) }));
vi.mock("../rate-limit-monitor", () => ({
	getCachedRateLimitsReport: vi.fn(() => state.report),
	getAgentRateLimitsReport: vi.fn(async () => state.report),
}));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => state.settings) }));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => state.env) }));

// The worker may already hold a router built on another file's mocks; load a fresh one on these.
vi.resetModules();
const {
	NoEligibleAccountError,
	pickAutoAccount,
} = await import("../account-router");
const { _resetAutoSelector } = await import("../auto-selector");

const H = 3_600_000;

function account(id: string, extra: Partial<AgentAccount> = {}): AgentAccount {
	return {
		id,
		kind: "claude",
		label: id,
		identity: { email: `${id}@x`, organization: "org", plan: "default_claude_max_5x", planLabel: "Max 5x", accountId: `uuid-${id}` },
		auth: "oauth",
		api: null,
		createdAt: 0,
		...extra,
	};
}

function snapshot(accountId: string, s: number, w = 40): AgentRateLimitSnapshot {
	const now = Date.now();
	return {
		source: "claude",
		accountId,
		capturedAt: now,
		windows: [
			{ id: "five_hour", usedPercent: s, resetsAt: now + 2 * H, windowMinutes: 300 },
			{ id: "seven_day", usedPercent: w, resetsAt: now + 80 * H, windowMinutes: 10080 },
		],
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
	};
}

function setup(accounts: AgentAccount[], snapshots: AgentRateLimitSnapshot[]): void {
	const accountsState: AgentAccountsState = {
		claude: { accounts, activeId: accounts[0]?.id ?? null, systemConfigDir: "/h/.claude", systemIdentity: null },
		codex: { accounts: [], activeId: null, currentIdentity: null },
		omp: { accounts: [], activeId: null },
			pi: { accounts: [], activeId: null },
			agy: { supported: true, accounts: [], activeId: null },
	};
	state.accounts = accountsState;
	state.report = { snapshots, generatedAt: Date.now() } satisfies AgentRateLimitsReport;
}

beforeEach(() => {
	_resetAutoSelector();
	state.settings = {};
	state.env = {};
});

describe("pickAutoAccount", () => {
	it("reserves each pick so a burst spreads across accounts", async () => {
		setup([account("a"), account("b")], [snapshot("a", 20), snapshot("b", 22)]);
		const picks = [];
		for (let i = 0; i < 4; i++) picks.push((await pickAutoAccount({ kind: "claude", reservationKey: `k${i}` })).accountId);
		expect(new Set(picks)).toEqual(new Set(["a", "b"]));
	});

	it("never falls back to an API profile", async () => {
		setup([account("a"), account("api", { auth: "api", identity: null })], [snapshot("a", 100)]);
		await expect(pickAutoAccount({ kind: "claude", reservationKey: "z" })).rejects.toBeInstanceOf(NoEligibleAccountError);
	});
});

function agyAccount(id: string): AgentAccount {
	return { id, kind: "agy", label: id, identity: { email: `${id}@x`, organization: null, plan: null, planLabel: null, accountId: null }, auth: "oauth", api: null, createdAt: 0 };
}

function agyDump(id: string, buckets: Record<string, number>): AgentRateLimitSnapshot {
	const now = Date.now();
	return {
		source: "agy",
		accountId: `hash-${id}`,
		accountLabel: `${id}@x`,
		capturedAt: now,
		windows: Object.entries(buckets).map(([name, used]) => ({ id: name, usedPercent: used, resetsAt: now + (name.endsWith("weekly") ? 80 : 2) * H, windowMinutes: name.endsWith("weekly") ? 10080 : 300 })),
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
	};
}

function setupAgy(accounts: AgentAccount[], snapshots: AgentRateLimitSnapshot[]): void {
	state.accounts = {
		claude: { accounts: [], activeId: null, systemConfigDir: "/h/.claude", systemIdentity: null },
		codex: { accounts: [], activeId: null, currentIdentity: null },
		omp: { accounts: [], activeId: null },
		pi: { accounts: [], activeId: null },
		agy: { supported: true, accounts, activeId: null },
	} satisfies AgentAccountsState;
	state.report = { snapshots, generatedAt: Date.now() };
}

describe("Auto for agy accounts", () => {
	it("throws, never falling back, when every account is out of room", async () => {
		setupAgy([agyAccount("a")], [agyDump("a", { "gemini-5h": 100, "gemini-weekly": 30 })]);
		const error = await pickAutoAccount({ kind: "agy", reservationKey: "z" }).catch((e) => e);
		expect(error).toBeInstanceOf(NoEligibleAccountError);
		expect((error as InstanceType<typeof NoEligibleAccountError>).earliestResetAt).toBeGreaterThan(Date.now());
	});
});
