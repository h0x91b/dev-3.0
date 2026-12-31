import { failedProviderName, type HarnessProviderFailure } from "../../shared/harness-provider-failure";
import type { TFunction } from "../i18n";

/** One line for what went wrong, the same on the card, in the history and to a screen reader. */
export function providerFailureTitle(t: TFunction, failure: HarnessProviderFailure): string {
	if (failure.session === "aws-sso") return t("harness.awsSession");
	if (failure.borrowed) return t("harness.borrowedEnded");
	const provider = failedProviderName(failure);
	switch (failure.kind) {
		case "sign-in": return failure.provider === "amazon-bedrock" ? t("harness.failureAwsKeys") : failure.credential === "api_key" ? t("harness.failureKey", { provider }) : t("harness.failureSignIn", { provider });
		case "renewal": return t("harness.failureRenewal", { provider });
		case "account-changed": return t("harness.failureChanged");
		case "access": return t("harness.failureAccess", { provider });
		case "rate-limit": return t("harness.failureRate", { provider });
		case "usage-limit": return t("harness.failureUsage", { provider });
	}
}

/** What the user can do about it. A time is named only when the provider gave one. */
export function providerFailureHint(t: TFunction, locale: string, failure: HarnessProviderFailure, now = new Date()): string {
	if (failure.session === "aws-sso") return t("harness.awsSessionFirst");
	if (failure.borrowed) return t("harness.borrowedEndedHint");
	const provider = failedProviderName(failure);
	if (failure.retryAt) {
		const at = new Date(failure.retryAt);
		const day = at.toDateString() === now.toDateString() ? {} : ({ month: "short", day: "numeric" } as const);
		return t("harness.failureRetryAt", { time: new Intl.DateTimeFormat(locale, { ...day, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at) });
	}
	switch (failure.kind) {
		case "sign-in": return failure.provider === "amazon-bedrock" ? t("harness.failureAwsKeysHint") : failure.credential === "api_key" ? t("harness.failureKeyHint") : t("harness.failureSignInHint");
		case "renewal": return t("harness.failureRenewalHint");
		case "account-changed": return t("harness.failureChangedHint");
		case "access": return failure.provider === "amazon-bedrock" ? t("harness.failureBedrockAccessHint") : t("harness.failureAccessHint");
		case "rate-limit": return t("harness.failureRateHint");
		case "usage-limit": return t("harness.failureUsageHint", { provider });
	}
}

/** The reason to show for a failed reply: dev3's own words where it knows why, the provider's otherwise. */
export const failureText = (t: TFunction, failed: { failure?: HarnessProviderFailure; error?: string }): string | undefined =>
	failed.failure ? providerFailureTitle(t, failed.failure) : failed.error;
