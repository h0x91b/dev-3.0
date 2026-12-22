/**
 * Settings → Accounts → dev3 harness: the own harness's accounts and their in-app sign-in.
 * Every handler refuses while `experimentalOwnHarness` is off. The registry is `harness/accounts.ts`,
 * sign-in sessions are `harness/sign-in.ts`.
 */
import type { AwsProfileList } from "../../shared/aws-profiles";
import type { HarnessAccountsState, HarnessSignInMethod, HarnessSignInState } from "../../shared/harness-accounts";
import type { HarnessContextLimitsSetting, HarnessContextLimitsState } from "../../shared/harness-context-limits";
import { listAwsProfiles } from "../aws-profiles";
import { isOwnHarnessEnabled } from "../harness-visibility";
import {
	defaultHarnessAccountsRoot,
	harnessAccountDir,
	isRegisteredHarnessAccount,
	listHarnessAccounts,
	readHarnessContextLimits,
	readPiCompactionReserve,
	removeHarnessAccount,
	renameHarnessAccount,
	setDefaultHarnessAccount,
	writeHarnessContextLimits,
} from "../harness/accounts";
import { harnessSignInWorker, retireHarnessAccountWorker, stopHarnessAccountWorker } from "../harness/runner";
import { HarnessSignIns, type SignInDeps } from "../harness/sign-in";
import { getPushMessage } from "./shared";

function defaultDeps(): SignInDeps {
	return {
		root: defaultHarnessAccountsRoot(),
		worker: harnessSignInWorker,
		push: (state) => getPushMessage()?.("harnessSignInChanged", state),
		accountsChanged: (accountId) => {
			retireHarnessAccountWorker(accountId, "a sign-in was added to its dev3 harness account");
			getPushMessage()?.("harnessAccountsChanged", {});
		},
	};
}

let deps = defaultDeps();
let signIns = new HarnessSignIns(deps);

/** Test-only. */
export function _setHarnessAccountsDeps(next: Partial<SignInDeps>): void {
	deps = { ...defaultDeps(), ...next };
	signIns = new HarnessSignIns(deps);
}

/** The own harness went off: every open sign-in ends with it. */
export function closeAllHarnessSignIns(): Promise<void> {
	return signIns.closeAll();
}

function requireOn(): void {
	if (!isOwnHarnessEnabled()) throw new Error("dev3 Agent is off (Settings → Advanced Experience)");
}

function requireAccount(accountId: string): void {
	if (!isRegisteredHarnessAccount(accountId, deps.root)) throw new Error(`Unknown dev3 harness account ${accountId}`);
}

function changed(): HarnessAccountsState {
	getPushMessage()?.("harnessAccountsChanged", {});
	return listHarnessAccounts(deps.root);
}

export const harnessAccountsHandlers = {
	async listHarnessAccounts(): Promise<HarnessAccountsState> {
		requireOn();
		return listHarnessAccounts(deps.root);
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
	async setDefaultHarnessAccount(params: { accountId: string }): Promise<HarnessAccountsState> {
		requireOn();
		setDefaultHarnessAccount(params.accountId, deps.root);
		return changed();
	},
	async removeHarnessAccount(params: { accountId: string }): Promise<HarnessAccountsState> {
		requireOn();
		requireAccount(params.accountId);
		await signIns.closeForAccount(params.accountId);
		await stopHarnessAccountWorker(params.accountId, "its dev3 harness account was removed");
		removeHarnessAccount(params.accountId, deps.root);
		return changed();
	},
	/**
	 * Removes one provider's sign-in through the runtime's credential store (it locks the file). An account whose files
	 * dev3 refuses has no runtime: the worker drops the entry itself (`signOutWithoutRuntime`).
	 */
	async signOutHarnessProvider(params: { accountId: string; providerId: string }): Promise<HarnessAccountsState> {
		requireOn();
		requireAccount(params.accountId);
		const worker = harnessSignInWorker({ id: params.accountId, agentDir: harnessAccountDir(deps.root, params.accountId) });
		try {
			await worker.signOut(params.providerId);
		} finally {
			await worker.terminate("signed out");
			// Even a sign-out that rejects may have removed the entry ("still refused", review 2599 DW1): refresh anyway.
			// A turn worker on the account still holds the signed-out credential in memory.
			retireHarnessAccountWorker(params.accountId, "a provider was signed out of its dev3 harness account");
			changed();
		}
		return listHarnessAccounts(deps.root);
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
		requireOn();
		return listAwsProfiles(params.configFile);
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
