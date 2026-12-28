/**
 * The dev3 accounts of one launch, settled before anything on the board moves: Auto becomes the subscription it chose,
 * and an account that is gone or signed out refuses the launch instead of failing its first turn.
 */
import { randomUUID } from "node:crypto";
import { isAutoAccountId, UNPICKED_ACCOUNT_ID } from "../shared/agent-accounts";
import { isDev3Variant, parseDev3ConfigId } from "../shared/dev3-agent";
import { dev3FallbackAccount, paymentNow } from "../shared/harness-accounts";
import { pinnedDev3Account } from "../shared/launch-payment";
import type { HarnessComposerAccount } from "../shared/harness-conversation";
import type { LaunchVariant, Task } from "../shared/types";
import { harnessComposerAccounts } from "./harness/accounts";
import { pickHarnessAutoAccount, releaseHarnessAutoReservation } from "./harness/auto-account";
import { createLogger } from "./logger";

const log = createLogger("dev3-launch");

/** The launch cannot run on the account it names; the message says what to do. */
export class Dev3LaunchAccountError extends Error {
	override name = "Dev3LaunchAccountError";
}

export type RoutedVariant = LaunchVariant & { accountPick?: Task["accountPick"] };

/** `variants` with every dev3 Auto settled. `release` gives back what it reserved when the launch does not happen. */
export interface RoutedLaunch {
	variants: RoutedVariant[];
	release: () => void;
}

function assertPinUsable(accountId: string, accounts: readonly HarnessComposerAccount[]): void {
	const account = accounts.find((entry) => entry.id === accountId);
	if (!account) throw new Dev3LaunchAccountError("The dev3 account picked for this launch was removed. Pick another account.");
	if (!account.signedIn) throw new Dev3LaunchAccountError("The dev3 account picked for this launch is signed out. Sign in again or pick another account.");
}

function readAccounts(): HarnessComposerAccount[] | null {
	try {
		return harnessComposerAccounts().accounts;
	} catch (error) {
		// An unreadable registry says nothing about the account: the first turn names the trouble.
		log.warn("Could not check a launch's dev3 accounts", { error: String(error) });
		return null;
	}
}

function withPayment<V extends RoutedVariant>(variant: V, accounts: readonly HarnessComposerAccount[] | null): V {
	const accountId = pinnedDev3Account(variant);
	if (!accountId || !accounts || variant.harnessPayment !== undefined) return variant;
	const signIns = accounts.find((account) => account.id === accountId)?.signIns;
	return { ...variant, harnessPayment: paymentNow(accountId, parseDev3ConfigId(variant.configId)?.model?.provider, signIns) };
}

/** Variants picked now for a launch that waits: each keeps what pays for its account today. */
export function rememberPayments<V extends LaunchVariant>(variants: readonly V[]): V[] {
	const accounts = variants.some(pinnedDev3Account) ? readAccounts() : null;
	return variants.map((variant) => withPayment(variant, accounts));
}

/** `variants` as favorites are saved: a dev3 launch that named no account runs on the default one, whose name the favorite carries. */
export function withDefaultAccounts<V extends LaunchVariant>(variants: readonly V[]): V[] {
	if (!variants.some((variant) => isDev3Variant(variant) && !variant.accountId)) return [...variants];
	try {
		const { accounts, activeId } = harnessComposerAccounts();
		const accountId = dev3FallbackAccount(accounts, activeId, (account) => account.signedIn)?.id;
		return variants.map((variant) => (accountId && isDev3Variant(variant) && !variant.accountId ? { ...variant, accountId } : variant));
	} catch (error) {
		log.warn("Could not tell the default dev3 account of a launch", { error: String(error) });
		return [...variants];
	}
}

/** The task a launch is for, as far as it is known: its project can keep accounts out of Auto. */
type LaunchFor = Pick<Task, "harnessThinkingLevel"> & Partial<Pick<Task, "projectId">>;

/** The effort a variant that names none keeps is the task's own. */
export async function routeDev3Launch(variants: readonly RoutedVariant[], task: LaunchFor): Promise<RoutedLaunch> {
	const keys: string[] = [];
	const release = () => keys.splice(0).forEach(releaseHarnessAutoReservation);
	const accounts = variants.some((variant) => isDev3Variant(variant) && typeof variant.accountId === "string" && !isAutoAccountId(variant.accountId)) ? readAccounts() : null;
	try {
		const routed: RoutedVariant[] = [];
		// One after another: each choice counts what the one before it reserved.
		for (const variant of variants) {
			if (!isDev3Variant(variant) || typeof variant.accountId !== "string") {
				routed.push(variant);
				continue;
			}
			if (variant.accountId === UNPICKED_ACCOUNT_ID) throw new Dev3LaunchAccountError("Pick a dev3 account for this launch first.");
			if (!isAutoAccountId(variant.accountId)) {
				if (accounts) assertPinUsable(variant.accountId, accounts);
				routed.push(withPayment(variant, accounts));
				continue;
			}
			const model = parseDev3ConfigId(variant.configId)?.model;
			if (!model) throw new Dev3LaunchAccountError("Auto needs a model. Pick one for this launch.");
			const reservationKey = randomUUID();
			const pick = await pickHarnessAutoAccount({ model, thinkingLevel: variant.harnessThinkingLevel === undefined ? task.harnessThinkingLevel : variant.harnessThinkingLevel, projectId: task.projectId, reservationKey });
			if (!pick.ok) throw new Dev3LaunchAccountError(pick.message);
			keys.push(reservationKey);
			log.info("Auto chose a dev3 account", { basis: pick.basis, reason: pick.reason.code });
			routed.push({ ...variant, accountId: pick.accountId, accountPick: { reason: pick.reason, at: new Date().toISOString(), subscriptionAccountId: pick.accountId } });
		}
		return { variants: routed, release };
	} catch (error) {
		release();
		throw error;
	}
}

/** Runs `launch` on the settled accounts; a launch that throws keeps no reservation. */
export async function withRoutedDev3Launch<T>(variants: readonly RoutedVariant[], task: LaunchFor, launch: (variants: RoutedVariant[]) => Promise<T>): Promise<T> {
	const routed = await routeDev3Launch(variants, task);
	try {
		return await launch(routed.variants);
	} catch (error) {
		routed.release();
		throw error;
	}
}
