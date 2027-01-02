import { useEffect, useState } from "react";
import { api } from "../rpc";
import { OPEN_SETTINGS_SECTION_EVENT } from "../state";
import { useT } from "../i18n";
import { useAgentRateLimitsReport } from "../hooks/useAgentRateLimitsReport";
import { type OpenTaskUsage, useOpenTaskUsage } from "../hooks/useOpenTaskUsage";
import { useHeaderFlyout } from "../hooks/useHeaderFlyout";
import { useAgents } from "../hooks/useAgents";
import { useHarnessAccounts } from "../harness/use-harness-accounts";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import BottomSheet from "./BottomSheet";
import HeaderFlyoutPanel from "./HeaderFlyoutPanel";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport } from "../../shared/rate-limits";
import {
	RATE_LIMIT_DANGER_PERCENT,
	RATE_LIMIT_WARN_PERCENT,
	formatResetDelta,
	hasReportedLimits,
	headerPillWindows,
	isUnlimitedRateLimitSnapshot,
	latestRateLimitSnapshot,
	scopeRateLimitSnapshots,
	worstSnapshotWindow,
} from "../../shared/rate-limits";
import type { Task } from "../../shared/types";
import type { AgentAccountsState } from "../../shared/agent-accounts";
import { AGENT_ACCOUNTS_CHANGED_EVENT, claudeLoginScope, useProjectClaudePin, usePinnedClaudeLogins } from "./AgentAccountIndicator";
import { LimitMiniBars, resolveAccount, SOURCE_NAMES, useNoGaugeText, useWindowLabel } from "./rate-limit-ui";
import AgentUsagePanel from "./AgentUsagePanel";

/** Panel width in px — wide enough for a "label · bar · % · reset" line. */
const PANEL_WIDTH = 26 * 16;

/** Whose figures the pill shows, once there are several to mix up: the team, or the account's name where two share a team. */
function pillAccount(shown: AgentRateLimitSnapshot | null, all: AgentRateLimitSnapshot[], accounts: AgentAccountsState | null): string | null {
	const accountOf = (snapshot: AgentRateLimitSnapshot) => (snapshot.source === "kimi" || snapshot.configDir ? null : resolveAccount(snapshot.source, accounts, snapshot.accountId));
	const mine = shown && accountOf(shown);
	if (!mine) return null;
	const same = (other: ReturnType<typeof accountOf>) => other?.email === mine.email && other?.organization === mine.organization;
	const others = all.filter(hasReportedLimits).map(accountOf).filter((other) => !same(other));
	if (others.length === 0) return null;
	return mine.organization && !others.some((other) => other?.organization === mine.organization) ? mine.organization : (mine.email ?? mine.name);
}

/** The open task's account goes by its name once there is another to take it for, or no figure to show. */
function openTaskName(open: OpenTaskUsage, report: AgentRateLimitsReport, accounts: AgentAccountsState | null): string | null {
	const measured = [...report.snapshots, ...(report.dev3Agent ?? [])].filter(hasReportedLimits);
	const figures = new Set(measured.map((snapshot) => `${snapshot.source}:${snapshot.windows.map((w) => `${w.id}=${w.usedPercent}@${w.resetsAt}`).join()}`));
	if (open.snap && figures.size <= 1) return null;
	const people = accounts ? [accounts.claude.systemIdentity, accounts.codex.currentIdentity, ...accounts.claude.accounts.map((a) => a.identity), ...accounts.codex.accounts.map((a) => a.identity)] : [];
	const sharedTeam = people.some((other) => other?.organization === open.team && other?.email !== open.name);
	return open.team && !sharedTeam ? open.team : open.name;
}

/**
 * Ambient agent rate-limit indicator (global header, stateful-indicators zone).
 * "Battery gauge" for the account-wide Claude/Codex limit windows so a
 * dev running many parallel agents is never blindsided by hitting a limit.
 * Hidden until usable data exists. With a task open it shows the account that
 * task spends, the same as the chat's own meter; with none open, the most
 * recently active account. Unlimited credits count as 0% used.
 * Hovering drops its panel below the pill — read-only while it is merely
 * hovered. A click PINS it, and only then do its per-account cards become the
 * settings screen's radio control for the default account: a durable setting
 * must not be one stray click away from a panel the pointer passed through.
 * Codex monthly credits come from a cached app-server account read; all other
 * data comes from local files — see rate-limit-monitor.ts.
 * Inside a project only that project's Claude login and its tasks' sessions
 * count; with none in scope (dashboard, settings) every login and session does.
 */
