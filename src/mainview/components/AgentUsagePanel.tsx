import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { AgentAccountIdentity, AgentAccountKind, AgentAccountsState, PinnedClaudeLogin, RoutableAccountKind } from "../../shared/agent-accounts";
import { AUTO_ACCOUNT_ID, ROUTABLE_ACCOUNT_KINDS, managedClaudeTwin, managedCodexTwin, shortClaudeConfigDir } from "../../shared/agent-accounts";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport } from "../../shared/rate-limits";
import { findAgySnapshotByEmail, findRateLimitSnapshot, hasReportedLimits, isUnlimitedRateLimitSnapshot, newerRateLimitSnapshot } from "../../shared/rate-limits";
import { api } from "../rpc";
import { toast } from "../toast";
import { useT, type TFunction } from "../i18n";
import type { OpenTaskUsage } from "../hooks/useOpenTaskUsage";
import { notifyAgentAccountsChanged } from "./AgentAccountIndicator";
import { autoRowEarned } from "./auto-account-ui";
import { dev3AutoOffered, dev3DefaultChoice, type HarnessAccountInfo, type HarnessAccountsState } from "../../shared/harness-accounts";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";
import { HarnessAccountIdentity, HarnessAccountLimits } from "../harness/HarnessAccountCard";
import { harnessAccountText } from "../harness/HarnessAccountName";
import { accountOrdinal } from "../harness/model-routes";
import UsageSessionsStrip from "./UsageSessionsStrip";
import {
	ACCOUNT_CARD_CLASS,
	AccountCardHeader,
	AccountIdentityLine,
	AccountQuotaLines,
	CapturedAgeSuffix,
	LimitsNotReported,
	SOURCE_NAMES,
	type AccountLine,
	hasQuotaLines,
	resolveAccount,
	useNoGaugeText,
} from "./rate-limit-ui";

/** Account kinds with limit windows shown per account; omp and pi report none. */
type UsageKind = RoutableAccountKind;
/** Kimi rows come from opted-in catalog providers, not from agent accounts. */
type UsageSource = UsageKind | "kimi";

/** One card in the panel: an account (or a leftover reading) plus its usage. */
interface UsageRow {
	key: string;
	kind: UsageSource;
	accountId: string | null;
	/** Set on a project-pinned `CLAUDE_CONFIG_DIR` login; such rows are informational. */
	configDir: string | null;
	account: AccountLine | null;
	/** Extra chip next to the identity ("Default login", "Unmanaged login", "Project login"). */
	chip: string | null;
	snap: AgentRateLimitSnapshot | null;
	isDefault: boolean;
	/** false for informational rows: codex's unmanaged login and readings whose
	 *  account is gone — there is nothing to make default. */
	selectable: boolean;
	/** The "Auto (balanced)" row: making it default routes launches by usage. */
	auto?: boolean;
	/** A Kimi provider opted into tracking with no API key stored. */
	missingKey?: boolean;
}

function identityLine(identity: AgentAccountIdentity | null): AccountLine | null {
	if (!identity?.email) return null;
	return {
		name: identity.email,
		email: identity.email,
		organization: identity.organization ?? null,
		planLabel: identity.planLabel ?? null,
		isApi: false,
	};
}

const rowIdentity = (accountId: string | null, configDir: string | null) => `${accountId ?? "system"}|${configDir ?? ""}`;

/** Everything that distinguishes one row from another, spoken. Several accounts
 *  legitimately share an email, so the name alone names three rows at once. */
function spokenName(row: UsageRow, fallback: string): string {
	const account = row.account;
	if (!account) return fallback;
	const extras = [account.organization, account.planLabel, row.chip].filter((part): part is string => !!part);
	return [account.name, ...extras].join(" · ");
}

/** Rows for one provider: its accounts first (the switchable set), then the
 *  logins projects pin via `CLAUDE_CONFIG_DIR`, then any reading left over from
 *  an account or pin that no longer exists. */
