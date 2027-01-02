/**
 * Settings → Accounts → dev3 harness: the own harness's accounts and their in-app sign-in.
 * Every handler refuses while `experimentalOwnHarness` is off. The registry is `harness/accounts.ts`,
 * sign-in sessions are `harness/sign-in.ts`.
 */
import type { AwsProfileList } from "../../shared/aws-profiles";
import { type HarnessAccountsState, harnessProviderName, type HarnessSignInMethod, type HarnessSignInState, providerFamily } from "../../shared/harness-accounts";
import type { HarnessContextLimitsSetting, HarnessContextLimitsState } from "../../shared/harness-context-limits";
import type { BedrockAccount } from "../../shared/bedrock-accounts";
import { isAutoAccountId } from "../../shared/agent-accounts";
import { paysBy } from "../../shared/provider-subscriptions";
import { providerDefaults } from "../harness/provider-defaults";
import { listAwsProfiles } from "../aws-profiles";
import { addBedrockAccount, listBedrockAccounts, type NewBedrockAccount } from "../bedrock-accounts";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { signOutWithoutRuntime } from "../harness/account-dir";
import { fillProfiles } from "../harness/account-profile";
import {
	borrowCodexSignIn,
	defaultHarnessAccountsRoot,
	endBorrowOnOwnSignIn,
	harnessAccountDir,
	isRegisteredHarnessAccount,
	listHarnessAccounts,
	readHarnessContextLimits,
	readPiCompactionReserve,
	removeHarnessAccount,
	renameHarnessAccount,
	writeHarnessContextLimits,
} from "../harness/accounts";
import { borrowedOf, forgetBorrow } from "../harness/borrowed-codex";
import { forgetProfiles } from "../harness/profile-store";
import { forgetUsageReadings } from "../harness/usage-readings";
import { pushDev3AgentLimits } from "../rate-limit-monitor";
import { harnessSignInWorker, retireHarnessAccountWorker, stopHarnessAccountWorker } from "../harness/runner";
import { HarnessSignIns, type SignInDeps } from "../harness/sign-in";
import { setProviderAccount, settleStockDefaultAgent } from "./settings-config";
import { getPushMessage } from "./shared";
import { OWN_AGENT_OFF } from "../../shared/own-agent-name";

function defaultDeps(): SignInDeps {
	return {
		root: defaultHarnessAccountsRoot(),
		worker: harnessSignInWorker,
		push: (state) => getPushMessage()?.("harnessSignInChanged", state),
		accountsChanged: (accountId) => {
			endBorrowOnOwnSignIn(accountId, deps.root);
			retireHarnessAccountWorker(accountId, "a sign-in was added to its dev3 harness account");
			void forgetUsageReadings(accountId, deps.root);
			// Before the push: the old owner's terminal figures must not show on the new sign-in.
			relookUpOwners(accountId);
			pushDev3AgentLimits();
			getPushMessage()?.("harnessAccountsChanged", {});
			void settleStockDefaultAgent();
		},
	};
}

let deps = defaultDeps();
let signIns = new HarnessSignIns(deps);
let fetchProfile: typeof fetch = fetch;
/** `account:provider:token` keys already looked up this run: a failing lookup is not repeated on every list. */
const ownerLookups = new Set<string>();

/** Test-only. */
export function _setHarnessAccountsDeps(next: Partial<SignInDeps>, fetchImpl?: typeof fetch): void {
	deps = { ...defaultDeps(), ...next };
	signIns = new HarnessSignIns(deps);
	fetchProfile = fetchImpl ?? fetch;
	ownerLookups.clear();
}

/**
 * Names the owner of every sign-in whose token carries none, in the background; the views reload
 * once one lands. Resolves when every lookup is done (tests wait on it).
 */
export function lookUpHarnessOwners(): Promise<void> {
	// Queued, so a caller waiting on it also waits for a lookup an earlier call started.
	ownerQueue = ownerQueue.then(fillMissingOwners, fillMissingOwners);
	return ownerQueue;
}
let ownerQueue: Promise<void> = Promise.resolve();

