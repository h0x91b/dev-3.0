import { isAutoAccountId, UNPICKED_ACCOUNT_ID } from "./agent-accounts";
import { isDev3Variant } from "./dev3-agent";
import type { LaunchVariant } from "./types";

/** The dev3 account a launch names itself; null for Auto, the default and other agents. */
export const pinnedDev3Account = (variant: LaunchVariant): string | null =>
	isDev3Variant(variant) && typeof variant.accountId === "string" && !isAutoAccountId(variant.accountId) && variant.accountId !== UNPICKED_ACCOUNT_ID ? variant.accountId : null;

/** A launch picked earlier: a payment nobody recorded then is not known, and never read off the account as it is now. */
export function pickedEarlier<V extends LaunchVariant>(variant: V): V {
	return pinnedDev3Account(variant) && variant.harnessPayment === undefined ? { ...variant, harnessPayment: null } : variant;
}
