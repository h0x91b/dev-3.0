import type { ReactNode } from "react";
import { useLocale, useT } from "../i18n";
import type { AgentRateLimitSnapshot, RateLimitSource, RateLimitWindow, SpendLimit } from "../../shared/rate-limits";
import {
	RATE_LIMIT_DANGER_PERCENT,
	RATE_LIMIT_WARN_PERCENT,
	formatResetDelta,
	isUnlimitedRateLimitSnapshot,
	windowLabel,
} from "../../shared/rate-limits";
import type { AgentAccountsState } from "../../shared/agent-accounts";

/**
 * Shared rate-limit presentation pieces, used by the header RateLimitIndicator
 * (quota panel) and the account switcher popover (per-row usage rings). Lives
 * in its own module so the two indicators can share without importing each
 * other (AgentAccountIndicator ↔ RateLimitIndicator would be a cycle).
 */

/** Data older than this gets a staleness note in the tooltip. */
export const STALE_AFTER_MS = 10 * 60 * 1000;

export const SOURCE_NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", kimi: "Kimi", agy: "Antigravity" };

/** Which account the rate-limit windows for a source are drawn from. */
export interface AccountLine {
	/** Email / user-set label of the active account (null when identity unknown). */
	name: string | null;
	/** Login email, when known — used to collapse the auto-generated
	 *  "email (workspace)" label into a consistent "email · workspace" row. */
	email: string | null;
	/** Organization / workspace name, when known. Disambiguates two accounts that
	 *  share the same login email but live in different workspaces. */
	organization: string | null;
	/** Plan/tier badge (e.g. "Max 5x", "Plus"), when known. */
	planLabel: string | null;
	/** Active account is an API/custom-endpoint profile rather than an OAuth login. */
	isApi: boolean;
}

/** A label made of an email stays as it was when the account was added. Once the login names another email, that one is shown. */
const currentName = (label: string, email: string | null | undefined): string => {
	const [labelled] = /^[^\s@]+@[^\s@]+(?= \(.+\)$|$)/.exec(label) ?? [];
	return email && labelled && labelled.toLowerCase() !== email.toLowerCase() ? email : label;
};

/**
 * Resolve the active account behind a source's limits from the account switcher
 * state: the active managed account, else the system/current login identity.
 * The rate-limit windows always reflect whichever account launched the session,
 * so surfacing it answers "whose limit is this?" at a glance.
 */
export function resolveAccount(
	source: Exclude<RateLimitSource, "kimi">,
	state: AgentAccountsState | null,
	accountId?: string | null,
): AccountLine | null {
	if (!state) return null;
	const kindState = state[source];
	const active =
		accountId === undefined
			? (kindState.accounts.find((a) => a.id === kindState.activeId) ?? null)
			: accountId
				? (kindState.accounts.find((a) => a.id === accountId) ?? null)
				: null;
	if (active) {
		return {
			name: active.auth === "api" ? active.label : currentName(active.label, active.identity?.email),
			email: active.auth === "api" ? null : (active.identity?.email ?? null),
			organization: active.auth === "api" ? null : (active.identity?.organization ?? null),
			planLabel: active.auth === "api" ? null : (active.identity?.planLabel ?? null),
			isApi: active.auth === "api",
		};
	}
	// An attributed managed snapshot must never fall back to the default account
	// when that account was removed or is still loading; that would mislabel the
	// usage row. Null explicitly means the provider's system login.
	if (accountId !== undefined && accountId !== null) return null;
	const fallback = source === "claude" ? state.claude.systemIdentity : source === "codex" ? state.codex.currentIdentity : null;
	if (fallback) {
		return {
			name: fallback.email,
			email: fallback.email,
			organization: fallback.organization,
			planLabel: fallback.planLabel,
			isApi: false,
		};
	}
	return null;
}

/** Localized window label: budget windows and agy's other models get words, timed ones keep "5h"/"7d". */
const LOCALIZED_WINDOW_LABELS = {
	monthly_credits: "rateLimits.monthlyLabel",
	spend_limit: "rateLimits.spendLabel",
	"3p-5h": "rateLimits.otherFiveHourLabel",
	"3p-weekly": "rateLimits.otherWeeklyLabel",
} as const;

