/**
 * AGENTS.md (Telemetry): every flag that keeps the embedded pi quiet must stay. Dropping any one
 * of them fails here; the contract test's `worker-env` scenario proves they reach a real turn.
 */
import { describe, expect, it } from "vitest";
import { harnessWorkerEnv } from "../account-worker";
import { PI_PRIVACY_ENV, PI_PRIVACY_SETTINGS } from "../privacy";
import { pinSettingsOverrides } from "../turn";

describe("pi privacy flags", () => {
	it("forces telemetry, startup network and version checks off", () => {
		expect(PI_PRIVACY_ENV).toEqual({ PI_TELEMETRY: "0", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" });
		expect(PI_PRIVACY_SETTINGS).toEqual({ enableInstallTelemetry: false });
	});

	it("wins over the user's shell and the account's own env", () => {
		const env = harnessWorkerEnv(
			{ PATH: "/patched/bin", PI_OFFLINE: "0", PI_TELEMETRY: "1", PI_CODING_AGENT_DIR: "/home/u/.pi/agent" },
			{ PI_SKIP_VERSION_CHECK: "0", OPENAI_BASE_URL: "http://proxy" },
			"/dev3/accounts/a",
		);
		expect(env).toMatchObject({
			PATH: "/patched/bin",
			OPENAI_BASE_URL: "http://proxy",
			PI_CODING_AGENT_DIR: "/dev3/accounts/a",
			...PI_PRIVACY_ENV,
		});
	});

	it("drops undefined entries instead of passing the string 'undefined'", () => {
		expect(harnessWorkerEnv({ UNSET: undefined }, undefined, "/a")).not.toHaveProperty("UNSET");
	});
});

describe("pinSettingsOverrides", () => {
	function fakeSettings() {
		let settings: Record<string, unknown> = { fromDisk: true };
		return {
			get: () => settings,
			applyOverrides(overrides: Record<string, unknown>) {
				settings = { ...settings, ...overrides };
			},
			// Like pi's SettingsManager.reload(): rebuilt from disk, overrides gone.
			async reload() {
				settings = { fromDisk: true };
			},
		};
	}

	it("re-applies the overrides after every reload, an extension's ctx.reload() included", async () => {
		const settings = fakeSettings();
		pinSettingsOverrides(settings as never, { ...PI_PRIVACY_SETTINGS });
		expect(settings.get()).toEqual({ fromDisk: true, enableInstallTelemetry: false });
		await settings.reload();
		await settings.reload();
		expect(settings.get()).toEqual({ fromDisk: true, enableInstallTelemetry: false });
	});
});
