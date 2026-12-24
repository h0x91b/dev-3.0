import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));

import { createHarnessAccountDir, defaultHarnessAccountsRoot, harnessAccountDir, registerHarnessAccount } from "../harness/accounts";
import { imageGenSettingFile, readImageGenSetting } from "../harness/image-gen-setting-store";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { DEV3_HOME } from "../paths";
import { harnessImageGenHandlers, imageGenHost } from "../rpc-handlers/harness-image-gen";
import { requireTestSandbox } from "../../../test-isolation";

const host = () => imageGenHost({ projectId: "p", taskId: "t" });
const clean = () => {
	requireTestSandbox();
	rmSync(imageGenSettingFile(DEV3_HOME), { force: true });
	rmSync(defaultHarnessAccountsRoot(), { recursive: true, force: true });
};

/** The product's own service, never asked for an image. */
describe("image generation in the product", () => {
	beforeEach(() => {
		clean();
		setOwnHarnessEnabled(true);
	});
	afterEach(() => {
		setOwnHarnessEnabled(false);
		clean();
	});
	const signIn = () => {
		const id = createHarnessAccountDir(defaultHarnessAccountsRoot());
		const access = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "synthetic", chatgpt_plan_type: "plus" } })).toString("base64url")}.y`;
		const file = join(harnessAccountDir(defaultHarnessAccountsRoot(), id), "auth.json");
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ "openai-codex": { type: "oauth", access, refresh: "synthetic", expires: Date.now() + 86_400_000 } }));
		registerHarnessAccount(id, "Synthetic", defaultHarnessAccountsRoot());
		return id;
	};

	it("is not there while dev3 Agent is off", async () => {
		signIn();
		setOwnHarnessEnabled(false);
		expect(await harnessImageGenHandlers.getHarnessImageGen()).toBeNull();
		expect(await host().enabled()).toBe(false);
		await expect(harnessImageGenHandlers.setHarnessImageGen({ enabled: true, accountId: null })).rejects.toThrow("dev3 Agent is off");
	});

	it("is not offered without an account, without an error", async () => {
		expect(await harnessImageGenHandlers.getHarnessImageGen()).toMatchObject({ enabled: true, accounts: [], selectedId: null });
		expect(await host().enabled()).toBe(false);
	});

	it("is on with an account, and an explicit off is kept on disk", async () => {
		const id = signIn();
		expect(await host().enabled()).toBe(true);
		expect(await harnessImageGenHandlers.setHarnessImageGen({ enabled: false, accountId: null })).toMatchObject({ enabled: false, selectedId: id, explicit: false });
		expect(readImageGenSetting(imageGenSettingFile(DEV3_HOME))).toEqual({ enabled: false });
		expect(await host().enabled()).toBe(false);
	});
});
