/**
 * One distinct id per install (seq 1470). posthog-js mints an id per renderer, so
 * without this the desktop window and a remote browser are two persons of the
 * same machine and a percentage rollout can half-enable it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { store } = vi.hoisted(() => ({ store: { settings: {} as Record<string, unknown> } }));

vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ ...store.settings })),
	loadSettingsSync: vi.fn(() => ({ ...store.settings })),
	saveSettings: vi.fn(async (next: Record<string, unknown>) => { store.settings = { ...next }; }),
}));

import { telemetryBootstrapScript, resolveAnalyticsDistinctId } from "../analytics-identity";

beforeEach(() => {
	store.settings = {};
	vi.clearAllMocks();
});

describe("analytics distinct id", () => {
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
	beforeEach(() => {
		delete process.env.DEV3_TELEMETRY;
		delete process.env.DO_NOT_TRACK;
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
