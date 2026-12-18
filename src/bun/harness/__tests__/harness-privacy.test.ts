/**
 * AGENTS.md (Telemetry): every flag that keeps the embedded pi quiet must stay. Dropping any one
 * of them fails here; the contract test's `worker-env` scenario proves they reach a real turn.
 */
import { describe, expect, it } from "vitest";
import { harnessToolEnv, harnessWorkerEnv } from "../account-worker";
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

	it("hides every shell credential from pi, on the real board as on a scoped QA board or in a test", () => {
		const shell = {
			PATH: "/patched/bin",
			HOME: "/home/u",
			OPENAI_API_KEY: "sk-user",
			GEMINI_API_KEY: "g-user",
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
		for (const marker of [{}, { DEV3_QA_SCOPE: "0" }, { DEV3_QA_SCOPE: "seeded" }, { VITEST: "true" }]) {
			const env = harnessWorkerEnv({ ...shell, ...marker }, account, "/scope/accounts/a");
			for (const key of Object.keys(shell).filter((key) => key !== "PATH" && key !== "HOME" && !(key in account))) {
				expect(env, `${JSON.stringify(marker)} keeps ${key}`).not.toHaveProperty(key);
			}
			// What the account itself carries is the one credential a turn may use.
			expect(env).toMatchObject({ PATH: "/patched/bin", HOME: "/home/u", ...account, PI_CODING_AGENT_DIR: "/scope/accounts/a", ...PI_PRIVACY_ENV });
		}
	});

	it("hands the hidden credentials back to a turn's commands on the real board only, never the user's PI_ settings", () => {
		const shell = { PATH: "/bin", OPENAI_API_KEY: "sk-user", GITHUB_TOKEN: "gh-user", AWS_PROFILE: "work", PI_SOME_USER_SETTING: "x" };
		expect(harnessToolEnv(shell)).toEqual({ OPENAI_API_KEY: "sk-user", GITHUB_TOKEN: "gh-user", AWS_PROFILE: "work" });
		expect(harnessToolEnv({ ...shell, DEV3_QA_SCOPE: "0" })).toHaveProperty("GITHUB_TOKEN", "gh-user");
		expect(harnessToolEnv({ ...shell, DEV3_QA_SCOPE: "seeded" })).toEqual({});
		expect(harnessToolEnv({ ...shell, VITEST: "true" })).toEqual({});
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
