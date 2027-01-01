/**
 * Why a model provider did not answer, as facts dev3 observed. It holds no provider text, token, account id or URL, so it
 * is safe to store, show and copy. Decision: `decisions/2026/12/23/provider-auth-recovery.md`.
 */
import { harnessSignInName } from "./harness-accounts";

export const PROVIDER_FAILURE_KINDS = [
	/** The provider rejected the credential, and renewing it did not help or is not possible. */
	"sign-in",
	/** The credential was rejected and could not be renewed right now: the sign-in service did not answer. */
	"renewal",
	/** The account's sign-in changed while the request was out: nothing is sent again on another identity by itself. */
	"account-changed",
	/** The sign-in works; the account may not use this (403, or a plan without it). */
	"access",
	/** Too many requests for now. */
	"rate-limit",
	/** The plan's or key's allowance is used up. */
	"usage-limit",
] as const;
export type HarnessProviderFailureKind = (typeof PROVIDER_FAILURE_KINDS)[number];

const TRANSPORTS = ["websocket", "websocket, then sse", "sse", "http"] as const;
const RENEWALS = ["refused", "unavailable", "accepted"] as const;

export interface HarnessProviderFailure {
	kind: HarnessProviderFailureKind;
	provider: string;
	credential: "oauth" | "api_key";
	/** The HTTP status, where one was seen. */
	status?: number;
	/** Whether part of this reply had arrived. It says nothing about earlier steps of the turn. */
	phase: "before-reply" | "during-reply";
	transport?: (typeof TRANSPORTS)[number];
	/** What came of renewing the sign-in, when dev3 tried. */
	renewal?: (typeof RENEWALS)[number];
	/** The AWS SSO session behind the credential ended: `aws sso login` brings it back, a new key does not. */
	session?: "aws-sso";
	/** The sign-in was another program's, which dev3 only borrows: dev3's own takes its place. */
	borrowed?: "codex";
	/** When the provider said to come back (ISO); absent when it did not say. */
	retryAt?: string;
}

const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const oneOf = <T extends string>(values: readonly T[], value: unknown): T | undefined => values.find((each) => each === value);

/** A stored failure, field by field: anything unknown is left out, and one without a known kind is none. */
export function readProviderFailure(value: unknown): HarnessProviderFailure | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Record<string, unknown>;
	const kind = oneOf(PROVIDER_FAILURE_KINDS, raw.kind);
	if (!kind || typeof raw.provider !== "string" || !PROVIDER_ID.test(raw.provider)) return undefined;
	const transport = oneOf(TRANSPORTS, raw.transport);
	const renewal = oneOf(RENEWALS, raw.renewal);
	const retryAt = typeof raw.retryAt === "string" && !Number.isNaN(Date.parse(raw.retryAt)) ? new Date(raw.retryAt).toISOString() : undefined;
	return {
		kind,
		provider: raw.provider,
		credential: raw.credential === "api_key" ? "api_key" : "oauth",
		...(Number.isInteger(raw.status) ? { status: raw.status as number } : {}),
		phase: raw.phase === "during-reply" ? "during-reply" : "before-reply",
		...(transport ? { transport } : {}),
		...(renewal ? { renewal } : {}),
		...(raw.session === "aws-sso" ? { session: "aws-sso" as const } : {}),
		...(raw.borrowed === "codex" ? { borrowed: "codex" as const } : {}),
		...(retryAt ? { retryAt } : {}),
	};
}

export const failedProviderName = (failure: HarnessProviderFailure): string => harnessSignInName({ provider: failure.provider, type: failure.credential });

/** What "Copy details" puts on the clipboard: the fields above and nothing else. */
export function providerFailureDetails(failure: HarnessProviderFailure): string {
	const lines: [string, unknown][] = [
		["failure", failure.kind],
		["provider", failure.provider],
		["credential", failure.credential],
		["http status", failure.status],
		["phase", failure.phase],
		["transport", failure.transport],
		["sign-in renewal", failure.renewal],
		["session", failure.session],
		["borrowed from", failure.borrowed],
		["retry at", failure.retryAt],
	];
	return lines.flatMap(([name, value]) => (value === undefined ? [] : [`${name}: ${value}`])).join("\n");
}
