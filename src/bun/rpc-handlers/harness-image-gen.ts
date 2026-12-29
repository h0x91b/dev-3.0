/** Image generation's RPC and the one service behind it (`harness/image-gen-service.ts`). Nothing is offered while dev3 Agent is off. */
import type { HarnessImageGenView } from "../../shared/image-gen";
import { defaultHarnessAccountsRoot, harnessAccount } from "../harness/accounts";
import { CODEX_PROVIDER } from "../harness/chatgpt-catalog";
import { freshImageGenSignIn, imageGenAccounts } from "../harness/image-gen-accounts";
import { IMAGE_SERVICE_URL } from "../harness/image-gen-api";
import { ImageGenService } from "../harness/image-gen-service";
import { changeImageGenSetting, imageGenSettingFile, readImageGenSetting } from "../harness/image-gen-setting-store";
import type { HarnessImageGenHost } from "../harness/image-gen-tool";
import { harnessAccountWorker } from "../harness/runner";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { DEV3_HOME } from "../paths";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

/** A sign-in that will not renew in this time fails the call before anything is sent. */
const RENEW_TIMEOUT_MS = 30_000;

let service: ImageGenService | null = null;

/** Test-only; null: the product's own again. */
export function _setImageGenService(next: ImageGenService | null): void {
	service = next;
}

function imageGenService(): ImageGenService {
	const file = imageGenSettingFile(DEV3_HOME);
	const renew = async (accountId: string) => {
		const worker = harnessAccountWorker(await harnessAccount(accountId));
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([worker.renewSignIn(CODEX_PROVIDER), new Promise((done) => (timer = setTimeout(done, RENEW_TIMEOUT_MS)))]).finally(() => clearTimeout(timer));
	};
	service ??= new ImageGenService({
		baseUrl: IMAGE_SERVICE_URL,
		dev3Home: DEV3_HOME,
		setting: async () => readImageGenSetting(file),
		changeSetting: (change) => changeImageGenSetting(file, change),
		accounts: async () => imageGenAccounts(defaultHarnessAccountsRoot()),
		signIn: (accountId) => freshImageGenSignIn(defaultHarnessAccountsRoot(), accountId, () => renew(accountId)),
	});
	return service;
}

/** A generated original, by the id its card names. */
export const readGeneratedOriginal = (id: string) => imageGenService().readImage(id);

export function imageGenHost(ids: { projectId: string; taskId: string }): HarnessImageGenHost {
	return {
		enabled: async () => isOwnHarnessEnabled() && imageGenService().host(ids).enabled(),
		call: (...args) => imageGenService().host(ids).call(...args),
	};
}

export const harnessImageGenHandlers = {
	async getHarnessImageGen(): Promise<HarnessImageGenView | null> {
		return isOwnHarnessEnabled() ? imageGenService().view() : null;
	},
	async setHarnessImageGen(params: { enabled: boolean; accountId: string | null }): Promise<HarnessImageGenView> {
		if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_NAME} is off`);
		// Only a literal true turns it on.
		return imageGenService().change({ enabled: params.enabled === true, accountId: typeof params.accountId === "string" ? params.accountId : null });
	},
	async readHarnessGeneratedImage(params: { imageId: string }): Promise<{ dataUrl: string | null }> {
		const image = isOwnHarnessEnabled() && typeof params.imageId === "string" ? imageGenService().readImage(params.imageId) : null;
		return { dataUrl: image ? `data:${image.mimeType};base64,${image.bytes.toString("base64")}` : null };
	},
};