function rowsForKind(
	kind: UsageKind,
	accounts: AgentAccountsState | null,
	report: AgentRateLimitsReport,
	pinnedLogins: PinnedClaudeLogin[],
	labels: { systemLogin: string; agySystemLogin: string; unmanaged: string; projectLogin: (dir: string) => string; auto: string },
	projectPinned = false,
): UsageRow[] {
	const rows: UsageRow[] = [];
	const kindState = accounts?.[kind] ?? null;
	const autoDefault = kindState?.autoDefault === true;
	// With Auto as the default no single account is: their radios all read off.
	const activeId = autoDefault ? AUTO_ACCOUNT_ID : (kindState?.activeId ?? null);
	const named = (name: string): AccountLine => ({
		name,
		email: null,
		organization: null,
		planLabel: null,
		isApi: false,
	});

	// ~/.codex signed into a managed account's identity is that account, not a
	// second login: its readings land on the managed row and never get one of their own.
	const codexTwin = kind === "codex" ? managedCodexTwin(accounts) : null;

	// ~/.claude on a managed account's subscription is one row, named as both: its figures are the same.
	const claudeTwin = kind === "claude" && !projectPinned ? managedClaudeTwin(accounts) : null;

	// Auto is worth a row once two distinct subscription logins could be balanced.
	if (accounts && kindState && autoRowEarned(accounts, kind)) {
		rows.push({
			key: `${kind}:auto`,
			kind,
			accountId: AUTO_ACCOUNT_ID,
			configDir: null,
			account: named(labels.auto),
			chip: null,
			snap: null,
			isDefault: autoDefault,
			selectable: true,
			auto: true,
		});
	}

	// The system login is a real default only for Claude; Codex's current login is
	// unmanaged (dev3 never wrote it), so it stays informational — same rule the
	// settings section and the launch-picker switcher follow.
	// Inside a project whose pin is in force, the default login is never used.
	if (kind === "claude" && !projectPinned && !claudeTwin) {
		const identity = resolveAccount("claude", accounts, null);
		const snap = findRateLimitSnapshot(report, "claude", null);
		// With no managed account there is nothing to switch between. Beside project
		// pins, a default login nobody is signed into is noise, and any usage on it
		// is a pre-pin reading older builds misfiled under ~/.claude.
		const isChoice = (kindState?.accounts.length ?? 0) > 0;
		const misfiled = !identity && pinnedLogins.length > 0;
		if (identity || isChoice || (snap && !misfiled)) rows.push({
			key: "claude:system",
			kind,
			accountId: null,
			configDir: null,
			account: identity ?? named(labels.systemLogin),
			// With no identity to show, the row's own name already says "default
			// login" - a chip repeating it would print the label twice.
			chip: identity ? labels.systemLogin : null,
			snap,
			isDefault: activeId === null,
			selectable: true,
		});
	} else if (kind === "agy") {
		// The system login's email is not readable, so no dump can be matched to it: no bars.
		if ((kindState?.accounts.length ?? 0) > 0) rows.push({
			key: "agy:system",
			kind,
			accountId: null,
			configDir: null,
			account: named(labels.agySystemLogin),
			chip: null,
			snap: null,
			isDefault: activeId === null,
			selectable: true,
		});
	} else if (kind === "codex" && activeId === null && accounts?.codex.currentIdentity) {
		const identity = resolveAccount("codex", accounts, null);
		rows.push({
			key: "codex:unmanaged",
			kind,
			accountId: null,
			configDir: null,
			account: identity ?? named(labels.unmanaged),
			chip: identity ? labels.unmanaged : null,
			snap: findRateLimitSnapshot(report, "codex", null),
			isDefault: true,
			selectable: false,
		});
	}

	for (const account of kindState?.accounts ?? []) {
		const own = kind === "agy" ? findAgySnapshotByEmail(report, account.identity?.email) : findRateLimitSnapshot(report, kind, account.id);
		const line = resolveAccount(kind, accounts, account.id) ?? named(account.label);
		rows.push({
			key: `${kind}:${account.id}`,
			kind,
			accountId: account.id,
			configDir: null,
			// agy's token file carries no plan: the plan badge comes from the matched dump.
			account: kind === "agy" ? { ...line, planLabel: line.planLabel ?? own?.planType ?? null } : line,
			chip: account.id === claudeTwin?.id ? labels.systemLogin : null,
			snap: account.id === codexTwin?.id ? newerRateLimitSnapshot(own, findRateLimitSnapshot(report, kind, null)) : own,
			isDefault: account.id === activeId || (activeId === null && account.id === claudeTwin?.id),
			selectable: true,
		});
	}

	// A pinned login is never "the default": the project's config picks it, not
	// this switcher, so its row only reports usage. A folder signed in to a managed
	// account is that account: its readings land on the account's row above.
	if (kind === "claude") {
		for (const login of pinnedLogins) {
			if (login.accountId && kindState?.accounts.some((a) => a.id === login.accountId)) continue;
			const chip = labels.projectLogin(shortClaudeConfigDir(login.configDir));
			const identity = identityLine(login.identity);
			rows.push({
				key: `claude:dir:${login.configDir}`,
				kind,
				accountId: null,
				configDir: login.configDir,
				account: identity ?? named(chip),
				chip: identity ? chip : null,
				snap: findRateLimitSnapshot(report, "claude", null, login.configDir),
				isDefault: false,
				selectable: false,
			});
		}
	}

	const known = new Set(rows.map((row) => rowIdentity(row.accountId, row.configDir)));
	if (kind === "claude" || codexTwin) known.add(rowIdentity(null, null)); // shown above, or deliberately left out
	// agy readings carry a hash, not the account id: one is shown above when a managed account has its email.
	const agyEmails = new Set((kind === "agy" ? (kindState?.accounts ?? []) : []).flatMap((a) => (a.identity?.email ? [a.identity.email.toLowerCase()] : [])));
	for (const snap of report.snapshots) {
		if (snap.source !== kind) continue;
		if (kind === "agy" && snap.accountLabel && agyEmails.has(snap.accountLabel.toLowerCase())) continue;
		const id = snap.accountId ?? null;
		const configDir = snap.configDir ?? null;
		if (known.has(rowIdentity(id, configDir))) continue;
		const dirChip = configDir ? labels.projectLogin(shortClaudeConfigDir(configDir)) : null;
		const agyIdentity = kind === "agy"
			? identityLine({ email: snap.accountLabel ?? null, organization: null, plan: null, planLabel: snap.planType, accountId: null })
			: null;
		// With no managed agy account the readings are plain information, as they were before accounts.
		const agyInformational: AccountLine | null = kind === "agy" && !kindState?.accounts.length
			? { name: snap.accountLabel ?? null, email: snap.accountLabel ?? null, organization: null, planLabel: snap.planType, isApi: false }
			: null;
		rows.push({
			key: `${kind}:orphan:${rowIdentity(id, configDir)}`,
			kind,
			accountId: id,
			configDir,
			account: configDir
				? named(dirChip!)
				: kind === "agy"
					? agyInformational ?? agyIdentity ?? named(labels.unmanaged)
					: resolveAccount(kind, accounts, id),
			// A reading from the provider's own login while a managed account is the
			// default: name it, so "why can't I pick this one?" answers itself.
			chip: configDir ? null : kind === "agy" ? (agyIdentity && !agyInformational ? labels.unmanaged : null) : id === null ? (kind === "codex" ? labels.unmanaged : labels.systemLogin) : null,
			snap,
			isDefault: false,
			selectable: false,
		});
	}
	return rows;
}

