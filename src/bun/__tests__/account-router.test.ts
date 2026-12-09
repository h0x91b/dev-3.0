import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAccount, AgentAccountsState } from "../../shared/agent-accounts";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport } from "../../shared/rate-limits";
import type { Project } from "../../shared/types";

const state = vi.hoisted(() => ({ accounts: null as unknown, report: null as unknown, settings: {} as Record<string, unknown>, env: {} as Record<string, string> }));

vi.mock("../agent-accounts", () => ({ listAgentAccounts: vi.fn(async () => state.accounts) }));
vi.mock("../rate-limit-monitor", () => ({
	getCachedRateLimitsReport: vi.fn(() => state.report),
	getAgentRateLimitsReport: vi.fn(async () => state.report),
}));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => state.settings) }));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => state.env) }));

import {
	NoEligibleAccountError,
	autoLaunchDeferral,
	autoRoutingContext,
	pickAutoAccount,
	previewAutoAccount,
	releaseAccountReservation,
	resetAccountRouterForTests,
} from "../account-router";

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
	};
	state.accounts = accountsState;
	state.report = { snapshots, generatedAt: Date.now() } satisfies AgentRateLimitsReport;
}

const project = { id: "p1", path: "/repo", autoAccountExclusions: [] } as unknown as Project;

beforeEach(() => {
	resetAccountRouterForTests();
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

	it("routes concurrent picks against each other's reservations", async () => {
		setup([account("a"), account("b")], [snapshot("a", 20), snapshot("b", 21)]);
		const picks = await Promise.all([0, 1].map((i) => pickAutoAccount({ kind: "claude", reservationKey: `c${i}` })));
		expect(picks.map((p) => p.accountId).sort()).toEqual(["a", "b"]);
	});

	it("drops a released reservation", async () => {
		setup([account("a"), account("b")], [snapshot("a", 20), snapshot("b", 24)]);
		expect((await pickAutoAccount({ kind: "claude", reservationKey: "x" })).accountId).toBe("a");
		releaseAccountReservation("x");
		expect((await previewAutoAccount({ kind: "claude" })).accountId).toBe("a");
	});

	it("previews without reserving", async () => {
		setup([account("a"), account("b")], [snapshot("a", 20), snapshot("b", 24)]);
		await previewAutoAccount({ kind: "claude" });
		await previewAutoAccount({ kind: "claude" });
		expect((await pickAutoAccount({ kind: "claude", reservationKey: "y" })).accountId).toBe("a");
	});

	it("keeps one harness's reservations off the other harness's system login", async () => {
		const accountsState: AgentAccountsState = {
			claude: { accounts: [], activeId: null, systemConfigDir: "/h/.claude", systemIdentity: { email: "c@x", organization: null, plan: null, planLabel: null, accountId: "uuid-c" } },
			codex: { accounts: [], activeId: null, currentIdentity: { email: "x@x", organization: null, plan: null, planLabel: null, accountId: "uuid-x" } },
			omp: { accounts: [], activeId: null },
			pi: { accounts: [], activeId: null },
		};
		state.accounts = accountsState;
		state.report = { snapshots: [], generatedAt: Date.now() } satisfies AgentRateLimitsReport;
		for (let i = 0; i < 3; i++) await pickAutoAccount({ kind: "claude", reservationKey: `s${i}` });
		const codex = await previewAutoAccount({ kind: "codex" });
		expect(codex.assessed[0].reservedShort).toBe(0);
		expect((await previewAutoAccount({ kind: "claude" })).assessed[0].reservedShort).toBeGreaterThan(0);
	});

	it("never falls back to an API profile", async () => {
		setup([account("a"), account("api", { auth: "api", identity: null })], [snapshot("a", 95)]);
		await expect(pickAutoAccount({ kind: "claude", reservationKey: "z" })).rejects.toBeInstanceOf(NoEligibleAccountError);
	});

	it("ranks only the logins the launch can use, and reserves only the pick", async () => {
		setup([account("a"), account("b")], [snapshot("a", 10), snapshot("b", 40)]);
		const canUse = vi.fn(async (id: string | null) => id === "b");
		expect((await pickAutoAccount({ kind: "claude", reservationKey: "f1", canUse })).accountId).toBe("b");
		const preview = await previewAutoAccount({ kind: "claude" });
		expect(preview.assessed.find((a) => a.id === "a")?.reservedShort).toBe(0);
	});

	it("judges a login another one duplicates on its own, so a usable twin is not deduped away", async () => {
		const twin = { identity: { email: "a@x", organization: "org", plan: "default_claude_max_5x", planLabel: "Max 5x", accountId: "uuid-a" } };
		setup([account("a"), account("a-twin", twin)], [snapshot("a", 10), snapshot("a-twin", 30)]);
		expect((await pickAutoAccount({ kind: "claude", reservationKey: "f2", canUse: (id) => id === "a-twin" })).accountId).toBe("a-twin");
	});

	it("fails like an exhausted pool when no login passes the filter", async () => {
		setup([account("a"), account("b")], [snapshot("a", 10), snapshot("b", 40)]);
		await expect(pickAutoAccount({ kind: "claude", reservationKey: "f3", canUse: () => false })).rejects.toMatchObject({ reason: "conversation", message: "Auto has no claude account that can see this conversation" });
	});

	it("never asks the filter about a metered or excluded login", async () => {
		setup([account("a"), account("api", { auth: "api", identity: null }), account("x")], [snapshot("a", 10), snapshot("x", 10)]);
		const canUse = vi.fn(async (_id: string | null) => true);
		await pickAutoAccount({ kind: "claude", exclusions: ["x"], reservationKey: "f5", canUse });
		expect(canUse.mock.calls.map(([id]) => id)).toEqual(["a"]);
	});

	it("blames the limits when a login that can see the conversation is merely hot", async () => {
		setup([account("a"), account("b")], [snapshot("a", 10), snapshot("b", 95)]);
		await expect(pickAutoAccount({ kind: "claude", reservationKey: "f4", canUse: (id) => id === "b" })).rejects.toMatchObject({ reason: "limits" });
	});

	it("blames the conversation when no login can see it, even if every one is hot", async () => {
		setup([account("a"), account("b")], [snapshot("a", 95), snapshot("b", 96)]);
		await expect(pickAutoAccount({ kind: "claude", reservationKey: "f6", canUse: () => false })).rejects.toMatchObject({ reason: "conversation" });
	});

	it("leaves the cooling of logins a filtered pick skipped as it was", async () => {
		setup([account("a"), account("b")], [snapshot("a", 95), snapshot("b", 60)]);
		expect((await pickAutoAccount({ kind: "claude", reservationKey: "c1" })).accountId).toBe("b");
		releaseAccountReservation("c1");
		// Between the readmit and the hot line: `a` stays out only while it is still cooling.
		setup([account("a"), account("b")], [snapshot("a", 87), snapshot("b", 89)]);
		expect((await pickAutoAccount({ kind: "claude", reservationKey: "c2", canUse: (id) => id === "b" })).accountId).toBe("b");
		releaseAccountReservation("c2");
		expect((await pickAutoAccount({ kind: "claude", reservationKey: "c3" })).accountId).toBe("b");
	});

	it("honours the project's exclusions", async () => {
		setup([account("a"), account("b")], [snapshot("a", 10), snapshot("b", 40)]);
		expect((await pickAutoAccount({ kind: "claude", exclusions: ["a"], reservationKey: "e" })).accountId).toBe("b");
	});

	it("honours the app-wide exclusions on top of the project's", async () => {
		setup([account("a"), account("b"), account("c")], [snapshot("a", 10), snapshot("b", 20), snapshot("c", 40)]);
		state.settings = { autoAccountExclusions: ["a"] };
		expect((await pickAutoAccount({ kind: "claude", reservationKey: "g1" })).accountId).toBe("b");
		expect((await pickAutoAccount({ kind: "claude", exclusions: ["b"], reservationKey: "g2" })).accountId).toBe("c");
		const preview = await previewAutoAccount({ kind: "claude" });
		expect(preview.assessed.find((a) => a.id === "a")?.status).toBe("excluded");
	});
});

