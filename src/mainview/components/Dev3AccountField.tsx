import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { UNPICKED_ACCOUNT_ID } from "../../shared/agent-accounts";
import { signInOf } from "../../shared/harness-account-label";
import type { HarnessComposerAccount } from "../../shared/harness-conversation";
import type { HarnessAutoPreview } from "../../shared/harness-usage";
import { type AgentRateLimitsReport, formatResetDelta } from "../../shared/rate-limits";
import { useT } from "../i18n";
import { HarnessAccountIdentity, HarnessAccountLimits } from "../harness/HarnessAccountCard";
import HarnessAccountName from "../harness/HarnessAccountName";
import { HarnessIcon } from "../harness/HarnessIcon";
import { ACCOUNT_SLOT, HarnessUnroutedNotes, moveRadioFocus, withAccount } from "../harness/HarnessRoutes";
import { autoModel, type LaunchProblem } from "../harness/launch-routes";
import { accountChoices, accountOrdinal, type ModelEntry, type ModelRoute, type ModelScope, rowAcrossRegions, sameScope, unroutedAccounts, servesModels, usableRoutes } from "../harness/model-routes";
import { type Dev3Launch, dev3LaunchProblem } from "../harness/use-dev3-launch";
import { useAgentRateLimitsReport } from "../hooks/useAgentRateLimitsReport";
import { useDialogPanelPosition } from "../utils/useDialogPanelPosition";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { autoReasonText } from "./auto-account-ui";
import { ACCOUNT_CARD_CLASS, AccountIdentityLine } from "./rate-limit-ui";

type T = ReturnType<typeof useT>;

/** Who Auto would take and why, in measured figures only; or why it takes nobody. */
function autoText(t: T, launch: Dev3Launch, preview: HarnessAutoPreview | null): ReactNode {
	if (!preview) return t("launch.dev3Checking");
	if (!preview.ok) return autoRefusalText(t, preview);
	const account = launch.accounts?.find((candidate) => candidate.id === preview.accountId);
	const reason = preview.basis === "only" ? t("launch.dev3AutoOnly") : autoReasonText(t, preview.reason);
	if (!account) return reason;
	const provider = launch.model?.provider;
	return <>{withAccount(t("launch.dev3AutoWouldRun", { account: ACCOUNT_SLOT }), <HarnessAccountName account={account} provider={provider} ordinal={accountOrdinal(launch.accounts ?? [], account, provider)} />)} · {reason}</>;
}

function autoRefusalText(t: T, preview: Extract<HarnessAutoPreview, { ok: false }>): string {
	const time = formatResetDelta(preview.earliestResetAt, Date.now());
	switch (preview.why) {
		case "no-account": return t("launch.dev3AutoNoAccount");
		case "excluded": return t("launch.dev3AutoExcluded");
		case "limits": return time ? t("launch.dev3AutoLimits", { time }) : t("launch.dev3AutoLimitsNoReset");
		case "no-reading": return t("launch.dev3AutoNoReading");
		case "unread-models": return t("launch.dev3AutoUnreadModels");
	}
}

function problemText(t: T, problem: LaunchProblem, model: string, preview: HarnessAutoPreview | null): string {
	switch (problem) {
		case "checking": return t("launch.dev3Checking");
		case "no-account": return t("launch.dev3NeedsAccount");
		case "removed": return t("launch.dev3AccountRemoved");
		case "signed-out": return t("launch.dev3AccountSignedOut");
		case "unpicked": return t("launch.dev3AccountUnpicked", { model });
		case "not-served": return t("launch.dev3AccountNotServed", { model });
		case "other-payer": return t("launch.dev3AccountOtherPayer", { model });
		case "nobody-serves": return t("launch.dev3NobodyServes", { model });
		case "needs-model": return t("launch.dev3NeedsModel");
		case "auto-model": return t("launch.dev3AutoNeedsModel");
		case "auto": return preview && !preview.ok ? autoRefusalText(t, preview) : t("launch.dev3Checking");
	}
}

