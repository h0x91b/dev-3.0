import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogProvider } from "../../shared/model-catalog";

const mocks = vi.hoisted(() => ({
	providers: [] as CatalogProvider[],
	keys: {} as Record<string, string>,
	tracking: true,
	fetch: vi.fn(),
	warn: vi.fn(),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: vi.fn() }),
}));

vi.mock("../model-catalog-store", () => ({
	readModelCatalog: async () => ({ providers: mocks.providers, models: [] }),
	readProviderKeys: async () => mocks.keys,
}));
vi.mock("../settings", () => ({ loadSettings: async () => ({ agentRateLimitTracking: mocks.tracking }) }));
vi.mock("../agent-accounts", () => ({ readAccounts: async () => ({ claudeDirs: [], codexDirs: [], claudeApiIds: new Set(), codexIdentityIn: async () => null, claudeDir: () => "", identityIn: async () => null, claudeAccountFor: async () => null }) }));
vi.mock("../codex-rate-limits", () => ({ fetchCodexRateLimitSnapshot: async () => null }));
vi.mock("../data", () => ({ loadProjects: async () => [], loadTasks: async () => [], loadVirtualProjects: async () => [] }));

import { getAgentRateLimitsReport, stopRateLimitMonitor } from "../rate-limit-monitor";

const USAGE = {
	usages: {
		limit_5h: { used_ratio: 0.5, reset_time: "2026-11-05T11:34:44Z" },
		limit_month_total: { used_ratio: 0.1, reset_time: "2026-12-05T00:00:00Z" },
	},
};
const provider = (over: Partial<CatalogProvider> = {}): CatalogProvider => ({
	id: "kimi-1",
	kind: "custom",
	label: "Kimi Code",
	baseUrl: "https://api.example.test/coding/",
	usageSource: "kimi-code",
	...over,
});
const okResponse = () => new Response(JSON.stringify(USAGE), { status: 200 });

beforeEach(() => {
	stopRateLimitMonitor();
	mocks.providers = [];
	mocks.keys = {};
	mocks.tracking = true;
	mocks.warn.mockReset();
	mocks.fetch.mockReset().mockImplementation(async () => okResponse());
	vi.stubGlobal("fetch", mocks.fetch);
	vi.stubEnv("CODEX_HOME", "/nonexistent-dev3-test-codex-home");
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	stopRateLimitMonitor();
});

const kimiSnapshots = (r: Awaited<ReturnType<typeof getAgentRateLimitsReport>>) => r.snapshots.filter((s) => s.source === "kimi");

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** The report never waits for Kimi: let a started request finish, then read again. */
async function poll() {
	await getAgentRateLimitsReport();
	await settle();
	return getAgentRateLimitsReport();
}

const respond = (status: number, body = "{}") => mocks.fetch.mockImplementation(async () => new Response(body, { status }));

beforeEach(() => {
	mocks.providers = [provider()];
	mocks.keys = { "kimi-1": "sk-test" };
});

describe("Kimi usage in the rate-limit report", () => {
	it("reads <baseUrl>/v1/usages with the provider key as a Bearer token, without following redirects", async () => {
		const report = await poll();
		const [url, init] = mocks.fetch.mock.calls[0];
		expect(String(url)).toBe("https://api.example.test/coding/v1/usages");
		expect(init.headers).toEqual({ Authorization: "Bearer sk-test" });
		expect(init.redirect).toBe("error");
		const [snap] = kimiSnapshots(report);
		expect(snap.providerId).toBe("kimi-1");
		expect(snap.windows.map((w) => w.id)).toEqual(["five_hour", "monthly"]);
		// A provider with a stored key is not flagged as missing one.
		expect(report.usageProviders).toEqual([{ id: "kimi-1", label: "Kimi Code", source: "kimi-code" }]);
	});

	it("does not ask again within five minutes", async () => {
		await poll();
		const second = await poll();
		expect(mocks.fetch).toHaveBeenCalledTimes(1);
		expect(kimiSnapshots(second)).toHaveLength(1);
	});

	it("never carries the key into the report or the log", async () => {
		mocks.keys = { "kimi-1": "sk-secret-value" };
		respond(500, "sk-secret-value");
		const report = await poll();
		expect(JSON.stringify(report)).not.toContain("sk-secret-value");
		expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain("sk-secret-value");
	});

	it("does nothing when tracking is off", async () => {
		mocks.tracking = false;
		const report = await poll();
		expect(mocks.fetch).not.toHaveBeenCalled();
		expect(report.snapshots).toEqual([]);
		expect(report.usageProviders).toBeUndefined();
	});
});
