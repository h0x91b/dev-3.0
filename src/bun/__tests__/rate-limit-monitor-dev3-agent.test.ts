import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRateLimitSnapshot } from "../../shared/rate-limits";

const mocks = vi.hoisted(() => ({ tracking: true, stored: [] as AgentRateLimitSnapshot[] }));

vi.mock("../harness/account-limits", () => ({ readAllAccountLimits: () => mocks.stored, loadAllAccountLimits: async () => mocks.stored }));
vi.mock("../model-catalog-store", () => ({ readModelCatalog: async () => ({ providers: [], models: [] }), readProviderKeys: async () => ({}) }));
vi.mock("../settings", () => ({ loadSettings: async () => ({ agentRateLimitTracking: mocks.tracking }) }));
vi.mock("../agent-accounts", () => ({ readAccounts: async () => ({ claudeDirs: [], codexDirs: [], claudeApiIds: new Set(), codexIdentityIn: async () => null, claudeDir: () => "", identityIn: async () => null, claudeAccountFor: async () => null }) }));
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
});
