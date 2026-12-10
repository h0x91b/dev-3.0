import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAccount, AgentAccountsState } from "../../shared/agent-accounts";
import type { AgentRateLimitSnapshot } from "../../shared/rate-limits";
import type { Project } from "../../shared/types";

const state = vi.hoisted(() => ({ accounts: null as unknown, report: null as unknown, settings: {} as Record<string, unknown> }));

vi.mock("../agent-accounts", () => ({ listAgentAccounts: vi.fn(async () => state.accounts) }));
vi.mock("../rate-limit-monitor", () => ({
	getCachedRateLimitsReport: vi.fn(() => state.report),
	getAgentRateLimitsReport: vi.fn(async () => state.report),
}));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => state.settings) }));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));

import { NoEligibleAccountError, autoLaunchDeferral, isAutoAccountDefault, pickAutoAccount, previewAutoAccount, resetAccountRouterForTests } from "../account-router";

const H = 3_600_000;
const project = { id: "p1", path: "/repo", autoAccountExclusions: [] } as unknown as Project;

function account(id: string): AgentAccount {
	return { id, kind: "agy", label: id, identity: { email: `${id}@x`, organization: null, plan: null, planLabel: null, accountId: null }, auth: "oauth", api: null, createdAt: 0 };
}

function dump(id: string, buckets: Record<string, number>): AgentRateLimitSnapshot {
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

function setup(accounts: AgentAccount[], snapshots: AgentRateLimitSnapshot[]): void {
	state.accounts = {
		claude: { accounts: [], activeId: null, systemConfigDir: "/h/.claude", systemIdentity: null },
		codex: { accounts: [], activeId: null, currentIdentity: null },
		omp: { accounts: [], activeId: null },
		pi: { accounts: [], activeId: null },
		agy: { supported: true, accounts, activeId: null },
	} satisfies AgentAccountsState;
	state.report = { snapshots, generatedAt: Date.now() };
}

beforeEach(() => {
	resetAccountRouterForTests();
	state.settings = {};
});

describe("Auto for agy accounts", () => {
	it("picks by the quota family of the launch model", async () => {
		setup([account("a"), account("b")], [
			dump("a", { "gemini-5h": 10, "gemini-weekly": 10, "3p-5h": 85, "3p-weekly": 10 }),
			dump("b", { "gemini-5h": 60, "gemini-weekly": 10, "3p-5h": 10, "3p-weekly": 10 }),
		]);
		expect((await pickAutoAccount({ kind: "agy", reservationKey: "k1", model: "gemini-4-neon-high" })).accountId).toBe("a");
		expect((await pickAutoAccount({ kind: "agy", reservationKey: "k2", model: "claude-sonnet-5" })).accountId).toBe("b");
		expect((await previewAutoAccount({ kind: "agy" })).accountId).toBe("a");
	});

	it("honours the app-wide and the project's exclusions", async () => {
		setup([account("a"), account("b"), account("c")], [dump("a", { "gemini-5h": 5, "gemini-weekly": 5 }), dump("b", { "gemini-5h": 20, "gemini-weekly": 5 }), dump("c", { "gemini-5h": 40, "gemini-weekly": 5 })]);
		state.settings = { autoAccountExclusions: ["a"] };
		expect((await pickAutoAccount({ kind: "agy", reservationKey: "x1" })).accountId).toBe("b");
		expect((await pickAutoAccount({ kind: "agy", exclusions: ["b"], reservationKey: "x2" })).accountId).toBe("c");
	});

	it("throws, never falling back, when every account is out of room", async () => {
		setup([account("a")], [dump("a", { "gemini-5h": 97, "gemini-weekly": 30 })]);
		const error = await pickAutoAccount({ kind: "agy", reservationKey: "z" }).catch((e) => e);
		expect(error).toBeInstanceOf(NoEligibleAccountError);
		expect((error as NoEligibleAccountError).earliestResetAt).toBeGreaterThan(Date.now());
	});

	it("defers a launch until the reset of the family its model uses", async () => {
		setup([account("a")], [dump("a", { "gemini-5h": 97, "gemini-weekly": 30, "3p-5h": 10, "3p-weekly": 10 })]);
		expect(await autoLaunchDeferral(project, [{ accountId: "auto" }], [{ kind: "agy", model: "gemini-4-neon-high" }])).toBeGreaterThan(Date.now());
		expect(await autoLaunchDeferral(project, [{ accountId: "auto" }], [{ kind: "agy", model: "claude-sonnet-5" }])).toBeNull();
	});

	it("leaves launches on the system login when Auto is the saved default but no managed agy account exists", async () => {
		setup([], []);
		state.settings = { autoAccountDefault: { agy: true } };
		expect(await isAutoAccountDefault("agy")).toBe(false);
		expect(await autoLaunchDeferral(project, [{ accountId: undefined }], [{ kind: "agy", model: undefined }])).toBeNull();
		setup([account("a")], []);
		expect(await isAutoAccountDefault("agy")).toBe(true);
	});

	it("keeps reservations of the two quota families apart", async () => {
		setup([account("a")], [dump("a", { "gemini-5h": 10, "gemini-weekly": 10, "3p-5h": 10, "3p-weekly": 10 })]);
		for (let i = 0; i < 3; i++) await pickAutoAccount({ kind: "agy", reservationKey: `r${i}`, model: "gemini-4-neon-high" });
		expect((await previewAutoAccount({ kind: "agy", model: "gemini-4-neon-high" })).assessed[0].reservedShort).toBeGreaterThan(0);
		expect((await previewAutoAccount({ kind: "agy", model: "claude-sonnet-5" })).assessed[0].reservedShort).toBe(0);
	});

	it("keeps hysteresis of the two quota families apart", async () => {
		setup([account("a"), account("b")], [
			dump("a", { "gemini-5h": 92, "gemini-weekly": 10, "3p-5h": 87, "3p-weekly": 10 }),
			dump("b", { "gemini-5h": 40, "gemini-weekly": 10, "3p-5h": 40, "3p-weekly": 10 }),
		]);
		expect((await pickAutoAccount({ kind: "agy", reservationKey: "h1", model: "gemini-4-neon-high" })).accountId).toBe("b");
		// 87% is below the hot line; a gemini-cooled flag must not read it as still cooling.
		const preview = await previewAutoAccount({ kind: "agy", model: "claude-sonnet-5" });
		expect(preview.assessed.find((a) => a.id === "a")?.status).toBe("eligible");
	});
});