/** One informational row per opted-in Kimi provider, with or without a reading. */
function kimiRows(report: AgentRateLimitsReport): UsageRow[] {
	return (report.usageProviders ?? [])
		.filter((p) => p.source === "kimi-code")
		.map((p) => ({
			key: `kimi:${p.id}`,
			kind: "kimi",
			accountId: null,
			configDir: null,
			account: { name: p.label, email: null, organization: null, planLabel: null, isApi: false },
			chip: null,
			snap: report.snapshots.find((s) => s.source === "kimi" && s.providerId === p.id) ?? null,
			isDefault: false,
			selectable: false,
			missingKey: p.missingKey,
		}));
}

/** One choice of the dev3 group: Auto, or an account with every sign-in it holds. */
interface Dev3Row {
	key: string;
	/** What the host stores: `"auto"` or the account's id. */
	choice: string;
	account: HarnessAccountInfo | null;
	isDefault: boolean;
}

function dev3Rows(state: HarnessAccountsState | null): Dev3Row[] {
	if (!state?.accounts.length) return [];
	const chosen = dev3DefaultChoice(state);
	const row = (choice: string, account: HarnessAccountInfo | null): Dev3Row => ({ key: `dev3:${choice}`, choice, account, isDefault: choice === chosen });
	return [...(dev3AutoOffered(state) ? [row(AUTO_ACCOUNT_ID, null)] : []), ...state.accounts.map((account) => row(account.id, account))];
}

