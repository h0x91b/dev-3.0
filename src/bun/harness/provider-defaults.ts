/** What a new dev3 task starts from: each provider's setting over what the earlier single default meant, read as both are stored now. */
import { isAutoAccountId } from "../../shared/agent-accounts";
import { onAutoSubscription, parseDev3ConfigId } from "../../shared/dev3-agent";
import { providerFamily } from "../../shared/harness-accounts";
import { paysBy, type ProviderChoices, providerChoices, startingSubscriptions, subscribes, type TaskSubscriptions } from "../../shared/provider-subscriptions";
import type { Task } from "../../shared/types";
import { createLogger } from "../logger";
import { loadSettingsSync } from "../settings";
import { harnessComposerAccounts, harnessKeyPrint } from "./accounts";

const log = createLogger("harness-accounts");

type Accounts = Parameters<typeof providerChoices>[1];

/** `saved`: only what the user chose per provider. */
export function providerDefaults(accounts: Accounts, defaultId: string | null): { choices: ProviderChoices; saved: ProviderChoices } {
	const { dev3ProviderAccounts: saved = {}, defaultLaunchAccountId } = loadSettingsSync();
	return { choices: providerChoices(saved, accounts, { auto: isAutoAccountId(defaultLaunchAccountId), accountId: defaultId }), saved };
}

export function readProviderDefaults(): { accounts: ReturnType<typeof harnessComposerAccounts>["accounts"]; choices: ProviderChoices; saved: ProviderChoices } {
	const { accounts, activeId } = harnessComposerAccounts();
	return { accounts, ...providerDefaults(accounts, activeId) };
}

type Starting = Pick<Partial<Task>, "configId" | "accountId" | "accountLabel" | "accountPick" | "harnessPayment">;

/**
 * What a task keeps of every provider's setting from its start on; the account it starts on stands over the setting of
 * that provider. Null while the accounts cannot be read: the first turn tries again. `early`: the task started before
 * it kept any of this, so no key set since pays for its subagents unasked.
 */
export function subscriptionsAtStart(task: Starting, { early = false } = {}): TaskSubscriptions | null {
	try {
		const { accounts, choices, saved } = readProviderDefaults();
		const kept: TaskSubscriptions = Object.fromEntries(Object.entries(startingSubscriptions(choices, saved, accounts)).map(([family, entry]) => {
			const helpers = entry.mode === "key" && !early ? harnessKeyPrint(entry.accountId as string, family) : null;
			return [family, { ...entry, ...(helpers ? { helpers } : {}) }];
		}));
		const { accountId, accountLabel, harnessPayment } = task;
		const provider = parseDev3ConfigId(task.configId)?.model?.provider ?? (harnessPayment?.accountId === accountId ? harnessPayment?.provider : undefined);
		if (!accountId || isAutoAccountId(accountId) || !provider) return kept;
		const family = providerFamily(provider);
		const account = accounts.find(({ id }) => id === accountId);
		const key = harnessPayment?.accountId === accountId ? harnessPayment.kind === "api" : !subscribes(account, family) && paysBy(account, family, true);
		const label = account?.label ?? accountLabel;
		const set = kept[family];
		const settled = { ...(set?.settled ? { settled: true as const } : {}), ...(key && set?.helpers && set.accountId === accountId ? { helpers: set.helpers } : {}) };
		return { ...kept, [family]: { mode: onAutoSubscription({ accountId, accountPick: task.accountPick }) ? "auto" : key ? "key" : "picked", accountId, ...(label ? { label } : {}), ...settled } };
	} catch (error) {
		log.warn("Could not read what a task starts from", { error: String(error) });
		return null;
	}
}
