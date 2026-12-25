import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));

import { createHarnessAccountDir, defaultHarnessAccountsRoot, harnessAccountDir, registerHarnessAccount } from "../harness/accounts";
import { imageGenSettingFile } from "../harness/image-gen-setting-store";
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
});