export function useWindowLabel(): (window: RateLimitWindow) => string {
	const t = useT();
	return (window) => {
		const key = LOCALIZED_WINDOW_LABELS[window.id as keyof typeof LOCALIZED_WINDOW_LABELS];
		return key ? t(key) : windowLabel(window);
	};
}

/** "~$314.12 of $500 monthly limit" — null until Claude Code has fetched both dollar
 *  amounts, so a percentage never gets a made-up denominator. */
export function useSpendLimitDetail(): (spend: SpendLimit | null | undefined) => string | null {
	const t = useT();
	const [locale] = useLocale();
	const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
	return (spend) => {
		if (!spend || spend.usedUsd == null || spend.limitUsd == null) return null;
		const vars = { used: usd.format(spend.usedUsd), limit: usd.format(spend.limitUsd) };
		switch (spend.period) {
			case "daily":
				return t("rateLimits.spendUsageDaily", vars);
			case "weekly":
				return t("rateLimits.spendUsageWeekly", vars);
			case "monthly":
				return t("rateLimits.spendUsageMonthly", vars);
			default:
				return t("rateLimits.spendUsage", vars);
		}
	};
}

/** Why an account shows no gauge, in the words every surface uses; "no recent data" only where nobody has a number. */
export function useNoGaugeText(): (snap: AgentRateLimitSnapshot | null, payPerUse: boolean) => string {
	const t = useT();
	const [locale] = useLocale();
	return (snap, payPerUse) => {
		if (payPerUse) return t("rateLimits.payPerUse");
		if (!snap) return t("rateLimits.noRecentData");
		return snap.creditsBalance === null ? t("rateLimits.claudeLimitsNotReported") : t("rateLimits.credits", { balance: creditsText(snap.creditsBalance, locale) });
	};
}

const creditsText = (balance: string, locale: string): string =>
	balance.trim() !== "" && Number.isFinite(Number(balance)) ? new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(balance)) : balance;

/** A live reading whose plan reports no limits: say so, with its age, and never draw a bar. `hint` explains it for
 *  a login other than Claude Code's. */
export function LimitsNotReported({ capturedAt, now, className, hint }: { capturedAt: number; now: number; className: string; hint?: string }) {
	const t = useT();
	return (
		<span className={className} title={hint ?? t("rateLimits.claudeLimitsNotReportedHint")}>
			{t("rateLimits.claudeLimitsNotReported")}
			<CapturedAgeSuffix capturedAt={capturedAt} now={now} />
		</span>
	);
}

export function severityFill(percent: number): string {
	if (percent >= RATE_LIMIT_DANGER_PERCENT) return "bg-danger";
	if (percent >= RATE_LIMIT_WARN_PERCENT) return "bg-warning";
	return "bg-accent";
}

export function severityText(percent: number): string {
	if (percent >= RATE_LIMIT_DANGER_PERCENT) return "text-danger";
	if (percent >= RATE_LIMIT_WARN_PERCENT) return "text-warning-strong";
	return "text-fg-2";
}

/** Horizontal usage gauge: track + severity-colored fill, clamped to 0–100. */
export function UsageBar({ percent, className }: { percent: number; className: string }) {
	const clamped = Math.max(0, Math.min(100, percent));
	return (
		<span aria-hidden="true" className={`relative block overflow-hidden rounded-full bg-fg/10 ${className}`}>
			<span
				className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 ${severityFill(percent)}`}
				style={{ width: `${clamped}%`, minWidth: clamped > 0 ? "0.3rem" : undefined }}
			/>
		</span>
	);
}

/** The track of a window nobody measured since it reset: no fill, and no solid empty bar that would read as 0%. */
export function UnknownUsageBar({ className }: { className: string }) {
	return <span aria-hidden="true" className={`block h-0 border-t border-dashed border-fg/30 ${className}`} />;
}

/** In place of "x% used" for a window that has reset since it was measured. */
export function ExpiredReading({ resetsAt, now }: { resetsAt: number | null; now: number }) {
	const t = useT();
	return (
		<span className="text-fg-3" title={t("rateLimits.expiredHint")}>
			{t("rateLimits.expired", { time: formatAge(Math.max(0, now - (resetsAt ?? now))) })}
		</span>
	);
}

/** One mini bar per window, stacked, each filled to its own usage; `null` is an unlimited account's full bar. */
export function LimitMiniBars({ windows }: { windows: (RateLimitWindow | null)[] }) {
	return (
		<span aria-hidden="true" className="flex w-7 shrink-0 flex-col gap-[0.0625rem]">
			{windows.map((w) => {
				if (w?.expired) return <span key={w.id} className={`block w-full border-t border-dashed border-fg/30 ${windows.length > 1 ? "h-[0.125rem]" : "h-[0.1875rem]"}`} />;
				const percent = w ? Math.round(w.usedPercent) : 100;
				const clamped = Math.max(0, Math.min(100, percent));
				return (
					<span
						key={w?.id ?? "unlimited"}
						className={`relative block w-full overflow-hidden rounded-full bg-fg/15 ${windows.length > 1 ? "h-[0.125rem]" : "h-[0.1875rem]"}`}
					>
						<span
							className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 ${w ? severityFill(percent) : "bg-success"}`}
							style={{ width: `${clamped}%`, minWidth: clamped > 0 ? "0.125rem" : undefined }}
						/>
					</span>
				);
			})}
		</span>
	);
}

