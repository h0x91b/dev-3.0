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

	it("keeps the user's own provider keys in a real run, like terminal pi, and drops them on a scoped QA board or in a test", () => {
		const shell = {
			PATH: "/patched/bin",
			HOME: "/home/u",
			OPENAI_API_KEY: "sk-user",
			CEREBRAS_API_KEY: "c-user",
			ANTHROPIC_OAUTH_TOKEN: "oauth-user",
			ANTHROPIC_API_KEY_ENV: "OTHER_KEY",
			GITHUB_TOKEN: "gh-user",
			COPILOT_GITHUB_TOKEN: "cp-user",
			AWS_PROFILE: "work",
			AWS_SECRET_ACCESS_KEY: "aws-user",
			AWS_WEB_IDENTITY_TOKEN_FILE: "/var/run/token",
			GOOGLE_APPLICATION_CREDENTIALS: "/home/u/gcp.json",
			GOOGLE_CLOUD_PROJECT: "proj",
			AZURE_OPENAI_API_KEY: "az-user",
			PI_SOME_USER_SETTING: "x",
		};
		const account = { OPENAI_API_KEY: "sk-account", ACCOUNT_ONLY: "1" };
		const real = harnessWorkerEnv(shell, account, "/scope/accounts/a");
		expect(real).toMatchObject({ ...shell, ...account, PI_CODING_AGENT_DIR: "/scope/accounts/a" });

		for (const marker of [{ DEV3_QA_SCOPE: "seeded" }, { VITEST: "true" }]) {
			const isolated = harnessWorkerEnv({ ...shell, ...marker }, account, "/scope/accounts/a");
			for (const key of Object.keys(shell).filter((key) => key !== "PATH" && key !== "HOME" && !(key in account))) {
				expect(isolated, `${Object.keys(marker)[0]} keeps ${key}`).not.toHaveProperty(key);
			}
			// What the scoped account itself carries is the one credential a turn may use.
			expect(isolated).toMatchObject({ PATH: "/patched/bin", HOME: "/home/u", ...account, PI_CODING_AGENT_DIR: "/scope/accounts/a", ...PI_PRIVACY_ENV });
		}
		// `DEV3_QA_SCOPE=0` is the real board.
		expect(harnessWorkerEnv({ ...shell, DEV3_QA_SCOPE: "0" }, undefined, "/a")).toHaveProperty("CEREBRAS_API_KEY", "c-user");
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