function RateLimitIndicator({
	compact = false,
	projectId = null,
	task,
	onOpenSessions,
}: {
	compact?: boolean;
	projectId?: string | null;
	/** The task on screen. */
	task?: Task;
	onOpenSessions?: () => void;
}) {
	const t = useT();
	const report = useAgentRateLimitsReport();
	const [accounts, setAccounts] = useState<AgentAccountsState | null>(null);
	const isNarrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	// Same open/pin/position machinery as the memory-headroom readout: hover drops
	// the panel below the pill, a click pins it — and pinned is what unlocks its rows.
	const flyout = useHeaderFlyout({ variant: "bar", isNarrow, repositionKey: report });
	// The agents list names dev3 only while it is on; its accounts are read once the panel shows them.
	const dev3On = useAgents(flyout.open).some((agent) => agent.id === DEV3_AGENT_ID);
	const dev3Accounts = useHarnessAccounts(flyout.open && dev3On);
	// Re-read on every open: a project's pin lives in its config files, which
	// change without any push.
	const pinnedLogins = usePinnedClaudeLogins(flyout.open || !!task);

	useEffect(() => {
		function reload() {
			api.request
				.listAgentAccounts()
				.then(setAccounts)
				.catch(() => {
					// switcher unavailable — the tooltip just omits the account line
				});
		}
		reload();
		// An account switch elsewhere changes which login these limits belong to.
		window.addEventListener(AGENT_ACCOUNTS_CHANGED_EVENT, reload);
		return () => window.removeEventListener(AGENT_ACCOUNTS_CHANGED_EVENT, reload);
	}, []);

	// Re-resolved on every open, like the pinned logins: the pin lives in config files.
	const pin = useProjectClaudePin(projectId, flyout.open);
	const scope = claudeLoginScope(pin, accounts);
	const labelOf = useWindowLabel();
	const noGaugeText = useNoGaugeText();
	const open = useOpenTaskUsage(task, report, accounts, pinnedLogins.find((login) => login.configDir === pin) ?? null);
	const scoped: AgentRateLimitsReport | null = report
		? { ...report, snapshots: scopeRateLimitSnapshots(report.snapshots, scope) }
		: null;
	// Where no terminal login has a figure, dev3's own agent's last used one does: without it nothing would open the panel.
	const latestSnapshot = open ? open.snap : scoped ? (latestRateLimitSnapshot(scoped) ?? latestRateLimitSnapshot({ ...scoped, snapshots: scoped.dev3Agent ?? [] })) : null;
	// The pill spells out only headerPillWindows, so its colour, percent and label follow the
	// fullest of THOSE: a window it hides (agy's other models) must not colour what it shows.
	const latestWindow = latestSnapshot ? worstSnapshotWindow({ ...latestSnapshot, windows: headerPillWindows(latestSnapshot) }) : null;
	const unlimited = latestSnapshot ? isUnlimitedRateLimitSnapshot(latestSnapshot) : false;
	// Opted-in Kimi providers with no reading anywhere still need the pill: it is
	// the only way to the panel that says "no recent data". A keyless one never
	// gets a reading, so it does not hold an empty pill up; Settings says why.
	// A credits-only reading has nothing to draw either: words stand in for the bars.
	const reading = latestSnapshot && (latestSnapshot.windows.length > 0 || unlimited) ? latestSnapshot : null;
	const anyReading = !!report && [...report.snapshots, ...(report.dev3Agent ?? [])].length > 0;
	const noReading = !reading && ((open && anyReading) || (scoped?.usageProviders ?? []).some((p) => !p.missingKey));
	if (!scoped || (!reading && !noReading)) return null;

	const now = Date.now();
	const percent = latestWindow && !unlimited ? Math.round(latestWindow.usedPercent) : 0;
	const danger = percent >= RATE_LIMIT_DANGER_PERCENT;
	const warn = !danger && percent >= RATE_LIMIT_WARN_PERCENT;

	const latestReset = formatResetDelta(latestWindow?.resetsAt ?? null, now);
	const latestLabel = latestWindow ? labelOf(latestWindow) : null;
	// Every window spelled out: the 5h one tracks the session, the 7d one the week.
	// The colour still follows the fullest, so a red week cannot hide behind the hour.
	const pillWindows = reading
		? headerPillWindows(reading)
		: [{ id: "none", usedPercent: 0, resetsAt: null, windowMinutes: null, expired: true as const }];
	const noGauge = noGaugeText(latestSnapshot, open?.payPerUse ?? false);
	const ariaLabel = !reading || (!unlimited && !latestWindow)
		? `${t("rateLimits.panelTitle")}: ${noGauge}`
		: unlimited
		? `${t("rateLimits.panelTitle")}: ${SOURCE_NAMES[reading.source] ?? reading.source} ${t("rateLimits.unlimited")}`
		: `${t("rateLimits.panelTitle")}: ${SOURCE_NAMES[reading.source] ?? reading.source}${latestLabel ? ` ${latestLabel}` : ""} ${t("rateLimits.percentUsed", { percent })}${latestReset ? `, ${t("rateLimits.resetsIn", { time: latestReset })}` : ""}`;
	const account = open && report ? openTaskName(open, report, accounts) : pillAccount(reading, scoped.snapshots, accounts);
	const interactiveAriaLabel = `${account ? `${account} · ` : ""}${ariaLabel}. ${t("rateLimits.openAccounts")}`;


	const colorClasses = danger
		? "text-danger bg-danger/15 border-danger/30"
		: warn
			? "text-warning-strong bg-warning/15 border-warning/30"
			: "text-fg-3 border-transparent";

	const openAccountsSettings = () => {
		window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: "accounts" }));
	};

	const panel = (
		<AgentUsagePanel
			report={scoped}
			accounts={accounts}
			dev3Accounts={dev3Accounts}
			chat={open?.signIn && (!open.snap?.inTerminal || open.snap.assumed) ? open : null}
			pinnedLogins={scope ? pinnedLogins.filter((login) => login.configDir === scope.configDir) : pinnedLogins}
			projectPinned={!!scope?.configDir}
			projectId={projectId}
			// A sheet is opened deliberately and has no hover state to pass through;
			// the desktop flyout has to be pinned first.
			interactive={isNarrow || flyout.pinned}
			onOpenSettings={() => {
				flyout.close();
				openAccountsSettings();
			}}
			onOpenSessions={
				onOpenSessions &&
				(() => {
					flyout.close();
					onOpenSessions();
				})
			}
		/>
	);

	return (
		<>
			<button
				ref={flyout.anchorRef}
				type="button"
				aria-label={interactiveAriaLabel}
				data-help-id="header.rateLimits"
				className={`header-anim flex cursor-pointer select-none items-center gap-1.5 px-1.5 py-1 rounded-lg border transition-colors ${colorClasses}`}
				{...flyout.triggerProps}
			>
				{/* One mini bar per window the text spells out (5h on top, then 7d),
				    each filled to its own usage. An unlimited account renders one full
				    success bar (matching the ∞ chip) instead of a fake 0%. In compact
				    mode the bars ARE the whole pill. */}
				{(reading || compact || !open?.payPerUse) && <LimitMiniBars windows={unlimited ? [null] : pillWindows} />}
				{!compact && account && <span className="streamer-private max-w-[7rem] truncate text-micro" data-testid="rate-limit-account">{account}</span>}
				{!compact && noReading && open && <span className="whitespace-nowrap text-micro">{noGauge}</span>}
				{!compact && !noReading && (
					<span className="text-micro font-medium tabular-nums">
						{unlimited ? (
							t("rateLimits.unlimited")
						) : (
							<>
								{pillWindows.map((w, i) => (
									<span key={w.id}>
										{i > 0 ? <span className="mx-1 font-normal opacity-50">·</span> : null}
										<span className="mr-0.5 font-normal opacity-70">{labelOf(w)}</span>
										{w.expired ? "–" : `${Math.round(w.usedPercent)}%`}
									</span>
								))}
								{latestWindow && <span className="ml-0.5 text-nano font-normal opacity-70">{t("rateLimits.used")}</span>}
							</>
						)}
					</span>
				)}
			</button>
			{isNarrow ? (
				<BottomSheet
					open={flyout.open}
					onClose={flyout.close}
					title={t("rateLimits.panelTitle")}
					testId="agent-usage-sheet"
				>
					{panel}
				</BottomSheet>
			) : (
				flyout.open && (
					<HeaderFlyoutPanel
						flyout={flyout}
						width={PANEL_WIDTH}
						ariaLabel={t("rateLimits.panelTitle")}
						testId="agent-usage-panel"
					>
						{panel}
					</HeaderFlyoutPanel>
				)
			)}
		</>
	);
}

export default RateLimitIndicator;