/**
 * One limit window as a single dense line: `label · bar · % · reset`, the same
 * grammar the launch account picker uses. It replaced a two-line "text over a
 * full-width bar" block — two windows plus a provenance line made every account
 * card ~90px tall, so a handful of accounts could not be compared without
 * scrolling the panel.
 */
export function WindowBarRow({
	label,
	usedPercent,
	resetsAt,
	now,
	expired,
	detail,
	trailing,
}: {
	label: string;
	usedPercent: number;
	resetsAt: number | null;
	now: number;
	expired?: boolean;
	detail?: string;
	/** Rides the last line of a card (capture age), instead of its own line. */
	trailing?: ReactNode;
}) {
	const t = useT();
	const percent = Math.round(usedPercent);
	const reset = formatResetDelta(resetsAt, now);
	return (
		<div className="flex flex-col gap-[0.1875rem]">
			{/* Wraps instead of clipping: a long reading (Russian "98% использовано · сброс через 2ч13м")
			    drops under the bar, right-aligned, when it cannot share the line with label and bar. */}
			<div className="flex flex-wrap items-center gap-x-1.5 gap-y-[0.125rem]">
				<span className="min-w-[1.5rem] shrink-0 font-medium tabular-nums text-fg-3">{label}</span>
				{expired ? <UnknownUsageBar className="min-w-[3rem] flex-1" /> : <UsageBar percent={usedPercent} className="h-1 min-w-[3rem] flex-1" />}
				<span className="ml-auto shrink-0 whitespace-nowrap tabular-nums">
					{expired ? (
						<ExpiredReading resetsAt={resetsAt} now={now} />
					) : (
						<>
							<span className={`font-semibold ${severityText(percent)}`}>{t("rateLimits.percentUsed", { percent })}</span>
							{reset && <span className="text-fg-3"> · {t("rateLimits.resetsIn", { time: reset })}</span>}
						</>
					)}
					{trailing}
				</span>
			</div>
			{detail && <span className="text-fg-muted">{detail}</span>}
		</div>
	);
}

/** Shared card chrome, so surfaces that have an account but no usage reading
 *  (the usage panel) render an identical-looking card. `items-stretch` is not
 *  redundant: WebKit's UA stylesheet centres a <button>'s flex children, which
 *  shrank every usage bar inside one to its own text width. */
export const ACCOUNT_CARD_CLASS =
	"flex flex-col items-stretch gap-1 rounded-md border border-edge bg-raised/65 px-2 py-1";

/** A name on an account card; `isPrivate` names a person or a team, so streamer mode blurs it. */
export interface AccountNamePart {
	text: string;
	isPrivate: boolean;
}

export type AccountLineWrap = boolean | "clipped";

