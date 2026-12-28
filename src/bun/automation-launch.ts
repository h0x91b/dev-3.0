/**
 * What an automation's run starts on, settled before anything is on the board. Nobody watches it, so a dev3 Agent run
 * never takes another account, an API key nobody allowed, or a terminal agent instead: it does not start, and says why.
 * decisions/2026/12/24/automations-on-dev3-agent.md
 */
import { isAutoAccountId } from "../shared/agent-accounts";
import { automationAgentMode, automationBlockText, automationVariant } from "../shared/automation-choice";
import { coordinatorDev3Block } from "../shared/coordinator-launch";
import { isDev3Variant, launchDefault, parseDev3ConfigId } from "../shared/dev3-agent";
import { type ChatPayment, dev3FallbackAccount, paymentNow, paymentOf } from "../shared/harness-accounts";
import { modelOnAccount } from "../shared/harness-conversation";
import type { HarnessAutoPreview } from "../shared/harness-usage";
import type { AutomationAgentChoice, AutomationBlock, AutomationLaunchCheck, LaunchVariant } from "../shared/types";
import { accountModels } from "./coordinator-dev3-readiness";
import { type RoutedVariant, withRoutedDev3Launch } from "./dev3-launch-accounts";
import { harnessComposerAccounts } from "./harness/accounts";
import { previewHarnessAutoAccount } from "./harness/auto-account";
import { isOwnHarnessEnabled } from "./harness-visibility";
import { loadSettingsSync } from "./settings";
import { harnessAccountSpentUntil } from "./subscription-usage";

export class AutomationBlockedError extends Error {
	override name = "AutomationBlockedError";
	constructor(readonly block: AutomationBlock) {
		super(automationBlockText(block));
	}
}

type Route = { block: AutomationBlock | null; accountId: string | null; payer: AutomationLaunchCheck["payer"]; payment?: ChatPayment };

function autoBlock(preview: HarnessAutoPreview): AutomationBlock | null {
	if (preview.ok) return null;
	if (preview.why === "limits") return { reason: "limit", ...(preview.earliestResetAt ? { until: preview.earliestResetAt } : {}) };
	return { reason: "auto", detail: preview.message };
}

/** The account a dev3 run would use and who pays there. An unreadable registry throws: no run starts on a guess. */
async function dev3Route(choice: AutomationAgentChoice, variant: LaunchVariant, projectId?: string): Promise<Route> {
	const stop = (block: AutomationBlock, accountId: string | null = null, payer: Route["payer"] = null): Route => ({ block, accountId, payer });
	if (!isOwnHarnessEnabled()) return stop({ reason: "dev3-off" });
	const { accounts, activeId } = harnessComposerAccounts();
	const wanted = parseDev3ConfigId(variant.configId)?.model ?? null;
	if (isAutoAccountId(variant.accountId)) {
		if (!wanted) return stop({ reason: "auto" });
		return { block: autoBlock(await previewHarnessAutoAccount({ model: wanted, thinkingLevel: variant.harnessThinkingLevel ?? null, projectId })), accountId: null, payer: "subscription" };
	}
	const pinned = typeof variant.accountId === "string";
	const account = pinned ? accounts.find((each) => each.id === variant.accountId) : dev3FallbackAccount(accounts, activeId, (each) => each.signedIn);
	const known = choice.defaultAccountId;
	// Removing the default account makes the first one left the default, which nobody chose for this automation.
	if (pinned ? !account : known && account?.id !== known && !accounts.some((each) => each.id === known)) return stop({ reason: "account-removed" });
	if (!account) return stop({ reason: "no-account" });
	if (!account.signedIn) return stop({ reason: "signed-out" }, account.id);

	const models = await accountModels(account.id);
	const unusable = coordinatorDev3Block(variant.configId ?? "", [account], account.id, models);
	if (unusable) return stop({ reason: unusable }, account.id);
	const model = wanted ? ((models && modelOnAccount(models, wanted, account.signIns)) ?? wanted) : models?.find((each) => each.isDefault);
	const provider = model?.provider;
	const kind = provider ? paymentOf(account.signIns, provider) : (paymentNow(account.id, null, account.signIns)?.kind ?? null);
	if (kind === "subscription") {
		const until = provider ? harnessAccountSpentUntil(account.id, provider) : null;
		if (until) return stop({ reason: "limit", until }, account.id, kind);
	} else if (provider && !kind) {
		return stop({ reason: "signed-out" }, account.id);
	} else if (choice.apiKeyAccountId !== account.id) {
		// Not known counts as a key: only the user may say yes to one.
		return stop({ reason: "payment" }, account.id, kind);
	}
	const payment: ChatPayment = { accountId: account.id, ...(provider ? { provider } : {}), kind: kind ?? "api", at: new Date().toISOString() };
	return { block: null, accountId: account.id, payer: payment.kind, payment };
}

/** The account a default run would use now, so a save remembers which one the user meant. None under Auto, which chooses anew each run. */
export function currentDefaultAccount(): string | undefined {
	try {
		if (isAutoAccountId(launchDefault(loadSettingsSync(), true).accountId)) return undefined;
		const { accounts, activeId } = harnessComposerAccounts();
		return dev3FallbackAccount(accounts, activeId, (each) => each.signedIn)?.id;
	} catch {
		return undefined;
	}
}

/** What a run would start on right now. Starts nothing and reserves nothing. */
export async function checkAutomationLaunch(choice: AutomationAgentChoice, projectId?: string): Promise<AutomationLaunchCheck> {
	const variant = automationVariant(choice, loadSettingsSync(), isOwnHarnessEnabled());
	const { agentId, configId } = variant;
	if (!isDev3Variant(variant)) return { agentId, configId, block: null, accountId: null, payer: null };
	const { block, accountId, payer } = await dev3Route(choice, variant, projectId);
	return { agentId, configId, block, accountId, payer };
}

/** `dev3AccountId`: the account a default run used, remembered for the next one. */
export interface StartedAutomation<T> {
	result: T;
	dev3: boolean;
	defaultAccountId?: string;
}

/** Starts a run on its settled choice, or throws `AutomationBlockedError` with nothing started. */
export async function launchAutomation<T>(choice: AutomationAgentChoice, projectId: string, launch: (variant: RoutedVariant) => Promise<T>): Promise<StartedAutomation<T>> {
	const variant = automationVariant(choice, loadSettingsSync(), isOwnHarnessEnabled());
	if (!isDev3Variant(variant)) {
		// A default stays unnamed: the launch itself resolves the terminal default, as it always did.
		return { result: await launch(choice.agentId ? variant : { agentId: null, configId: null }), dev3: false };
	}
	const { block, accountId, payment } = await dev3Route(choice, variant, projectId);
	if (block) throw new AutomationBlockedError(block);
	const settled: RoutedVariant = accountId ? { ...variant, accountId, harnessPayment: payment } : variant;
	const result = await withRoutedDev3Launch([settled], { harnessThinkingLevel: undefined, projectId }, ([routed]) => launch(routed));
	return { result, dev3: true, ...(accountId && automationAgentMode(choice) === "default" ? { defaultAccountId: accountId } : {}) };
}
