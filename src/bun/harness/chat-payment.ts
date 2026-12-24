/**
 * Who pays for a chat on an account the user picked. dev3 never moves its work from a subscription to an API key
 * without asking, so what paid for the choice is compared with what would pay now before anything is sent.
 */
import { type ChatPayment, type HarnessSignInKind, type PaymentKind, paymentNow, paymentOf, providerFamily } from "../../shared/harness-accounts";
import type { LedgerRecord } from "./ledger";

/** A key would pay for work the user gave to a subscription. Nothing was sent; the chat asks the user. */
export class HarnessPaymentQuestionError extends Error {
	constructor(wasSubscription: boolean) {
		super(`${wasSubscription ? "This chat was on a subscription" : "dev3 cannot tell what paid for this chat"}, and an API key would now pay for it. Nothing was sent: answer the question in the chat, sign in again in Settings → Accounts, or pick another account.`);
		this.name = "HarnessPaymentQuestionError";
	}
}

export interface PaymentRoute {
	accountId: string;
	/** Null: the account's default model, not known by name. */
	provider: string | null;
}

/** `unknown`: turns ran there, and nothing says who paid. Null: nothing was ever chosen or run there. */
export interface ChosenPayment {
	kind: PaymentKind | "unknown" | null;
	declined?: true;
}

type RunStart = Extract<LedgerRecord, { type: "run-start" }>;
type RunEnd = Extract<LedgerRecord, { type: "run-end" }>;

/** Runs from before `payment` was recorded tell it by their cost: a subscription's replies have none. */
function paidBy(start: RunStart, end: RunEnd | undefined): PaymentKind | null {
	if (start.payment) return start.payment;
	if (start.subscriptionOnly) return "subscription";
	const stats = end?.stats;
	if (!stats?.modelCalls) return null;
	if (stats.costUsd === null) return "subscription";
	return stats.costUsd > 0 && !stats.subagentTokens ? "api" : null;
}

const sameFamily = (left: string | null | undefined, right: string | null): boolean => !left || !right || providerFamily(left) === providerFamily(right);

/** What paid for the user's choice of `route`: the newest turn there that shows it, over what was stored before it. */
export function chosenPayment(stored: ChatPayment | null | undefined, records: readonly LedgerRecord[], route: PaymentRoute): ChosenPayment {
	const own = stored?.accountId === route.accountId && sameFamily(stored.provider, route.provider) ? stored : null;
	const since = own ? Date.parse(own.at) : Number.NEGATIVE_INFINITY;
	const ends = new Map(records.flatMap((record) => (record.type === "run-end" ? [[record.runId, record] as const] : [])));
	let ran = false;
	let last: PaymentKind | null = null;
	for (const record of records) {
		if (record.type !== "run-start" || record.route?.accountId !== route.accountId || Date.parse(record.at) <= since) continue;
		const provider = record.route.model?.provider ?? null;
		if (!sameFamily(provider, route.provider)) continue;
		ran = true;
		const kind = paidBy(record, ends.get(record.runId));
		// With no model named, the key may have been another provider's.
		if (kind && (kind === "subscription" || provider || !route.provider)) last = kind;
	}
	// A key that paid after a stored subscription was an older dev3's doing: nobody said yes to it.
	if (own && last !== "subscription") return { kind: own.kind, ...(own.declined ? { declined: true as const } : {}) };
	return { kind: last ?? (ran ? "unknown" : null) };
}

/** What pays on `route` now; null when dev3 cannot tell. */
export function payingNow(signIns: readonly HarnessSignInKind[] | undefined, route: PaymentRoute): PaymentKind | null {
	return route.provider ? paymentOf(signIns, route.provider) : (paymentNow(route.accountId, null, signIns)?.kind ?? null);
}

/**
 * What to store when the user picks `route` by hand. Another model on the account they already run on is no yes to an
 * API key that replaced its subscription: that choice keeps asking.
 */
export function pickedPayment(stored: ChatPayment | null | undefined, records: readonly LedgerRecord[], route: PaymentRoute, signIns: readonly HarnessSignInKind[] | undefined): ChatPayment | null {
	const now = paymentNow(route.accountId, route.provider, signIns);
	if (now?.kind !== "api") return now;
	const before = chosenPayment(stored, records, route);
	if (before.kind === "unknown") return null;
	return before.kind === "subscription" ? { ...now, kind: "subscription", ...(before.declined ? { declined: true as const } : {}) } : now;
}