/** The one line that says whose account it is: provider, name, team, plan. The usage panel and dev3 Agent's pickers share it. */
export function AccountIdentityLine({
	icon,
	provider,
	name,
	organization,
	planLabel,
	chip,
	trailing,
	wrap = false,
	testId,
}: {
	icon?: ReactNode;
	provider: string;
	name?: AccountNamePart | null;
	organization?: AccountNamePart | null;
	planLabel?: string | null;
	/** What the account is where that is no plan: "API", or a subscription whose plan is not known. */
	chip?: string | null;
	trailing?: ReactNode;
	/** Takes more lines instead of cutting names: a picker is where accounts are told apart. "clipped": each name keeps to one line, for a closed field. */
	wrap?: AccountLineWrap;
	testId?: string;
}) {
	const part = wrap === true ? "min-w-0 max-w-full [overflow-wrap:anywhere]" : wrap ? "min-w-0 max-w-full truncate" : "min-w-0 truncate";
	return (
		<span className={`flex min-w-0 items-center gap-x-1.5 ${wrap ? "flex-wrap gap-y-0.5" : ""}`} data-testid={testId}>
			{icon}
			<span className="text-fg-2 font-medium shrink-0">{provider}</span>
			{name && <span className={`${part} text-fg-3 ${name.isPrivate ? "streamer-private" : ""}`}>{name.text}</span>}
			{/* The workspace shrinks too. Held at its natural width it pushed the plan
			    and "Default" chips off the panel's right edge instead of eliding. */}
			{organization && <span className={`${part} ${wrap ? "text-fg-3" : "text-fg-muted"} ${organization.isPrivate ? "streamer-private" : ""}`}>· {organization.text}</span>}
			{planLabel && <span className="text-accent text-micro px-1 py-px bg-accent/10 rounded shrink-0">{planLabel}</span>}
			{/* API is an auth kind, not a warning — neutral chip, same as the workspace chip. */}
			{chip && <span className="text-fg-3 text-micro px-1 py-px bg-raised rounded shrink-0">{chip}</span>}
			{trailing}
		</span>
	);
}

/** The limits of one account on one line, for a closed field: no reset times, those are in its open list. */
export function AccountLimitsCompact({ snap, now }: { snap: AgentRateLimitSnapshot; now: number }) {
	const t = useT();
	const labelOf = useWindowLabel();
	return (
		<span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums" data-testid="account-limits-compact">
			{snap.windows.map((win, index) => {
				const percent = Math.round(win.usedPercent);
				return (
					<span key={win.id} className="flex items-center gap-1.5 whitespace-nowrap">
						<span className="font-medium text-fg-3">{labelOf(win)}</span>
						{win.expired ? <UnknownUsageBar className="w-10" /> : <UsageBar percent={win.usedPercent} className="h-1 w-10" />}
						<span>
							{win.expired ? <ExpiredReading resetsAt={win.resetsAt} now={now} /> : <span className={`font-semibold ${severityText(percent)}`}>{t("rateLimits.percentUsed", { percent })}</span>}
							{!win.expired && index === snap.windows.length - 1 && <CapturedAgeSuffix capturedAt={snap.capturedAt} now={now} />}
						</span>
					</span>
				);
			})}
		</span>
	);
}

/** Card headline: provider name, account identity, plan/API chips. */
export function AccountCardHeader({
	source,
	account,
	unlimited,
	publicName,
}: {
	source: RateLimitSource;
	account: AccountLine | null;
	unlimited?: boolean;
	/** The name is not an identity ("Auto (balanced)"), so streamer mode shows it. */
	publicName?: boolean;
}) {
	const t = useT();
	// Collapse the auto-generated "email (workspace)" label into a plain
	// email so every row reads consistently as "email · workspace" (the
	// chip carries the workspace). A user-custom label is left untouched.
	const displayName =
		account?.email && account.organization && account.name === `${account.email} (${account.organization})`
			? account.email
			: (account?.name ?? null);
	const showOrg =
		!!account?.organization &&
		account.organization !== displayName &&
		!(displayName ?? "").endsWith(`(${account.organization})`);
	// A Kimi row is named by its catalog provider; the group header already says "Kimi".
	if (source === "kimi") return <span className="block min-w-0 truncate text-fg-2 font-medium">{displayName}</span>;
	return (
		<AccountIdentityLine
			provider={SOURCE_NAMES[source] ?? source}
			name={displayName ? { text: displayName, isPrivate: !publicName } : null}
			organization={showOrg && account?.organization ? { text: account.organization, isPrivate: true } : null}
			planLabel={account?.planLabel}
			chip={account?.isApi ? "API" : null}
			trailing={unlimited && (
				<span className="ml-auto text-success-strong text-micro px-1 py-px bg-success/10 rounded shrink-0 font-medium">
					{t("rateLimits.unlimited")}
				</span>
			)}
		/>
	);
}

/** Every usage bar of one account: limit windows, monthly credits, provenance.
 *  Split out of AccountCard so the usage modal can wrap the same bars in a
 *  selectable row without re-implementing them. */