async function fillMissingOwners(): Promise<void> {
	let accounts: string[];
	try {
		accounts = listHarnessAccounts(deps.root).accounts.map((a) => a.id);
	} catch {
		return;
	}
	const added = await Promise.all(accounts.map((id) => fillProfiles(id, harnessAccountDir(deps.root, id), ownerLookups, fetchProfile)));
	if (!added.some(Boolean)) return;
	getPushMessage()?.("harnessAccountsChanged", {});
	// Whose a sign-in is also says whether a terminal agent uses the same subscription.
	pushDev3AgentLimits();
}

/** A sign-in landed: it may be another person's account, so its owners are looked up again. */
function relookUpOwners(accountId: string): void {
	forgetProfiles(harnessAccountDir(deps.root, accountId));
	for (const key of [...ownerLookups]) if (key.startsWith(`${accountId}:`)) ownerLookups.delete(key);
	void lookUpHarnessOwners();
}

/** The own harness went off: every open sign-in ends with it. */
export function closeAllHarnessSignIns(): Promise<void> {
	return signIns.closeAll();
}

function requireOn(): void {
	if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF} (Settings → Advanced Experience)`);
}

function requireAccount(accountId: string): void {
	if (!isRegisteredHarnessAccount(accountId, deps.root)) throw new Error(`Unknown dev3 harness account ${accountId}`);
}

/** The registry's accounts with what new tasks use of them. */
function accountsState(): HarnessAccountsState {
	const state = listHarnessAccounts(deps.root);
	return { ...state, providers: providerDefaults(state.accounts, state.defaultId).choices };
}

function changed(): HarnessAccountsState {
	getPushMessage()?.("harnessAccountsChanged", {});
	return accountsState();
}

async function dropAccount(accountId: string): Promise<void> {
	requireAccount(accountId);
	await signIns.closeForAccount(accountId);
	await stopHarnessAccountWorker(accountId, "its dev3 harness account was removed");
	await forgetUsageReadings(accountId, deps.root);
	removeHarnessAccount(accountId, deps.root);
}

export const harnessAccountsHandlers = {
	async listHarnessAccounts(): Promise<HarnessAccountsState> {
		requireOn();
		void lookUpHarnessOwners();
		return accountsState();
	},
	async renameHarnessAccount(params: { accountId: string; label: string }): Promise<HarnessAccountsState> {
		requireOn();
		renameHarnessAccount(params.accountId, params.label, deps.root);
		return changed();
	},
	async getHarnessContextLimits(params: { accountId: string }): Promise<HarnessContextLimitsState> {
		requireOn();
		requireAccount(params.accountId);
		return { setting: readHarnessContextLimits(params.accountId, deps.root), piReserve: readPiCompactionReserve(params.accountId, deps.root) };
	},
	/** Applies from each task's next turn: the host reads the limits as it starts one. */
	async setHarnessContextLimits(params: { accountId: string; setting: HarnessContextLimitsSetting }): Promise<HarnessContextLimitsState> {
		requireOn();
		requireAccount(params.accountId);
		const setting = writeHarnessContextLimits(params.accountId, params.setting, deps.root);
		return { setting, piReserve: readPiCompactionReserve(params.accountId, deps.root) };
	},
	/** What new tasks use for one provider, from every screen that shows it. Running tasks keep theirs. Naming a key is the yes to it. */
	async setHarnessProviderAccount(params: { provider: string; accountId: string; key?: boolean }): Promise<HarnessAccountsState> {
		requireOn();
		const family = providerFamily(params.provider);
		const key = params.key === true;
		if (!isAutoAccountId(params.accountId)) {
			const account = listHarnessAccounts(deps.root).accounts.find(({ id }) => id === params.accountId);
			if (!paysBy(account, family, key)) throw new Error(`That account has no ${harnessProviderName(params.provider)} ${key ? "API key" : "subscription"} now`);
		} else if (key) throw new Error("Auto never takes an API key");
		await setProviderAccount(family, { accountId: params.accountId, ...(key ? { key } : {}) });
		return changed();
	},
	/** False: Codex's sign-in can no longer be offered, so nothing was added. */
	async borrowCodexSignIn(): Promise<{ borrowed: boolean }> {
		requireOn();
		const accountId = borrowCodexSignIn(deps.root);
		if (accountId) deps.accountsChanged(accountId);
		return { borrowed: accountId !== null };
	},
	async removeHarnessAccount(params: { accountId: string }): Promise<HarnessAccountsState> {
		requireOn();
		await dropAccount(params.accountId);
		return changed();
	},
	/**
	 * Removes one provider's sign-in through the runtime's credential store (it locks the file). An account whose files
	 * dev3 refuses has no runtime: the worker drops the entry itself (`signOutWithoutRuntime`).
	 */
	async signOutHarnessProvider(params: { accountId: string; providerId: string }): Promise<HarnessAccountsState> {
		requireOn();
		requireAccount(params.accountId);
		const agentDir = harnessAccountDir(deps.root, params.accountId);
		// Codex's own sign-in: dev3 only stops using it, and no runtime is asked to delete anything.
		if (params.providerId === "openai-codex" && borrowedOf(agentDir)) {
			forgetBorrow(agentDir);
			retireHarnessAccountWorker(params.accountId, "it no longer borrows Codex's sign-in");
			void forgetUsageReadings(params.accountId, deps.root);
			pushDev3AgentLimits();
			return changed();
		}
		const worker = harnessSignInWorker({ id: params.accountId, agentDir });
		try {
			await worker.signOut(params.providerId);
		} finally {
			await worker.terminate("signed out");
			// Even a sign-out that rejects may have removed the entry ("still refused", review 2599 DW1): refresh anyway.
			// A turn worker on the account still holds the signed-out credential in memory.
			retireHarnessAccountWorker(params.accountId, "a provider was signed out of its dev3 harness account");
			void forgetUsageReadings(params.accountId, deps.root);
			pushDev3AgentLimits();
			changed();
		}
		return accountsState();
	},
	async openHarnessSignIn(params: { accountId: string | null }): Promise<HarnessSignInState> {
		requireOn();
		return signIns.open(params.accountId);
	},
	async getHarnessSignIn(params: { sessionId: string }): Promise<HarnessSignInState | null> {
		return signIns.get(params.sessionId);
	},
	async startHarnessSignIn(params: { sessionId: string; providerId: string; method: HarnessSignInMethod }): Promise<HarnessSignInState> {
		requireOn();
		return signIns.start(params.sessionId, params.providerId, params.method);
	},
	/** `value: null` declines the prompt, which ends the sign-in. */
	async answerHarnessSignIn(params: { sessionId: string; promptId: string; value: string | null; env?: Record<string, string> }): Promise<void> {
		requireOn();
		signIns.answer(params.sessionId, params.promptId, params.value, params.env);
	},
	async listAwsProfiles(params: { configFile?: string | null }): Promise<AwsProfileList> {
		// Terminal agents read the default files too; a file of its own belongs to a dev3 Agent sign-in.
		if (params.configFile) requireOn();
		return listAwsProfiles(params.configFile);
	},
	async listBedrockAccounts(): Promise<BedrockAccount[]> {
		return listBedrockAccounts(deps.root);
	},
	async addBedrockAccount(params: NewBedrockAccount): Promise<BedrockAccount> {
		const account = addBedrockAccount(params, deps.root);
		getPushMessage()?.("harnessAccountsChanged", {});
		return account;
	},
	/** Takes only the Bedrock sign-in from an account that holds others: they are not this list's to delete. */
	async removeBedrockAccount(params: { accountId: string }): Promise<void> {
		const account = listHarnessAccounts(deps.root).accounts.find(({ id }) => id === params.accountId);
		// Removed in another window, or signed in with a key since: no longer one of this list's.
		if (!account?.signIns.some(({ provider, awsProfile }) => provider === "amazon-bedrock" && awsProfile)) return void changed();
		if (account.signIns.length > 1) {
			if (isOwnHarnessEnabled()) {
				await harnessAccountsHandlers.signOutHarnessProvider({ accountId: account.id, providerId: "amazon-bedrock" });
				return;
			}
			// No runtime runs while dev3 Agent is off, so no other writer holds the file.
			signOutWithoutRuntime(harnessAccountDir(deps.root, account.id), "amazon-bedrock");
			void forgetUsageReadings(account.id, deps.root);
			changed();
			return;
		}
		await dropAccount(account.id);
		changed();
	},
	async cancelHarnessSignIn(params: { sessionId: string }): Promise<void> {
		signIns.cancel(params.sessionId);
	},
	async resetHarnessSignIn(params: { sessionId: string }): Promise<HarnessSignInState> {
		return signIns.reset(params.sessionId);
	},
	async closeHarnessSignIn(params: { sessionId: string }): Promise<void> {
		await signIns.close(params.sessionId);
	},
};