/** Auto, or an account of dev3's own agent: each sign-in over its own limits, since one account can spend two subscriptions. */
function Dev3RowBody({ row: { account, isDefault }, accounts, report }: { row: Dev3Row; accounts: readonly HarnessAccountInfo[]; report: AgentRateLimitsReport }) {
	const t = useT();
	const line = (identity: ReactNode, first = true) => (
		<span className="flex items-start gap-1.5">
			<span className="mt-0.5 flex w-3 shrink-0">{first && <RadioMark checked={isDefault} selectable={!account || account.signIns.length > 0} />}</span>
			<span className="min-w-0 flex-1">{identity}</span>
			{first && isDefault && <DefaultChip />}
		</span>
	);
	if (!account) return line(<span className="font-medium text-fg-2">{t("launch.accountAuto")}</span>);
	if (account.signIns.length === 0) {
		return line(
			<span className="flex items-center justify-between gap-1.5">
				<HarnessAccountIdentity account={account} signIns={[]} ordinal={accountOrdinal(accounts, account)} wrap={false} />
				<span className="shrink-0 text-micro text-fg-muted">{t("harnessAccounts.notSignedIn")}</span>
			</span>,
		);
	}
	return account.signIns.map((signIn, index) => (
		<span key={signIn.provider} className={`flex flex-col gap-1 ${index ? "mt-1" : ""}`} data-testid="usage-dev3-sign-in">
			{/* The user's own name for the account stands once, under its first sign-in. */}
			{line(<HarnessAccountIdentity account={index ? { ...account, named: "auto" } : account} signIns={[signIn]} provider={signIn.provider} ordinal={index ? null : accountOrdinal(accounts, account, signIn.provider)} />, index === 0)}
			<HarnessAccountLimits report={report} accountId={account.id} signIn={signIn} />
		</span>
	));
}

interface RadioCardProps {
	label: string;
	checked: boolean;
	inert: boolean;
	/** Roving tabindex: one stop per group, so Tab does not walk every account. */
	focusable: boolean;
	onSetDefault: () => void;
	onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
	rowRef: (el: HTMLButtonElement | null) => void;
	children: ReactNode;
}

function RadioCard({ label, checked, inert, focusable, onSetDefault, onKeyDown, rowRef, children }: RadioCardProps) {
	return (
		<button
			ref={rowRef}
			type="button"
			role="radio"
			aria-checked={checked}
			aria-disabled={inert || undefined}
			tabIndex={focusable ? 0 : -1}
			// Only an actionable row gets the "make default" name; an informational
			// one would otherwise promise something the click cannot do.
			aria-label={inert ? undefined : label}
			onClick={() => {
				if (inert) return;
				onSetDefault();
			}}
			onKeyDown={onKeyDown}
			className={`${ACCOUNT_CARD_CLASS} w-full text-left ${checked ? "border-accent/50" : ""} ${inert ? "cursor-default" : "cursor-pointer hover:bg-elevated-hover"} transition-colors`}
		>
			{children}
		</button>
	);
}

function RadioMark({ checked, selectable = true }: { checked: boolean; selectable?: boolean }) {
	return <span aria-hidden className={`w-3 h-3 rounded-full border-2 shrink-0 ${checked ? "border-accent bg-accent" : selectable ? "border-fg-muted/50" : "border-transparent"}`} />;
}

