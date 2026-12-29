import { dev3Start } from "../shared/coordinator-launch";
import { DEV3_AGENT, DEV3_LAUNCH_OFF_ERROR, DEV3_MODE_ASK_CHANGES, dev3ConfigId, isDev3Variant, isUnstartedTask, parseDev3ConfigId, storedDev3Config } from "../shared/dev3-agent";
import { modelOnAccount, type HarnessModelRef } from "../shared/harness-conversation";
import { isCoordinatorTask, type LaunchVariant, type Task } from "../shared/types";
import { accountModels } from "./coordinator-dev3-readiness";
import { harnessComposerAccounts } from "./harness/accounts";
import { isOwnHarnessEnabled } from "./harness-visibility";
import { createLogger } from "./logger";
import { loadSettings } from "./settings";
import { OWN_AGENT_FULL_NAME } from "../shared/own-agent-name";

const log = createLogger("dev3-suggestion");

/** What is known of the task a launch request names; a task about to be created has no status yet. */
export type SuggestionTarget = Partial<Pick<Task, "seq" | "status" | "worktreePath" | "agentId" | "configId" | "foreignCode" | "foreignBypass" | "taskType">>;

type Accounts = ReturnType<typeof harnessComposerAccounts>["accounts"];

/** An unreadable registry says nothing: the dialog and the first turn name the trouble. */
function readAccounts(): Accounts | null {
	try {
		return harnessComposerAccounts().accounts;
	} catch (error) {
		log.warn("Could not check the accounts of a suggested dev3 launch", { error: String(error) });
		return null;
	}
}

/** The account stays the user's pick, so a model is refused only when every signed-in account's list lacks it. */
async function noAccountRuns(model: HarnessModelRef, accounts: Accounts): Promise<boolean> {
	const lists = await Promise.all(accounts.map(async (account) => ({ account, models: await accountModels(account.id) })));
	return lists.every(({ account, models }) => models !== null && !modelOnAccount(models, model, account.signIns));
}

/** `--agent builtin-dev3 [--config <id>]` as the launch dialog's preselection. Never carries an account: that is the user's pick. */
export async function dev3LaunchSuggestion(configId: string | null | undefined, target: SuggestionTarget = {}): Promise<LaunchVariant> {
	if (!isOwnHarnessEnabled()) throw new Error(DEV3_LAUNCH_OFF_ERROR);
	if (target.status && !isDev3Variant(target) && !isUnstartedTask({ status: target.status, worktreePath: target.worktreePath ?? null })) {
		throw new Error(`Task ${target.seq} already ran in a terminal, so it cannot start on ${OWN_AGENT_FULL_NAME.en}. Pick another agent.`);
	}
	const named = configId ? parseDev3ConfigId(configId) : null;
	if (configId && !named) throw new Error(`Unknown config "${configId}" for agent "${DEV3_AGENT.id}" — see dev3 agent list.`);
	const signedIn = readAccounts()?.filter((account) => account.signedIn);
	if (signedIn && !signedIn.length) throw new Error(`${OWN_AGENT_FULL_NAME.en}, is not signed in. Add an account in Settings → Accounts, or pick another agent.`);
	if (named?.model && signedIn && await noAccountRuns(named.model, signedIn)) {
		throw new Error(`No account of ${OWN_AGENT_FULL_NAME.en}, offers the model "${named.model.provider}/${named.model.id}".`);
	}
	const start = dev3Start(await loadSettings(), { coordinator: isCoordinatorTask(target), foreignCode: target.foreignCode });
	return { agentId: DEV3_AGENT.id, configId: configId ?? storedDev3Config(target) ?? start.configId };
}

/**
 * The dev3 run a waiting task follows, on that run's real mode and model. Throws the reason it cannot start: another agent
 * never takes over by itself. Someone else's code starts in Ask: nobody picked a looser mode for this task.
 */
export async function dev3FollowUp(prereq: SuggestionTarget, inherited: LaunchVariant, task: SuggestionTarget): Promise<LaunchVariant> {
	const { configId } = await dev3LaunchSuggestion(storedDev3Config(prereq), task);
	return { ...inherited, configId: task.foreignCode ? dev3ConfigId(DEV3_MODE_ASK_CHANGES, parseDev3ConfigId(configId)?.model ?? null) : configId };
}