export interface Dev3AccountFieldProps {
	id: string;
	launch: Dev3Launch;
	preview: HarnessAutoPreview | null;
	labelClass: string;
	/** Its place in the fields' grid; a line of its own unless given. */
	className?: string;
	onPick: (scope: ModelScope) => void;
	onAuto: () => void;
	/** Shows the models of every account; nothing changes until one is picked. */
	onBrowseAll: () => void;
	/** Those models are on show now. */
	browsingAll: boolean;
	/** A model several accounts can run, picked under All accounts: the list opens to ask which one. */
	asking: ModelEntry | null;
	onAnswer: (route: ModelRoute) => void;
	/** Closed without an answer: the launch stays as it was. */
	onAskClosed: () => void;
	onSignIn: (account: HarnessComposerAccount | null) => void;
	/** A default saved for new launches, not one launch's own account. */
	forDefault?: boolean;
}

/** The account a dev3 launch runs on, picked before its model: which sign-in pays, how, and what is left on it. */
export default function Dev3AccountField({ id, launch, preview, labelClass, className = "col-span-full min-w-0", onPick, onAuto, onBrowseAll, browsingAll, asking, onAnswer, onAskClosed, onSignIn, forDefault = false }: Dev3AccountFieldProps) {
	const t = useT();
	const [anchor, setAnchor] = useState<DOMRect | null>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const problemId = useId();
	const report = useAgentRateLimitsReport();
	const close = useCallback(() => {
		setAnchor(null);
		onAskClosed();
		buttonRef.current?.focus();
	}, [onAskClosed]);
	useEffect(() => {
		if (asking) setAnchor(buttonRef.current?.getBoundingClientRect() ?? null);
	}, [asking]);
	const { accounts, current, entry, route } = launch;
	if (!accounts) return null;
	const { auto } = current;
	const found = dev3LaunchProblem(launch, preview);
	// What Auto cannot tell right now is no fault of a saved default: every launch asks again.
	const passing = forDefault && (found === "needs-model" || found === "auto") && (found === "needs-model" || !!preview && !preview.ok && preview.why !== "no-account");
	const problem = passing ? null : found;
	// Nobody signed in yet is the first step, not a fault.
	const faulty = !!problem && problem !== "checking" && problem !== "no-account";
	const modelName = entry?.label ?? launch.model?.id ?? "";
	const signIns = current.account?.signIns ?? [];
	// With no model and an unread list, which sign-in pays is a guess: the account goes by all of them.
	const wanted = route?.option.provider ?? launch.model?.provider ?? (launch.ownModels ? launch.scope?.provider : undefined);
	const serving = wanted ? signInOf(signIns, wanted) : null;
	// With no sign-in for the model's provider, the account goes by the ones it has.
	const provider = serving || signIns.length === 0 ? wanted : undefined;
	const signInFix = problem === "no-account" || problem === "signed-out" || problem === "nobody-serves";
	return (
		<div className={className} data-testid="dev3-account-field">
			<label id={`${id}-label`} htmlFor={id} className={labelClass}>{t("launch.account")}</label>
			<button
				id={id}
				ref={buttonRef}
				type="button"
				data-testid="dev3-account-trigger"
				aria-haspopup="dialog"
				// The label alone would hide who pays from a screen reader.
				aria-labelledby={`${id}-label ${id}`}
				aria-expanded={anchor !== null}
				aria-describedby={problem ? problemId : undefined}
				// Names another thing for a moment: the dialog under it must not jump.
				style={browsingAll ? { minHeight: buttonRef.current?.offsetHeight } : undefined}
				onClick={() => (anchor ? close() : setAnchor(buttonRef.current?.getBoundingClientRect() ?? null))}
				className={`flex min-h-[34px] w-full items-center gap-2.5 rounded-lg border bg-elevated px-3 py-1.5 text-start text-sm outline-none transition-colors focus-visible:border-accent max-sm:min-h-[44px] ${anchor ? "border-accent" : faulty ? "border-danger/60 hover:border-danger" : "border-edge hover:border-edge-active"}`}
			>
				<span className="flex min-w-0 flex-1 flex-col gap-1">
					{browsingAll ? <span className="text-fg">{t("harness.allAccounts")}</span> : auto ? <AutoIdentity /> : current.account ? (
						<span className="min-w-0" data-testid="dev3-account-name"><HarnessAccountIdentity wrap="clipped" account={current.account} signIns={provider ? (serving ? [serving] : []) : signIns} provider={provider} ordinal={accountOrdinal(accounts, current.account, provider)} /></span>
					) : <span className="text-fg-2">{t("launch.dev3AccountChoose")}</span>}
					{!browsingAll && auto && !problem && <span className="block text-xs text-fg-3 text-pretty" data-testid="dev3-account-auto">{autoText(t, launch, preview)}</span>}
					{!browsingAll && !auto && current.account && (route || !launch.model) && <HarnessAccountLimits compact report={report} accountId={current.account.id} signIn={route ? route.signIn : serving} />}
				</span>
				<svg aria-hidden className={`size-3 shrink-0 text-fg-3 transition-transform duration-150 ${anchor ? "rotate-180" : ""}`} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
					<polyline points="2,4 6,8 10,4" />
				</svg>
			</button>
			{problem && (
				<p id={problemId} role="status" className={`mt-1 text-xs text-pretty ${faulty ? "text-danger" : problem === "checking" ? "text-fg-3" : "text-fg-2"}`} data-testid="dev3-account-problem">
					{problemText(t, problem, modelName, preview)}
					{signInFix && (
						<>
							{" "}
							<button type="button" onClick={() => onSignIn(problem === "nobody-serves" ? null : current.account)} className={`underline underline-offset-2 transition-colors ${faulty ? "hover:text-fg" : "text-accent hover:text-accent-hover"}`}>
								{problem !== "nobody-serves" && current.account ? t("launch.dev3SignIn") : t("settings.accountsAdd")}
							</button>
						</>
					)}
				</p>
			)}
			{anchor && (
				<AccountPanel
					anchor={anchor}
					triggerRef={buttonRef}
					launch={launch}
					preview={preview}
					report={report}
					forDefault={forDefault}
					onClose={close}
					// A favorite left the account open: only the ones that run its model can answer.
					asked={asking ?? (current.stored === UNPICKED_ACCOUNT_ID && entry && usableRoutes(entry).length > 0 ? rowAcrossRegions(launch.entries, entry) : null)}
					onAnswer={(picked) => {
						close();
						onAnswer(picked);
					}}
					onPick={(scope) => {
						close();
						onPick(scope);
					}}
					onAuto={() => {
						close();
						onAuto();
					}}
					onBrowseAll={() => {
						close();
						onBrowseAll();
					}}
					onSignIn={(account) => {
						close();
						onSignIn(account);
					}}
				/>
			)}
		</div>
	);
}