describe("autoRoutingContext", () => {
	it("flags a project that pins its own Claude config dir", async () => {
		state.env = { CLAUDE_CONFIG_DIR: "/work/.claude-work" };
		expect((await autoRoutingContext(project, "k")).claudeConfigPinned).toBe(true);
		state.env = {};
		expect((await autoRoutingContext({ ...project, autoAccountExclusions: ["b"] } as Project, "k")).exclusions).toEqual(["b"]);
	});
});

describe("autoLaunchDeferral", () => {
	it("returns the earliest reset when every Auto variant is blocked", async () => {
		setup([account("a")], [snapshot("a", 95)]);
		const at = await autoLaunchDeferral(project, [{ accountId: "auto" }], ["claude"]);
		expect(at).toBeGreaterThan(Date.now());
	});

	it("leaves launches that can go now, explicit picks and non-routable harnesses alone", async () => {
		setup([account("a")], [snapshot("a", 95)]);
		expect(await autoLaunchDeferral(project, [{ accountId: "a" }], ["claude"])).toBeNull();
		expect(await autoLaunchDeferral(project, [{ accountId: "auto" }], [null])).toBeNull();
		expect(await autoLaunchDeferral(project, [{ accountId: undefined }], ["claude"])).toBeNull();
		setup([account("a")], [snapshot("a", 30)]);
		expect(await autoLaunchDeferral(project, [{ accountId: "auto" }], ["claude"])).toBeNull();
	});

	it("follows a default set to Auto", async () => {
		state.settings = { autoAccountDefault: { claude: true } };
		setup([account("a")], [snapshot("a", 95)]);
		expect(await autoLaunchDeferral(project, [{ accountId: undefined }], ["claude"])).not.toBeNull();
	});
});
