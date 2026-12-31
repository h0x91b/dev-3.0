/**
 * One distinct id per install (seq 1470). posthog-js mints an id per renderer, so
 * without this the desktop window and a remote browser are two persons of the
 * same machine and a percentage rollout can half-enable it.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { store } = vi.hoisted(() => ({ store: { channel: "stable", settings: {} as Record<string, unknown> } }));

vi.mock("../../shared/build-info.generated", () => ({ get BUILD_CHANNEL() { return store.channel; } }));

vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ ...store.settings })),
	loadSettingsSync: vi.fn(() => ({ ...store.settings })),
	saveSettings: vi.fn(async (next: Record<string, unknown>) => { store.settings = { ...next }; }),
}));

vi.mock("../paths", () => ({
	get DEV3_HOME() { return gaHome; },
	get freshDataHome() { return fresh; },
}));

import { runAsRemoteRpc } from "../rpc-origin";
import { telemetryBootstrapScript, telemetryOptOutSync, resolveAnalyticsDistinctId, resolveGaIdentity } from "../analytics-identity";
import { requireTestSandbox } from "../../../test-isolation";

const root = requireTestSandbox();
let gaHome: string;
let fresh: boolean;

beforeEach(() => {
	fresh = true;
	store.channel = "stable";
	store.settings = {};
	// Settings are in memory; model a normal install even when Vitest lives under /tmp.
	vi.stubEnv("HOME", "/home/fixture");
	vi.stubEnv("DO_NOT_TRACK", undefined);
	vi.stubEnv("DEV3_TELEMETRY", undefined);
	vi.clearAllMocks();
});

afterEach(() => { vi.unstubAllEnvs(); });

describe("analytics distinct id", () => {
	it("lets only desktop seed GA, shares its existing id and withholds it after opt-out", async () => {
		gaHome = mkdtempSync(join(root, "ga-"));
		const remote = () => runAsRemoteRpc(async () => resolveGaIdentity("11111111-1111-4111-8111-111111111111"));
		const clientId = "22222222-2222-4222-8222-222222222222";
		expect(resolveGaIdentity(clientId)).toEqual({ clientId, firstRun: false });
		expect(await remote()).toEqual({ clientId, firstRun: false });
		store.settings.telemetryDisabled = true;
		expect(await remote()).toBeNull();
	});

	it("counts an existing headless install across origins without replacing a later desktop's id", async () => {
		gaHome = mkdtempSync(join(root, "ga-"));
		fresh = false;
		const desktop = "22222222-2222-4222-8222-222222222222";
		const first = await runAsRemoteRpc(async () => resolveGaIdentity(desktop));
		expect(first?.firstRun).toBe(false);
		expect(first?.clientId).not.toBe(desktop);
		expect(await runAsRemoteRpc(async () => resolveGaIdentity())).toEqual(first);
		expect(resolveGaIdentity(desktop)).toEqual({ clientId: desktop, firstRun: false });
	});

	it("does not count a second desktop window or cleared renderer storage as a new install", () => {
		gaHome = mkdtempSync(join(root, "ga-"));
		const first = resolveGaIdentity();
		expect(first?.firstRun).toBe(true);
		expect(resolveGaIdentity()).toEqual({ clientId: first?.clientId, firstRun: false });
	});

	it("adopts the seed the first renderer offers, so an existing person survives", async () => {
		const id = await resolveAnalyticsDistinctId("existing-posthog-id");
		expect(id).toBe("existing-posthog-id");
		expect(store.settings.analyticsDistinctId).toBe("existing-posthog-id");
	});
});

describe("renderer bootstrap script", () => {
	it("escapes the value instead of concatenating it into the script", async () => {
		await resolveAnalyticsDistinctId('id";alert(1);//');
		expect(telemetryBootstrapScript()).toBe('window.__DEV3_DISTINCT_ID__="id\\";alert(1);//";');
	});
});

describe("telemetry opt-out in the renderer bootstrap", () => {
	it("withholds identity before page scripts in source and dev builds", () => {
		store.settings.analyticsDistinctId = "desktop-id";
		for (const channel of ["", "dev"]) {
			store.channel = channel;
			expect(telemetryOptOutSync()).toBe("dev");
			expect(telemetryBootstrapScript()).toBe('window.__DEV3_TELEMETRY_OPT_OUT__="dev";');
		}
	});

	it("keeps installed apps in task terminals live but silences agent checks", () => {
		store.settings.analyticsDistinctId = "desktop-id";
		vi.stubEnv("DEV3_TASK_ID", "task");
		for (const channel of ["stable", "canary"]) {
			store.channel = channel;
			expect(telemetryBootstrapScript()).toContain("desktop-id");
			vi.stubEnv("DEV3_AGENT_PROOF", "agent");
			expect(telemetryBootstrapScript()).toBe('window.__DEV3_TELEMETRY_OPT_OUT__="qa";');
			vi.stubEnv("DEV3_AGENT_PROOF", undefined);
		}
		vi.stubEnv("HOME", join(tmpdir(), "throwaway"));
		expect(telemetryOptOutSync()).toBe("qa");
	});

	it("allows deliberate dev telemetry but never overrides consent", () => {
		store.channel = "dev";
		process.env.DEV3_TELEMETRY = "on";
		expect(telemetryOptOutSync()).toBeNull();
		expect(telemetryBootstrapScript()).toBe("window.__DEV3_TELEMETRY_OPT_OUT__=null;");
		process.env.DO_NOT_TRACK = "1";
		expect(telemetryOptOutSync()).toBe("do-not-track");
		delete process.env.DO_NOT_TRACK;
		store.settings.telemetryDisabled = true;
		expect(telemetryOptOutSync()).toBe("setting");
	});

	it("names the setting as the source and withholds the id entirely", async () => {
		await resolveAnalyticsDistinctId("desktop-id");
		store.settings.telemetryDisabled = true;
		const script = telemetryBootstrapScript();
		expect(script).toBe('window.__DEV3_TELEMETRY_OPT_OUT__="setting";');
		// The id is only ever useful to a channel that is now off, and this same
		// script is served to an unauthenticated browser by the remote server.
		expect(script).not.toContain("desktop-id");
	});

	it("lets DEV3_TELEMETRY opt out even with the setting untouched", async () => {
		await resolveAnalyticsDistinctId("desktop-id");
		process.env.DEV3_TELEMETRY = "off";
		expect(telemetryBootstrapScript()).toBe('window.__DEV3_TELEMETRY_OPT_OUT__="env";');
	});
});