/** Auto stands beside the accounts, so it reads as one: what it is, and that only subscriptions pay for it. */
function AutoIdentity() {
	const t = useT();
	return <AccountIdentityLine wrap icon={<HarnessIcon name="sparkles" className="size-3.5 shrink-0 text-fg-3" />} provider={t("launch.dev3Auto")} chip={t("harness.routeSubscription")} />;
}

interface RowProps {
	checked: boolean;
	focusable: boolean;
	autoFocus?: boolean;
	onPick: () => void;
	/** Whose it is, on the line of the radio mark. */
	identity: ReactNode;
	children?: ReactNode;
	testId: string;
}

function AccountRow({ checked, focusable, autoFocus = focusable, onPick, identity, children, testId }: RowProps) {
	return (
		<button
			type="button"
			role="radio"
			aria-checked={checked}
			tabIndex={focusable ? 0 : -1}
			data-overlay-autofocus={autoFocus ? "" : undefined}
			data-testid={testId}
			onClick={onPick}
			className={`${ACCOUNT_CARD_CLASS} w-full py-1.5 text-start text-xs outline-none transition-colors hover:bg-overlay-hover focus-visible:bg-overlay-hover focus-visible:!-outline-offset-2 max-sm:min-h-[44px] ${checked ? "!border-accent/60 !bg-accent/10" : ""}`}
		>
			<span className="flex items-start gap-1.5">
				<span aria-hidden className={`mt-0.5 size-3 shrink-0 rounded-full border-2 ${checked ? "border-accent bg-accent" : "border-fg-3"}`} />
				<span className="min-w-0 flex-1">{identity}</span>
			</span>
			{children}
		</button>
	);
}