export function AccountQuotaLines({ snap, now }: { snap: AgentRateLimitSnapshot; now: number }) {
	const t = useT();
	const [locale] = useLocale();
	const unlimited = isUnlimitedRateLimitSnapshot(snap);
	const labelOf = useWindowLabel();
	const spendDetail = useSpendLimitDetail();
	const numberFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
	const monthly = snap.monthlyCredits;
	// The monthly_credits window mirrors snap.monthlyCredits; the dedicated row
	// below renders it with its used/limit detail, so skip the duplicate here.
	const windows = snap.windows.filter((w: RateLimitWindow) => !(w.id === "monthly_credits" && monthly));
	// Provenance rides the last quota line as a "· 15h" suffix. On its own line it
	// cost every card a full row for four characters.
	const age = <CapturedAgeSuffix capturedAt={snap.capturedAt} now={now} />;
	const captured = monthly ? [] : windowCaptureTimes(snap, windows);
	return (
		<>
			{windows.map((win, index) => (
				<WindowBarRow
					key={win.id}
					label={labelOf(win)}
					detail={win.id === "spend_limit" ? (spendDetail(snap.spendLimit) ?? undefined) : undefined}
					usedPercent={win.usedPercent}
					resetsAt={win.resetsAt}
					expired={win.expired}
					now={now}
					trailing={captured[index] != null ? <CapturedAgeSuffix capturedAt={captured[index]} now={now} /> : undefined}
				/>
			))}
			{monthly && (
				<WindowBarRow
					label={t("rateLimits.monthlyLabel")}
					usedPercent={Math.max(0, 100 - monthly.remainingPercent)}
					resetsAt={monthly.resetsAt}
					now={now}
					trailing={age}
					detail={t("rateLimits.monthlyUsage", {
						used: numberFormat.format(monthly.used),
						limit: numberFormat.format(monthly.limit),
						remaining: Math.round(monthly.remainingPercent),
					})}
				/>
			)}
			{snap.creditsBalance != null && !unlimited && (
				<span className="text-fg-3">{t("rateLimits.credits", { balance: creditsText(snap.creditsBalance, locale) })}</span>
			)}
		</>
	);
}

/** Whether a reading has anything to plot. An unlimited account has no window
 *  at all, so its card is a headline only — and its capture age has to ride
 *  that headline rather than dangle on a line of its own. */
export function hasQuotaLines(snap: AgentRateLimitSnapshot): boolean {
	if (snap.monthlyCredits || snap.windows.length > 0) return true;
	return snap.creditsBalance != null && !isUnlimitedRateLimitSnapshot(snap);
}

/**
 * Capture age as a dense inline suffix ("· 15h") for surfaces that cannot spend
 * a whole line on provenance. Same honesty contract as CapturedNote: warning
 * tint past STALE_AFTER_MS so a reading from days ago never reads as live.
 */
export function CapturedAgeSuffix({ capturedAt, now }: { capturedAt: number; now: number }) {
	const t = useT();
	const age = Math.max(0, now - capturedAt);
	const stale = age > STALE_AFTER_MS;
	const short = age < 60_000 ? t("rateLimits.capturedAgeNow") : formatAge(age);
	const full = age < 60_000 ? t("rateLimits.capturedNow") : t("rateLimits.captured", { time: formatAge(age) });
	return (
		<span title={full} className={stale ? "text-warning-strong" : "text-fg-3"}>
			{" · "}
			{short}
		</span>
	);
}

/**
 * The capture time each window line shows. One age under the last line covers a whole reading, but a
 * window kept from an older one must not borrow the newer age: then every line shows its own.
 */
export function windowCaptureTimes(snap: AgentRateLimitSnapshot, windows: RateLimitWindow[]): Array<number | null> {
	// A window that has reset says since when nothing is known; the age of its old figure would only confuse.
	const known = windows.filter((w) => !w.expired);
	const mixed = known.some((w) => w.measuredAt != null && Math.abs(snap.capturedAt - w.measuredAt) > STALE_AFTER_MS);
	return windows.map((w) => (w.expired ? null : mixed ? (w.measuredAt ?? snap.capturedAt) : w === known[known.length - 1] ? snap.capturedAt : null));
}

/** Compact age like "12m" or "3h" for the staleness note. */
export function formatAge(ms: number): string {
	const mins = Math.round(ms / 60000);
	if (mins < 60) return `${mins}m`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}