function DefaultChip() {
	const t = useT();
	return <span className="text-success text-micro px-1 py-px bg-success/15 rounded shrink-0">{t("settings.accountsActive")}</span>;
}

function UsageRowCard({
	row,
	now,
	readOnly,
	inert,
	focusable,
	onSetDefault,
	onKeyDown,
	rowRef,
	t,
}: {
	row: UsageRow;
	now: number;
	readOnly: boolean;
	inert: boolean;
	/** Roving tabindex: one stop per group, so Tab does not walk every account. */
	focusable: boolean;
	onSetDefault: () => void;
	onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
	rowRef: (el: HTMLButtonElement | null) => void;
	t: TFunction;
}) {
	const name = spokenName(row, SOURCE_NAMES[row.kind] ?? row.kind);
	const body = (
		<>
			<div className="flex items-center gap-1.5">
				<RadioMark checked={row.isDefault} selectable={row.selectable} />
				<span className="min-w-0 flex-1">
					<AccountCardHeader
						source={row.kind}
						account={row.account}
						unlimited={row.snap ? isUnlimitedRateLimitSnapshot(row.snap) : false}
						publicName={row.auto}
					/>
				</span>
				{row.chip && !row.configDir ? (
					<span title={row.chip} className="text-fg-3 text-micro px-1 py-px bg-raised rounded truncate max-w-[45%] streamer-private">{row.chip}</span>
				) : null}
				{row.isDefault ? <DefaultChip /> : null}
				{/* An account with nothing to plot says so on its headline instead of
				    spending a whole second line on three muted words. */}
				{!row.snap && !row.auto ? (
					<span className="text-fg-muted text-micro shrink-0">
						{row.missingKey ? t("rateLimits.noApiKey") : t("rateLimits.noRecentData")}
					</span>
				) : null}
				{row.snap && hasReportedLimits(row.snap) && !hasQuotaLines(row.snap) ? (
					<span className="shrink-0 tabular-nums">
						<CapturedAgeSuffix capturedAt={row.snap.capturedAt} now={now} />
					</span>
				) : null}
			</div>
			{/* A pinned dir's label is long; inline it squeezes the identity to "Cla". */}
			{row.chip && row.configDir ? (
				<div className="pl-[18px] text-fg-3 text-micro truncate streamer-private" title={row.configDir}>
					{row.chip}
				</div>
			) : null}
			{!row.snap && row.missingKey ? (
				<div className="pl-[18px] text-fg-3 text-micro">{t("rateLimits.noApiKeyHint")}</div>
			) : null}
			{row.snap && hasQuotaLines(row.snap) ? <AccountQuotaLines snap={row.snap} now={now} /> : null}
			{/* Its own line, not a headline suffix: the sentence is long enough to
			    squeeze the account's email down to "dev@…". */}
			{row.snap && !hasReportedLimits(row.snap) ? (
				<LimitsNotReported capturedAt={row.snap.capturedAt} now={now} className="text-fg-3 tabular-nums" />
			) : null}
		</>
	);
	// Read-only readings (Kimi, agy before any managed account): no radio, no tab stop, nothing to switch.
	if (readOnly) return <div className={`${ACCOUNT_CARD_CLASS} w-full text-left`}>{body}</div>;
	return (
		<RadioCard label={t("rateLimits.makeDefault", { label: name })} checked={row.isDefault} inert={inert} focusable={focusable} onSetDefault={onSetDefault} onKeyDown={onKeyDown} rowRef={rowRef}>
			{body}
		</RadioCard>
	);
}