interface AccountPanelProps extends Pick<Dev3AccountFieldProps, "onPick" | "onAuto" | "onBrowseAll" | "onAnswer" | "onSignIn"> {
	anchor: DOMRect;
	triggerRef: React.RefObject<HTMLButtonElement | null>;
	launch: Dev3Launch;
	preview: HarnessAutoPreview | null;
	report: AgentRateLimitsReport | null;
	forDefault: boolean;
	asked: ModelEntry | null;
	onClose: () => void;
}

function AccountPanel({ anchor, triggerRef, launch, preview, report, forDefault, asked, onClose, onPick, onAuto, onBrowseAll, onAnswer, onSignIn }: AccountPanelProps) {
	const t = useT();
	const panelRef = useRef<HTMLDivElement>(null);
	const titleId = useId();
	const position = useDialogPanelPosition(panelRef, anchor, triggerRef);
	useOverlayLayer(panelRef, { onDismiss: onClose, triggerRef, autoFocus: true });
	useEffect(() => {
		const onDown = (e: MouseEvent) => {
			const target = e.target as Node;
			if (!panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) onClose();
		};
		document.addEventListener("mousedown", onDown);
		return () => document.removeEventListener("mousedown", onDown);
	}, [onClose, triggerRef]);

	const accounts = launch.accounts ?? [];
	const { entry, current, lists, scope } = launch;
	const auto = !asked && current.auto;
	// Auto can answer for the launch's own model, which a favorite left open; a pick under All accounts asks for an account.
	const offersAuto = asked
		? current.stored === UNPICKED_ACCOUNT_ID && asked.key === entry?.key && !!autoModel(entry)
		: auto || launch.entries.some(autoModel);
	// An account whose models are not known is named below instead; the launch's own always has its row.
	const known = (accountId: string) => accountId === scope?.accountId || lists.some((list) => list.account.id === accountId && list.status === "ready");
	const choices = asked ? [] : accountChoices(accounts).filter(({ account, scope: own }) => known(account.id) && ((account.signIns?.length ?? 0) < 2 || sameScope(own, scope) || servesModels(lists, own)));
	const routes = asked ? usableRoutes(asked).sort((a, b) => Number(b.billing === "subscription") - Number(a.billing === "subscription")) : [];
	const checkedAt = choices.findIndex((choice) => sameScope(choice.scope, scope));
	const focusAt = auto || checkedAt < 0 ? 0 : checkedAt + (offersAuto ? 1 : 0);
	return createPortal(
		<div
			ref={panelRef}
			role="dialog"
			aria-labelledby={titleId}
			data-testid="dev3-account-panel"
			className="fixed z-[10000] flex flex-col glass-float w-[27rem] max-w-[calc(100vw-1rem)] rounded-xl border border-edge-active pb-1.5 shadow-2xl shadow-black/40"
			style={position}
			onClick={(e) => e.stopPropagation()}
		>
			<div className="shrink-0 border-b border-edge px-3 pb-2 pt-2.5">
				{/* An Enter still held down from the model row must neither answer the question nor launch from the dialog behind it. */}
				<h3 id={titleId} onKeyDown={(e) => {
					if (e.key === "Enter") e.preventDefault();
				}} tabIndex={asked ? -1 : undefined} data-overlay-autofocus={asked ? "" : undefined} className="text-sm font-semibold text-fg outline-none">{asked ? t("harness.routeChoose", { model: asked.label }) : t(forDefault ? "launch.accountActiveTitle" : "launch.accountForLaunchTitle")}</h3>
				<p className="mt-0.5 text-xs leading-snug text-fg-3 text-pretty">{t(forDefault ? "launch.dev3AccountDefaultSubtitle" : "launch.dev3AccountForLaunchSubtitle")}</p>
			</div>
			<div className="min-h-0 max-h-[min(28rem,60vh)] overflow-y-auto overscroll-contain p-1.5">
				<div role="radiogroup" aria-labelledby={titleId} onKeyDownCapture={moveRadioFocus} className="space-y-1">
					{offersAuto && (
						<AccountRow testId="dev3-account-row-auto" checked={auto} focusable={!!asked || focusAt === 0} autoFocus={!asked && focusAt === 0} identity={<AutoIdentity />} onPick={onAuto}>
							{entry && autoModel(entry) && <span className="block text-fg-3 text-pretty">{autoText(t, launch, preview)}</span>}
						</AccountRow>
					)}
					{choices.map(({ account, signIn, scope: own }, index) => (
						<AccountRow
							key={`${account.id}/${signIn.provider}/${signIn.type}`}
							testId="dev3-account-row"
							checked={index === checkedAt}
							focusable={focusAt === index + (offersAuto ? 1 : 0)}
							identity={<HarnessAccountIdentity account={account} signIns={[signIn]} provider={signIn.provider} ordinal={accountOrdinal(accounts, account, signIn.provider)} />}
							onPick={() => onPick(own)}
						>
							<HarnessAccountLimits report={report} accountId={account.id} signIn={signIn} />
						</AccountRow>
					))}
					{routes.map((route, index) => {
						const { account, option } = route;
						const signIn = route.signIn ?? signInOf(account.signIns, option.provider);
						return (
							<AccountRow
								key={route.key}
								testId="dev3-account-row"
								checked={false}
								focusable={index === 0 && !offersAuto}
								autoFocus={false}
								identity={<HarnessAccountIdentity account={account} signIns={signIn ? [signIn] : []} provider={option.provider} ordinal={accountOrdinal(accounts, account, option.provider)} />}
								onPick={() => onAnswer(route)}
							>
								{(option.catalogOnly || option.unconfirmed) && <span className="block text-fg-2">{t("harness.routeCatalogOnly")}</span>}
								<HarnessAccountLimits report={report} accountId={account.id} signIn={signIn} />
							</AccountRow>
						);
					})}
					{choices.length > 1 && <AccountRow testId="dev3-account-row-all" checked={false} focusable={false} identity={<span className="font-medium text-fg-2">{t("harness.allAccounts")}</span>} onPick={onBrowseAll} />}
				</div>
				{asked && routes.length === 0 && <p className="px-1.5 py-1 text-xs text-fg-2">{t("harness.routesNone")}</p>}
				{!asked && accounts.filter((account) => !account.signedIn).map((account) => (
					<button key={account.id} type="button" onClick={() => onSignIn(account)} data-testid="dev3-account-sign-in" className={`${ACCOUNT_CARD_CLASS} mt-1 flex w-full items-center gap-2 py-1.5 text-start text-xs transition-colors hover:bg-overlay-hover focus-visible:bg-overlay-hover max-sm:min-h-[44px]`}>
						<span className="min-w-0 flex-1"><HarnessAccountIdentity account={account} signIns={[]} ordinal={accountOrdinal(accounts, account)} /></span>
						<span className="shrink-0 font-medium text-accent">{t("launch.dev3SignIn")}</span>
					</button>
				))}
				<HarnessUnroutedNotes unrouted={unroutedAccounts(lists, asked)} accounts={accounts} />
			</div>
			<div className="shrink-0 border-t border-edge px-1.5 pt-1">
				<button
					type="button"
					data-testid="dev3-account-add"
					onClick={() => onSignIn(null)}
					className="flex w-full items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-start text-xs font-medium text-accent transition-[color,background-color,transform] duration-150 ease-out hover:bg-accent/10 focus-visible:bg-accent/10 motion-safe:active:scale-[0.96] max-sm:min-h-[44px]"
				>
					<HarnessIcon name="user-plus" className="size-3.5 shrink-0" />
					<span className="truncate">{t(accounts.length > 0 ? "launch.accountAddAnother" : "settings.accountsAdd")}</span>
				</button>
			</div>
		</div>,
		document.body,
	);
}
