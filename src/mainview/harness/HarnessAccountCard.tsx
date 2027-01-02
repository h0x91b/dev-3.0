import { accountOwnName, type NamedAccount } from "../../shared/harness-account-label";
import { borrowMinutesLeft, type HarnessSignIn, harnessProviderName, isSubscriptionSignIn } from "../../shared/harness-accounts";
import { type AgentRateLimitsReport, findDev3AgentLimits, hasReportedLimits, isUnlimitedRateLimitSnapshot } from "../../shared/rate-limits";
import { type AgentIcon, ClaudeIcon, CodexIcon, CopilotIcon, GeminiIcon } from "../components/agent-launcher-icons";
import { AccountIdentityLine, type AccountLineWrap, AccountLimitsCompact, type AccountNamePart, AccountQuotaLines, CapturedAgeSuffix, LimitsNotReported } from "../components/rate-limit-ui";
import { type TFunction, useT } from "../i18n";
import { harnessSignInKindText } from "./HarnessAccountName";
import { HarnessIcon } from "./HarnessIcon";

const BRAND_ICONS: Record<string, AgentIcon> = {
	anthropic: ClaudeIcon,
	openai: CodexIcon,
	"openai-codex": CodexIcon,
	google: GeminiIcon,
	"google-vertex": GeminiIcon,
	"github-copilot": CopilotIcon,
};

function ProviderIcon({ provider }: { provider?: string | null }) {
	const Brand = provider ? BRAND_ICONS[provider] : undefined;
	return Brand ? <Brand size={14} className="block shrink-0" aria-hidden /> : <HarnessIcon name="circle-user-round" className="size-3.5 shrink-0 text-fg-3" />;
}

/** Whose sign-in it is. What the provider did not say is said to be unknown, never left to be guessed. */
function signInOwner(t: TFunction, { email, awsProfile, team, signInAgain }: HarnessSignIn): { name: AccountNamePart; organization: AccountNamePart | null } {
	const known = email ?? (awsProfile ? t("harness.accountAwsProfile", { profile: awsProfile }) : null);
	const organization = !team
		? (email ? { text: t("harness.accountTeamUnknown"), isPrivate: false } : null)
		: team.kind === "team" && team.name
			? { text: team.name, isPrivate: true }
			: { text: t(team.kind === "personal" ? "harness.accountPersonal" : "harness.accountUnnamedTeam"), isPrivate: false };
	return { name: known ? { text: known, isPrivate: true } : { text: t(signInAgain ? "harness.accountSignInAgain" : team ? "harness.accountEmailUnknown" : "harness.accountUnknown"), isPrivate: false }, organization };
}

interface IdentityProps {
	account: NamedAccount;
	/** The sign-in it is shown for, or all of them; none for a signed-out account, which goes by its own name. */
	signIns: readonly HarnessSignIn[];
	/** The provider of the model it would run; named even where the account has no sign-in dev3 knows for it. */
	provider?: string | null;
	/** Tells it from accounts that read the same (`accountOrdinal`). */
	ordinal?: number | null;
	wrap?: AccountLineWrap;
}

/** An account as the usage panel names one: provider, email, team and plan, then the user's own name for it. */
export function HarnessAccountIdentity({ account, signIns, provider, ordinal = null, wrap = true }: IdentityProps) {
	const t = useT();
	const own = accountOwnName(account);
	const numbered = (name: string, index: number) => (index === 0 && ordinal !== null ? `${name} (${ordinal})` : name);
	if (signIns.length === 0 && !provider) {
		return (
			<span className="flex min-w-0 items-center gap-1.5" data-testid="harness-account-facts">
				<ProviderIcon />
				<span className={`streamer-private min-w-0 font-medium text-fg-2 ${wrap === true ? "[overflow-wrap:anywhere]" : "truncate"}`}>{own ?? account.label}</span>
				{ordinal !== null && <span className="text-fg-3">({ordinal})</span>}
			</span>
		);
	}
	return (
		<span className="flex min-w-0 flex-col gap-0.5">
			{signIns.length === 0 && provider && (
				<AccountIdentityLine wrap={wrap} testId="harness-account-facts" icon={<ProviderIcon provider={provider} />} provider={numbered(harnessProviderName(provider), 0)} name={own?.includes("@") ? null : { text: t("harness.accountUnknown"), isPrivate: false }} />
			)}
			{signIns.map((signIn, index) => {
				const { name, organization } = signInOwner(t, signIn);
				const subscription = isSubscriptionSignIn(signIn.provider, signIn.type);
				// Another sign-in of the same family says nothing of who pays for this one.
				const minutes = borrowMinutesLeft(signIn.borrowed);
				const pays = !provider || signIn.provider === provider;
				return (
					<AccountIdentityLine
						key={signIn.provider}
						wrap={wrap}
						testId="harness-account-facts"
						icon={<ProviderIcon provider={signIn.provider} />}
						provider={numbered(harnessSignInKindText(t, signIn), index)}
						// People name an account by its email: beside it "no email known" would read as nonsense.
						name={!name.isPrivate && own?.includes("@") ? null : name}
						organization={organization}
						planLabel={pays && subscription ? signIn.planLabel : null}
						chip={!pays || (subscription && signIn.planLabel) ? null : subscription ? t("harness.routeSubscription") : "API"}
						trailing={signIn.borrowed && <span className={`text-xs ${minutes === null ? "text-fg-3" : "text-warning-strong"}`}>{t("harness.borrowedFrom")}{minutes !== null && ` · ${t("harness.borrowedMinutes", { minutes })}`}</span>}
					/>
				);
			})}
			{own && !signIns.some((signIn) => signIn.email === own) && (
				<span className={`streamer-private min-w-0 text-xs text-fg-3 ${wrap === true ? "[overflow-wrap:anywhere]" : "truncate"}`} data-testid="harness-account-own-name">{t("harness.accountOwnName", { name: own })}</span>
			)}
		</span>
	);
}

interface LimitsProps {
	report: AgentRateLimitsReport | null;
	accountId: string;
	signIn: HarnessSignIn | null | undefined;
	/** One line for a closed field. */
	compact?: boolean;
}

/** What is left of the sign-in's subscription, as its own replies last said; nothing for an API key, which has no limits of its own. */
export function HarnessAccountLimits({ report, accountId, signIn, compact = false }: LimitsProps) {
	const t = useT();
	if (!report || !signIn || !isSubscriptionSignIn(signIn.provider, signIn.type)) return null;
	const snap = findDev3AgentLimits(report, accountId, signIn.provider);
	const now = Date.now();
	if (!snap || !hasReportedLimits(snap)) {
		return (
			<span className="block text-xs text-fg-3" data-testid="dev3-account-usage">
				{snap ? <LimitsNotReported capturedAt={snap.capturedAt} now={now} className="" hint={t("launch.dev3LimitsNotReportedHint")} /> : t("launch.dev3UsageUnread")}
			</span>
		);
	}
	if (isUnlimitedRateLimitSnapshot(snap)) {
		return <span className="block text-xs text-success-strong" data-testid="dev3-account-usage">{t("rateLimits.unlimited")}<CapturedAgeSuffix capturedAt={snap.capturedAt} now={now} /></span>;
	}
	return (
		<span className="flex flex-col gap-1 text-xs" data-testid="dev3-account-usage">
			{compact && snap.windows.length ? <AccountLimitsCompact snap={snap} now={now} /> : <AccountQuotaLines snap={snap} now={now} />}
		</span>
	);
}