/** The open chat's sign-in, where no terminal login below is known to spend the same subscription: the pill's figures always stand in the menu too. */
function ChatAccountCard({ chat, now }: { chat: OpenTaskUsage; now: number }) {
	const t = useT();
	const noGaugeText = useNoGaugeText();
	const { snap, payPerUse } = chat;
	const unlimited = !!snap && isUnlimitedRateLimitSnapshot(snap);
	return (
		<div className="space-y-1" role="group" aria-label={t("rateLimits.thisChat")} data-testid="usage-this-chat">
			<div className="px-2 text-fg-muted text-micro font-semibold uppercase tracking-wider">{t("rateLimits.thisChat")}</div>
			<div className={`${ACCOUNT_CARD_CLASS} w-full text-left`}>
				<AccountIdentityLine
					provider={chat.signIn ?? ""}
					name={chat.name ? { text: chat.name, isPrivate: true } : null}
					organization={chat.team ? { text: chat.team, isPrivate: true } : null}
					trailing={unlimited && <span className="ml-auto text-success-strong text-micro px-1 py-px bg-success/10 rounded shrink-0 font-medium">{t("rateLimits.unlimited")}</span>}
				/>
				{snap && hasQuotaLines(snap) ? (
					<AccountQuotaLines snap={snap} now={now} />
				) : unlimited ? null : snap && !payPerUse ? (
					<LimitsNotReported capturedAt={snap.capturedAt} now={now} className="text-fg-3 tabular-nums" hint={t("launch.dev3LimitsNotReportedHint")} />
				) : (
					<span className="text-fg-3">{noGaugeText(snap, payPerUse)}</span>
				)}
				{snap?.assumed && <span className="text-fg-3">{t("rateLimits.fromCodex")}</span>}
			</div>
		</div>
	);
}

/**
 * Usage details for every agent account: the quota cards the header pill has
 * always shown, plus the settings screen's radio semantics — picking a card
 * makes that account the default for new launches (running sessions keep their
 * login). Rendered as the pill's own anchored flyout (or a BottomSheet on
 * narrow), never as a centred dialog: the readout belongs next to the pill it
 * explains, not on top of the whole board.
 *
 * A durable setting must not be one stray click away from a panel the pointer
 * merely passed through, so the rows arm rather than being born live. What arms
 * them is dwell: the pointer resting inside the panel for ARM_DELAY_MS. A
 * pointer crossing the header towards another icon never lingers there, while a
 * user who came to switch accounts has already spent longer than that reading
 * the rows. `interactive` is the arming that needs no dwell — a pinned flyout,
 * or the narrow sheet the user deliberately opened.
 *
 * It used to be the pin alone, and the pin is a click on the pill ABOVE the
 * panel: the affordance for using a panel sat outside it, so the rows read as
 * simply dead.
 */

/** Long enough that a pointer merely travelling across the panel never arms it,
 *  short enough to be over before anyone can read a row and reach for it. */
const ARM_DELAY_MS = 300;

