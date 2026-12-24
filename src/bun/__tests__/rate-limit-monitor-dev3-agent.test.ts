import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRateLimitSnapshot } from "../../shared/rate-limits";

const mocks = vi.hoisted(() => ({ tracking: true, stored: [] as AgentRateLimitSnapshot[] }));

vi.mock("../harness/account-limits", () => ({ readAllAccountLimits: () => mocks.stored }));
vi.mock("../model-catalog-store", () => ({ loadModelCatalog: () => ({ providers: [], models: [] }), loadProviderKeys: () => ({}) }));
vi.mock("../settings", () => ({ loadSettings: async () => ({ agentRateLimitTracking: mocks.tracking }) }));
vi.mock("../agent-accounts", () => ({ claudeAccountForIdentity: () => null, listClaudeAccountDirs: () => [], listCodexAccountDirs: () => [] }));
vi.mock("../codex-rate-limits", () => ({ fetchCodexRateLimitSnapshot: async () => null }));
vi.mock("../data", () => ({ loadProjects: async () => [], loadTasks: async () => [], loadVirtualProjects: async () => [] }));

import { getAgentRateLimitsReport, pushDev3AgentLimits, startRateLimitMonitor, stopRateLimitMonitor } from "../rate-limit-monitor";

const reading = (usedPercent: number, resetsAt: number): AgentRateLimitSnapshot => ({ source: "claude", accountId: "acc-1", capturedAt: Date.now(), windows: [{ id: "five_hour", usedPercent, resetsAt, windowMinutes: 300 }], creditsBalance: null, monthlyCredits: null, planType: null });

beforeEach(() => {
	mocks.tracking = true;
	mocks.stored = [];
	vi.stubEnv("CODEX_HOME", "/nonexistent-dev3-test-codex-home");
});

afterEach(() => {
	stopRateLimitMonitor();
	vi.unstubAllEnvs();
});

describe("dev3 Agent limits in the report", () => {
	it("pushes a reply's limits at once, apart from the terminal agents' readings", async () => {
		const push = vi.fn();
		startRateLimitMonitor(push);
		await getAgentRateLimitsReport();
		mocks.stored = [reading(42, Date.now() + 60_000)];
		pushDev3AgentLimits();
		expect(push).toHaveBeenCalledOnce();
		const [name, report] = push.mock.calls[0];
		expect(name).toBe("agentRateLimitsUpdated");
		expect(report.dev3Agent).toMatchObject([{ accountId: "acc-1", windows: [{ usedPercent: 42 }] }]);
		expect(report.snapshots.some((s: AgentRateLimitSnapshot) => s.accountId === "acc-1")).toBe(false);
	});

	it("pushes nothing for a reply that left the readings as they were: another provider's, or one with tracking just switched off", async () => {
		const push = vi.fn();
		startRateLimitMonitor(push);
		mocks.stored = [reading(42, Date.now() + 60_000)];
		await getAgentRateLimitsReport();
		pushDev3AgentLimits();
		mocks.tracking = false;
		pushDev3AgentLimits();
		expect(push).not.toHaveBeenCalled();
	});

	it("reads a window past its reset as unused", async () => {
		mocks.stored = [reading(97, Date.now() - 1_000)];
		expect((await getAgentRateLimitsReport()).dev3Agent?.[0].windows[0].usedPercent).toBe(0);
	});

	it("clears the old limits from the screen once they are forgotten", async () => {
		const push = vi.fn();
		startRateLimitMonitor(push);
		mocks.stored = [reading(42, Date.now() + 60_000)];
		await getAgentRateLimitsReport();
		mocks.stored = [];
		pushDev3AgentLimits();
		expect(push.mock.lastCall?.[1].dev3Agent).toEqual([]);
	});

	it("shows nothing while limit tracking is off", async () => {
		const push = vi.fn();
		startRateLimitMonitor(push);
		mocks.stored = [reading(42, Date.now() + 60_000)];
		await getAgentRateLimitsReport();
		mocks.tracking = false;
		expect((await getAgentRateLimitsReport()).dev3Agent).toBeUndefined();
		pushDev3AgentLimits();
		expect(push).not.toHaveBeenCalled();
	});
});
