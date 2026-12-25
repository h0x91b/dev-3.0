import { isAutoAccountId } from "../shared/agent-accounts";
import { type CoordinatorDev3Block, coordinatorDev3Account, coordinatorDev3Block, coordinatorDev3Default, coordinatorPrefersDev3 } from "../shared/coordinator-launch";
import { parseDev3ConfigId } from "../shared/dev3-agent";
import { dev3FallbackAccount } from "../shared/harness-accounts";
import type { HarnessModelOption } from "../shared/harness-conversation";
import type { CodingAgent, GlobalSettings, Task } from "../shared/types";
import { harnessComposerAccounts } from "./harness/accounts";
import { previewHarnessAutoAccount } from "./harness/auto-account";
import { isOwnHarnessEnabled } from "./harness-visibility";
import { createLogger } from "./logger";

const log = createLogger("coordinator-dev3");

/** A coordinator's start never waits longer than this for a model list; past it the list counts as unknown. */
const MODELS_TIMEOUT_MS = 15_000;

export async function accountModels(accountId: string): Promise<HarnessModelOption[] | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		// Lazy: the conversation module sits above the lifecycle that asks here.
		const { harnessConversationHandlers } = await import("./rpc-handlers/harness-conversation");
		return await Promise.race([
			harnessConversationHandlers.listHarnessModels({ accountId }),
			new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), MODELS_TIMEOUT_MS); }),
		]);
	} catch (error) {
		log.warn("Could not read the models a coordinator would start on", { error: String(error) });
		return null;
	} finally {
		clearTimeout(timer);
	}
}

/** Limits and missing readings pass, and the start says so itself; only a model no subscription runs is a block. */
async function autoBlock(configId: string): Promise<CoordinatorDev3Block | null> {
	const model = parseDev3ConfigId(configId)?.model;
	const preview = model && await previewHarnessAutoAccount({ model });
	return preview && (preview.ok || preview.why !== "no-account") ? null : "no-model";
}

/** Why a coordinator cannot start on dev3 with `configId` now, or null. An unreadable registry says nothing: the first turn names the trouble. */
export async function readCoordinatorDev3Block(configId: string, accountId?: string): Promise<CoordinatorDev3Block | null> {
	try {
		const { accounts, activeId } = harnessComposerAccounts();
		if (!accounts.some((entry) => entry.signedIn)) return "no-account";
		if (isAutoAccountId(accountId)) return await autoBlock(configId);
		// A picked account that is gone is never replaced by the default one.
		if (accountId && !accounts.some((entry) => entry.id === accountId)) return "signed-out";
		const defaultId = accountId ?? activeId;
		const account = dev3FallbackAccount(accounts, defaultId, (entry) => entry.signedIn);
		return coordinatorDev3Block(configId, accounts, defaultId, account?.signedIn ? await accountModels(account.id) : null);
	} catch (error) {
		log.warn("Could not check a coordinator's dev3 account", { error: String(error) });
		return null;
	}
}

/** Whether a coordinator with no agent of its own starts on dev3 now: it is on, the setting means it, and it can start. */
export async function coordinatorStartsOnDev3(settings: GlobalSettings, agents: readonly CodingAgent[] | null, task: Pick<Task, "foreignCode">): Promise<boolean> {
	if (!isOwnHarnessEnabled() || !coordinatorPrefersDev3(settings, agents)) return false;
	const block = await readCoordinatorDev3Block(coordinatorDev3Default(settings, task.foreignCode), coordinatorDev3Account(settings));
	if (block) log.info("A coordinator starts on its terminal agent instead of dev3", { block });
	return !block;
}