export default function AgentUsagePanel({
	report,
	accounts,
	dev3Accounts = null,
	pinnedLogins = [],
	projectPinned = false,
	projectId = null,
	chat = null,
	interactive,
	onOpenSettings,
	onOpenSessions,
}: {
	report: AgentRateLimitsReport;
	accounts: AgentAccountsState | null;
	/** The accounts of dev3's own agent; null while it is off or not read yet. */
	dev3Accounts?: HarnessAccountsState | null;
	/** Logins projects pin via `CLAUDE_CONFIG_DIR`; each gets an informational row. */
	pinnedLogins?: PinnedClaudeLogin[];
	/** The screen's project pins its own login, so the default login is left out. */
	projectPinned?: boolean;
	/** The screen's project; only its tasks' sessions count. Null counts all. */
	projectId?: string | null;
	/** The open dev3 Agent chat's account, when no row here is its subscription. */
	chat?: OpenTaskUsage | null;
	interactive: boolean;
	onOpenSettings: () => void;
	/** Opens the full Sessions screen. A navigation, so the dwell gate does not apply. */
	onOpenSessions?: () => void;
}) {
	const t = useT();
	const sessions = (report.sessions ?? []).filter((s) => !projectId || s.projectId === projectId);
	const [busy, setBusy] = useState(false);
	const [dwelled, setDwelled] = useState(false);
	const dwellTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const now = Date.now();
	const rowRefs = useRef(new Map<string, HTMLButtonElement>());
	/** Row keys in render order, so the pin-focus effect does not depend on the
	 *  freshly-rebuilt blocks array. */
	const orderedKeys = useRef<{ key: string; isDefault: boolean }[]>([]);

	const save = useCallback(async (label: string, write: () => Promise<unknown>) => {
		setBusy(true);
		try {
			// Same contract as Settings → Agent Accounts: the default is only the
			// preselect for future launches, so no confirmation is needed. The toast
			// is the receipt — hover-out can close this panel before the moved
			// "Default" chip is ever seen.
			await write();
			toast.success(t("rateLimits.defaultSwitched", { label }), { source: "settings" });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : String(err), { source: "settings" });
		} finally {
			setBusy(false);
		}
	}, [t]);

	const setDefault = (kind: AgentAccountKind, accountId: string | null, label: string) =>
		save(label, async () => {
			await api.request.setActiveAgentAccount({ kind, accountId });
			notifyAgentAccountsChanged();
		});

	const labels = {
		systemLogin: t("settings.accountsDefaultLogin", { dir: accounts?.claude.systemConfigDir ?? "~/.claude" }),
		agySystemLogin: t("settings.accountsAgyDefaultLogin"),
		unmanaged: t("settings.accountsUnmanaged"),
		projectLogin: (dir: string) => t("settings.accountsProjectLogin", { dir }),
		auto: t("launch.accountAuto"),
	};
	const blocks: { kind: UsageSource; rows: UsageRow[] }[] = [
		...ROUTABLE_ACCOUNT_KINDS.map((kind) => ({ kind, rows: rowsForKind(kind, accounts, report, pinnedLogins, labels, projectPinned) })),
		{ kind: "kimi" as const, rows: kimiRows(report) },
	].filter((block) => block.rows.length > 0);

	const armed = interactive || dwelled;
	// Kimi, and agy until a managed agy account exists, are readings only.
	const isReadOnly = (kind: UsageSource) => kind === "kimi" || (kind === "agy" && !accounts?.agy.accounts.length);
	const isInert = (row: UsageRow) => busy || !armed || !row.selectable || row.isDefault;
	const ownRows = dev3Rows(dev3Accounts);
	const ownStop = ownRows.find((row) => row.isDefault) ?? ownRows[0];
	orderedKeys.current = [...ownRows, ...blocks.flatMap((block) => block.rows)].map(({ key, isDefault }) => ({ key, isDefault }));

	// Pinning is the moment the panel becomes usable to a KEYBOARD, so it is also
	// the moment focus belongs inside it: the panel is portaled to <body>, so Tab
	// from the pill would otherwise walk the rest of the header instead of
	// entering it. Deliberately not keyed to `armed` — dwelling means the pointer
	// is there, and moving focus under a mouse user steals it from wherever they
	// were typing.
	useEffect(() => {
		if (!interactive) return;
		const rows = orderedKeys.current;
		const target = rows.find((row) => row.isDefault) ?? rows[0];
		if (target) rowRefs.current.get(target.key)?.focus();
	}, [interactive]);

	useEffect(() => () => {
		if (dwellTimer.current !== null) clearTimeout(dwellTimer.current);
	}, []);

	/** Arrows move focus only; Enter/Space commits. Selection-follows-focus is the
	 *  radiogroup norm, but here a selection writes durable state — arrowing past
	 *  three accounts must not switch the default three times. */
	const onRowKeyDown = (rowsInGroup: ReadonlyArray<{ key: string }>, index: number) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
		const delta = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
		if (delta === 0) return;
		e.preventDefault();
		const next = rowsInGroup[(index + delta + rowsInGroup.length) % rowsInGroup.length];
		if (next) rowRefs.current.get(next.key)?.focus();
	};

	const rowRef = (key: string) => (el: HTMLButtonElement | null) => {
		if (el) rowRefs.current.set(key, el);
		else rowRefs.current.delete(key);
	};

	return (
		// p-1.5 (6px) inside the flyout's rounded-xl (12px) makes the cards'
		// rounded-md (6px) concentric with the panel's own corners.
		<div
			className="p-1.5 space-y-1.5 text-xs"
			onMouseEnter={() => {
				if (dwellTimer.current !== null) clearTimeout(dwellTimer.current);
				dwellTimer.current = setTimeout(() => {
					dwellTimer.current = null;
					setDwelled(true);
				}, ARM_DELAY_MS);
			}}
			onMouseLeave={() => {
				if (dwellTimer.current !== null) clearTimeout(dwellTimer.current);
				dwellTimer.current = null;
				setDwelled(false);
			}}
		>
			{/* Hint and the way out share one line. The way out used to be a
			    full-width bordered button pinned to the bottom on its own sticky
			    strip — 46px of chrome for a link nobody opens twice. */}
			<div className="flex items-baseline gap-2 px-2 pt-0.5 pb-0.5">
				{/* One line, never two states: the arming window is shorter than the
				    time it takes to read a row, so a "not yet" hint would only flicker. */}
				<p className="min-w-0 flex-1 text-fg-3 leading-snug">{t("rateLimits.panelSubtitle")}</p>
				<button
					type="button"
					onClick={onOpenSettings}
					className="shrink-0 rounded text-accent hover:text-accent-emphasis active:scale-[0.96] transition-[color,scale]"
				>
					{t("rateLimits.manageAccounts")}
				</button>
			</div>
			{chat && <ChatAccountCard chat={chat} now={now} />}
			{dev3Accounts && ownRows.length > 0 && (
				<div className="space-y-1" data-testid="usage-dev3">
					<div className="px-2 text-fg-muted text-micro font-semibold uppercase tracking-wider">{OWN_AGENT_NAME}</div>
					<div role="radiogroup" aria-label={OWN_AGENT_NAME} className="space-y-1">
						{ownRows.map((row, index) => {
							const label = row.account ? harnessAccountText(t, row.account) : t("launch.accountAuto");
							// A signed-out account is no click away: new launches could not start on it.
							const selectable = !row.account || row.account.signIns.length > 0;
							return (
								<RadioCard
									key={row.key}
									label={t("rateLimits.makeDefault", { label })}
									checked={row.isDefault}
									inert={busy || !armed || !selectable || row.isDefault}
									focusable={row.key === ownStop?.key}
									onSetDefault={() => void save(label, () => api.request.setDefaultHarnessAccount({ accountId: row.choice }))}
									onKeyDown={onRowKeyDown(ownRows, index)}
									rowRef={rowRef(row.key)}
								>
									<Dev3RowBody row={row} accounts={dev3Accounts.accounts} report={report} />
								</RadioCard>
							);
						})}
					</div>
				</div>
			)}
			{blocks.map((block) => {
				// One tab stop per group: the current default, or the first row.
				const stop = block.rows.find((row) => row.isDefault) ?? block.rows[0];
				return (
					<div key={block.kind} className="space-y-1">
						<div className="px-2 text-fg-muted text-micro font-semibold uppercase tracking-wider">
							{SOURCE_NAMES[block.kind] ?? block.kind}
						</div>
						<div
							role={isReadOnly(block.kind) ? "group" : "radiogroup"}
							aria-label={SOURCE_NAMES[block.kind] ?? block.kind}
							className="space-y-1"
						>
							{block.rows.map((row, index) => (
								<UsageRowCard
									key={row.key}
									row={row}
									now={now}
									readOnly={isReadOnly(row.kind)}
									inert={isInert(row)}
									focusable={row.key === stop?.key}
									onSetDefault={() => {
										if (row.kind === "kimi" || isReadOnly(row.kind)) return;
										void setDefault(row.kind, row.accountId, spokenName(row, SOURCE_NAMES[row.kind] ?? row.kind));
									}}
									onKeyDown={onRowKeyDown(block.rows, index)}
									rowRef={rowRef(row.key)}
									t={t}
								/>
							))}
						</div>
					</div>
				);
			})}
			<UsageSessionsStrip sessions={sessions} onOpenAll={onOpenSessions} />
		</div>
	);
}
