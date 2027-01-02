import { useMemo } from "react";
import { isAutoAccountId } from "../../shared/agent-accounts";
import { type LiveModel, liveSelectorRef, parseLiveModelConfigId } from "../../shared/agent-live-models";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import type { HarnessAccountInfo, HarnessAccountsState } from "../../shared/harness-accounts";
import { choiceOf } from "../../shared/provider-subscriptions";
import type { HarnessComposerAccount, HarnessModelRef } from "../../shared/harness-conversation";
import type { HarnessAutoPreview } from "../../shared/harness-usage";
import type { LaunchVariant } from "../../shared/types";
import { useHarnessAccounts } from "./use-harness-accounts";
import { useAutoPreviews } from "./auto-previews";
import { autoEntries, type LaunchAccount, launchProblem, type LaunchProblem, launchRoute } from "./launch-routes";
import { type AccountModelList, useHarnessModelLists } from "./model-lists";
import { modelEntries, type ModelEntry, modelKey, type ModelRoute, modelsForSignIn, type ModelScope, onePerRegionModel, scopeOf } from "./model-routes";

const NO_ACCOUNTS: HarnessComposerAccount[] = [];

/** As the host hands them to a chat (`harnessComposerAccounts`). */
const composerAccount = (account: HarnessAccountInfo): HarnessComposerAccount => ({
	id: account.id,
	label: account.label,
	...(account.named ? { named: account.named } : {}),
	signedIn: account.signIns.length > 0,
	signIns: account.signIns,
});

export function launchModelOf(configId: string | null | undefined): HarnessModelRef | null {
	return liveSelectorRef(configId ? parseLiveModelConfigId(configId)?.selector : undefined);
}

function launchAccount(accounts: readonly HarnessComposerAccount[], state: HarnessAccountsState | null, stored: string | null | undefined, model: HarnessModelRef | null): LaunchAccount {
	const choices = state?.providers ?? {};
	const accountId = stored || (model && state ? choiceOf(choices, model.provider).accountId : null);
	return { stored, account: accounts.find((account) => account.id === accountId) ?? null, auto: isAutoAccountId(accountId), ...(stored ? {} : { bySettings: choices }) };
}

/** What one dev3 launch row stands on: its account, that account's models, and how the picked one runs. */
export interface Dev3Launch {
	/** Null until the accounts are read. */
	accounts: HarnessComposerAccount[] | null;
	lists: AccountModelList[];
	current: LaunchAccount;
	entries: ModelEntry[];
	model: HarnessModelRef | null;
	entry: ModelEntry | null;
	route: ModelRoute | null;
	/** The sign-in the launch runs on, whose models the Model field lists; null for Auto and while no account is picked. */
	scope: ModelScope | null;
	/** What that sign-in runs, or Auto could; every account's while none is picked. */
	ownEntries: ModelEntry[];
	/** `ownEntries` as the Model field's rows; null until their account answered. */
	ownModels: LiveModel[] | null;
	/** Every account's models as rows; null until any account answered. */
	models: LiveModel[] | null;
	/** The same with a Bedrock model once per region. */
	everyModel: LiveModel[] | null;
	/** Every signed-in account answered or failed. */
	settled: boolean;
}

interface Row {
	accountId?: string | null;
	configId: string | null;
}

function launchOf(state: HarnessAccountsState | null, accounts: HarnessComposerAccount[], lists: AccountModelList[], { accountId, configId }: Row): Dev3Launch {
	const model = launchModelOf(configId);
	const current = launchAccount(accounts, state, accountId, model);
	const entries = modelEntries(lists, current.account ? { accountId: current.account.id, model } : null);
	const entry = model ? (entries.find((candidate) => candidate.key === modelKey(model)) ?? null) : null;
	const route = launchRoute(entry, current, model);
	const liveModel = (candidate: ModelEntry): LiveModel => {
		const picked = candidate.key === entry?.key && model ? model : candidate.option;
		const mine = candidate.routes.find((item) => item.account.id === current.account?.id);
		const { thinkingLevels } = (candidate.key === entry?.key ? route : mine)?.option ?? candidate.option;
		return {
			selector: `${picked.provider}/${picked.id}`,
			provider: picked.provider,
			id: picked.id,
			name: candidate.hint && candidate.hint !== candidate.section ? `${candidate.label} · ${candidate.hint}` : candidate.label,
			...(thinkingLevels ? { thinkingLevels } : {}),
			...(mine?.option.isDefault ? { isDefault: true as const } : {}),
		};
	};
	const ownList = lists.find((list) => list.account.id === current.account?.id);
	const scope = current.account && scopeOf(current.account, model?.provider ?? ownList?.models?.find((option) => option.isDefault)?.provider);
	const ownEntries = current.auto ? autoEntries(entries) : scope ? modelEntries(modelsForSignIn(lists, scope), { accountId: scope.accountId, model }) : entries;
	const rowsOf = (from: ModelEntry[]) => onePerRegionModel(from, entry, current.account?.id ?? null).map(liveModel);
	const signedIn = lists.filter((list) => list.account.signedIn);
	const answered = signedIn.some((list) => list.status === "ready");
	return {
		accounts: state && accounts, lists, current, entries, model, entry, route, scope, ownEntries,
		ownModels: (scope ? ownList?.models : answered) ? rowsOf(ownEntries) : null,
		models: answered ? rowsOf(entries) : null,
		everyModel: answered ? entries.map(liveModel) : null,
		settled: !!state && signedIn.every((list) => list.status !== "loading"),
	};
}

function useAccountLists(enabled: boolean): { state: HarnessAccountsState | null; accounts: HarnessComposerAccount[]; lists: AccountModelList[] } {
	const state = useHarnessAccounts(enabled);
	const accounts = useMemo(() => state?.accounts.map(composerAccount) ?? NO_ACCOUNTS, [state]);
	return { state, accounts, lists: useHarnessModelLists(accounts, enabled) };
}

export function useDev3Launch(enabled: boolean, row: Row): Dev3Launch {
	const { state, accounts, lists } = useAccountLists(enabled);
	const { accountId, configId } = row;
	return useMemo(() => launchOf(state, accounts, lists, { accountId, configId }), [state, accounts, lists, accountId, configId]);
}

export function dev3LaunchProblem(launch: Dev3Launch, preview: HarnessAutoPreview | null): LaunchProblem | null {
	return launch.accounts ? launchProblem({ ...launch, accounts: launch.accounts, preview }) : null;
}

/** True when some dev3 row is known not to start as it stands. The row's Account field says why; the dialog blocks Launch. */
export function useDev3LaunchBlocked(rows: ReadonlyArray<Pick<LaunchVariant, "agentId" | "accountId" | "configId" | "harnessThinkingLevel">>, projectId?: string): boolean {
	const dev3Rows = rows.filter((row) => row.agentId === DEV3_AGENT_ID);
	const { state, accounts, lists } = useAccountLists(dev3Rows.length > 0);
	const previews = useAutoPreviews(dev3Rows.map((row) => {
		const model = launchModelOf(row.configId);
		return model && launchAccount(accounts, state, row.accountId, model).auto ? { model, thinkingLevel: row.harnessThinkingLevel, projectId } : null;
	}));
	return dev3Rows.some((row, index) => dev3LaunchProblem(launchOf(state, accounts, lists, row), previews[index]) !== null);
}
