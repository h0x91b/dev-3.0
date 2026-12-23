import { useMemo } from "react";
import { isAutoAccountId } from "../../shared/agent-accounts";
import { type LiveModel, liveSelectorRef, parseLiveModelConfigId } from "../../shared/agent-live-models";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import { dev3FallbackAccount, type HarnessAccountInfo, type HarnessAccountsState, harnessAccountEmail } from "../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelRef } from "../../shared/harness-conversation";
import type { HarnessAutoPreview } from "../../shared/harness-usage";
import type { LaunchVariant } from "../../shared/types";
import { useHarnessAccounts } from "./use-harness-accounts";
import { useAutoPreviews } from "./auto-previews";
import { type LaunchAccount, launchProblem, type LaunchProblem, launchRoute } from "./launch-routes";
import { type AccountModelList, useHarnessModelLists } from "./model-lists";
import { modelEntries, type ModelEntry, modelKey, type ModelRoute } from "./model-routes";

const NO_ACCOUNTS: HarnessComposerAccount[] = [];

/** As the host hands them to a chat (`harnessComposerAccounts`). */
const composerAccount = (account: HarnessAccountInfo): HarnessComposerAccount => ({
	id: account.id,
	label: account.label,
	email: harnessAccountEmail(account),
	signedIn: account.signIns.length > 0,
	signIns: account.signIns,
});

export function launchModelOf(configId: string | null | undefined): HarnessModelRef | null {
	return liveSelectorRef(configId ? parseLiveModelConfigId(configId)?.selector : undefined);
}

function launchAccount(accounts: readonly HarnessComposerAccount[], state: HarnessAccountsState | null, stored: string | null | undefined): LaunchAccount {
	return { stored, account: stored ? (accounts.find((account) => account.id === stored) ?? null) : dev3FallbackAccount(accounts, state?.defaultId, (account) => account.signedIn) };
}

/** What one dev3 launch row stands on: every account's models, and how the picked one runs. */
export interface Dev3Launch {
	/** Null until the accounts are read. */
	accounts: HarnessComposerAccount[] | null;
	lists: AccountModelList[];
	current: LaunchAccount;
	entries: ModelEntry[];
	model: HarnessModelRef | null;
	entry: ModelEntry | null;
	route: ModelRoute | null;
	/** The Model field's rows; null until any account answered. */
	models: LiveModel[] | null;
	/** Every signed-in account answered or failed. */
	settled: boolean;
}

interface Row {
	accountId?: string | null;
	configId: string | null;
}

function launchOf(state: HarnessAccountsState | null, accounts: HarnessComposerAccount[], lists: AccountModelList[], { accountId, configId }: Row, needsImages: boolean): Dev3Launch {
	const model = launchModelOf(configId);
	const current = launchAccount(accounts, state, accountId);
	const all = modelEntries(lists, current.account ? { accountId: current.account.id, model } : null);
	const entries = needsImages ? all.flatMap((entry) => {
		const routes = entry.routes.filter((route) => route.option.images);
		return routes.length ? [{ ...entry, routes }] : [];
	}) : all;
	const entry = model ? (entries.find((candidate) => candidate.key === modelKey(model)) ?? null) : null;
	const route = launchRoute(entry, current, model);
	const models = entries.map((candidate): LiveModel => {
		const picked = candidate === entry && model ? model : candidate.option;
		const mine = candidate.routes.find((item) => item.account.id === current.account?.id);
		const { thinkingLevels } = (candidate === entry ? route : mine)?.option ?? candidate.option;
		return {
			selector: `${picked.provider}/${picked.id}`,
			provider: picked.provider,
			id: picked.id,
			name: candidate.hint && candidate.hint !== candidate.section ? `${candidate.label} · ${candidate.hint}` : candidate.label,
			...(thinkingLevels ? { thinkingLevels } : {}),
			...(mine?.option.isDefault ? { isDefault: true as const } : {}),
		};
	});
	const signedIn = lists.filter((list) => list.account.signedIn);
	return {
		accounts: state && accounts, lists, current, entries, model, entry, route,
		models: signedIn.some((list) => list.status === "ready") ? models : null,
		settled: !!state && signedIn.every((list) => list.status !== "loading"),
	};
}

function useAccountLists(enabled: boolean): { state: HarnessAccountsState | null; accounts: HarnessComposerAccount[]; lists: AccountModelList[] } {
	const state = useHarnessAccounts(enabled);
	const accounts = useMemo(() => state?.accounts.map(composerAccount) ?? NO_ACCOUNTS, [state]);
	return { state, accounts, lists: useHarnessModelLists(accounts, enabled) };
}

/** `ownOnly`: only the default account's models count, for a setting that stores no account. */
export function useDev3Launch(enabled: boolean, row: Row, { ownOnly = false, needsImages = false }: { ownOnly?: boolean; needsImages?: boolean } = {}): Dev3Launch {
	const { state, accounts, lists } = useAccountLists(enabled);
	const { accountId, configId } = row;
	return useMemo(() => {
		const own = ownOnly ? launchAccount(accounts, state, accountId).account?.id : undefined;
		return launchOf(state, accounts, ownOnly ? lists.filter((list) => list.account.id === own) : lists, { accountId, configId }, needsImages);
	}, [state, accounts, lists, accountId, configId, ownOnly, needsImages]);
}

export function dev3LaunchProblem(launch: Dev3Launch, preview: HarnessAutoPreview | null): LaunchProblem | null {
	return launch.accounts ? launchProblem({ ...launch, accounts: launch.accounts, preview }) : null;
}

/** True when some dev3 row is known not to start as it stands. The row's Account field says why; the dialog blocks Launch. */
export function useDev3LaunchBlocked(rows: ReadonlyArray<Pick<LaunchVariant, "agentId" | "accountId" | "configId" | "harnessThinkingLevel">>): boolean {
	const dev3Rows = rows.filter((row) => row.agentId === DEV3_AGENT_ID);
	const { state, accounts, lists } = useAccountLists(dev3Rows.length > 0);
	const previews = useAutoPreviews(dev3Rows.map((row) => {
		const model = launchModelOf(row.configId);
		return model && isAutoAccountId(row.accountId) ? { model, thinkingLevel: row.harnessThinkingLevel } : null;
	}));
	return dev3Rows.some((row, index) => dev3LaunchProblem(launchOf(state, accounts, lists, row, false), previews[index]) !== null);
}
