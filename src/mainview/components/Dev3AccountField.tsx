import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AUTO_ACCOUNT_ID, isAutoAccountId } from "../../shared/agent-accounts";
import { signInOf } from "../../shared/harness-account-label";
import type { HarnessSignIn } from "../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelRef } from "../../shared/harness-conversation";
import type { HarnessAutoPreview } from "../../shared/harness-usage";
import { type AgentRateLimitsReport, formatResetDelta } from "../../shared/rate-limits";
import { useT } from "../i18n";
import { HarnessAccountIdentity, HarnessAccountLimits } from "../harness/HarnessAccountCard";
import HarnessAccountName from "../harness/HarnessAccountName";
import { HarnessIcon } from "../harness/HarnessIcon";
import { ACCOUNT_SLOT, HarnessUnroutedNotes, moveRadioFocus, withAccount } from "../harness/HarnessRoutes";
import { autoModel, autoOffered, type LaunchProblem } from "../harness/launch-routes";
import { accountOrdinal, unroutedAccounts } from "../harness/model-routes";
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
	/** `model` is how the picked account keys the model; absent while none is picked. */
	onPick: (accountId: string, model: HarnessModelRef | null) => void;
	onSignIn: (account: HarnessComposerAccount | null) => void;
	/** A default saved for new launches, not one launch's own account. */
	forDefault?: boolean;
}

/** The account a dev3 launch runs on, scoped to its model: which sign-in pays, how, and what is left on it. */
export default function Dev3AccountField({ id, launch, preview, labelClass, className = "col-span-full min-w-0", onPick, onSignIn, forDefault = false }: Dev3AccountFieldProps) {
	const t = useT();
	const [anchor, setAnchor] = useState<DOMRect | null>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const problemId = useId();
	const report = useAgentRateLimitsReport();
	const close = useCallback(() => {
		setAnchor(null);
		buttonRef.current?.focus();
	}, []);
	const { accounts, current, entry, route } = launch;
	if (!accounts) return null;
	const auto = isAutoAccountId(current.stored);
	const found = dev3LaunchProblem(launch, preview);
	// What Auto cannot tell right now is no fault of a saved default: every launch asks again.
	const passing = forDefault && found === "auto" && !!preview && !preview.ok && preview.why !== "no-account";
	const problem = passing ? null : found;
	// Nobody signed in yet is the first step, not a fault.
	const faulty = !!problem && problem !== "checking" && problem !== "no-account";
	const modelName = entry?.label ?? launch.model?.id ?? "";
	const signIns = current.account?.signIns ?? [];
	const wanted = route?.option.provider ?? launch.model?.provider;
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
				onClick={() => setAnchor(anchor ? null : (buttonRef.current?.getBoundingClientRect() ?? null))}
				className={`flex min-h-[34px] w-full items-center gap-2.5 rounded-lg border bg-elevated px-3 py-1.5 text-start text-sm outline-none transition-colors focus-visible:border-accent max-sm:min-h-[44px] ${anchor ? "border-accent" : faulty ? "border-danger/60 hover:border-danger" : "border-edge hover:border-edge-active"}`}
			>
				<span className="flex min-w-0 flex-1 flex-col gap-1">
					{auto ? <AutoIdentity /> : current.account ? (
						<span className="min-w-0" data-testid="dev3-account-name"><HarnessAccountIdentity wrap="clipped" account={current.account} signIns={provider ? (serving ? [serving] : []) : signIns} provider={provider} ordinal={accountOrdinal(accounts, current.account, provider)} /></span>
					) : <span className="text-fg-2">{t("launch.dev3AccountChoose")}</span>}
					{auto && !problem && <span className="block text-xs text-fg-3 text-pretty" data-testid="dev3-account-auto">{autoText(t, launch, preview)}</span>}
					{!auto && route && <HarnessAccountLimits compact report={report} accountId={route.account.id} signIn={route.signIn} />}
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
					onPick={(accountId, model) => {
						close();
						onPick(accountId, model);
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
	onPick: () => void;
	/** Whose it is, on the line of the radio mark. */
	identity: ReactNode;
	children?: ReactNode;
	testId: string;
}

function AccountRow({ checked, focusable, onPick, identity, children, testId }: RowProps) {
	return (
		<button
			type="button"
			role="radio"
			aria-checked={checked}
			tabIndex={focusable ? 0 : -1}
			data-overlay-autofocus={focusable ? "" : undefined}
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

interface AccountPanelProps {
	anchor: DOMRect;
	triggerRef: React.RefObject<HTMLButtonElement | null>;
	launch: Dev3Launch;
	preview: HarnessAutoPreview | null;
	report: AgentRateLimitsReport | null;
	forDefault: boolean;
	onClose: () => void;
	onPick: Dev3AccountFieldProps["onPick"];
	onSignIn: Dev3AccountFieldProps["onSignIn"];
}

function AccountPanel({ anchor, triggerRef, launch, preview, report, forDefault, onClose, onPick, onSignIn }: AccountPanelProps) {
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
	const { entry, current, model } = launch;
	const auto = isAutoAccountId(current.stored);
	const routes = (entry?.routes.filter((route) => !route.option.unlisted) ?? []).sort((a, b) => Number(b.billing === "subscription") - Number(a.billing === "subscription"));
	const offersAuto = !!entry && (auto || autoOffered(entry));
	// No model picked yet: any signed-in account can still take the launch, on its own default.
	const plain = model ? [] : accounts.filter((account) => account.signedIn);
	const unrouted = unroutedAccounts(launch.lists, entry, null);
	const twins = unrouted.without.flatMap(({ account, twin }) => (twin ? [{ account, twin }] : []));
	const checkedKey = auto ? AUTO_ACCOUNT_ID : (launch.route?.key ?? (model ? null : (current.account?.id ?? null)));
	const keys = [...(offersAuto ? [AUTO_ACCOUNT_ID] : []), ...routes.map((route) => route.key), ...twins.map(({ account }) => account.id), ...plain.map((account) => account.id)];
	const focusKey = checkedKey && keys.includes(checkedKey) ? checkedKey : keys[0];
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
				<h3 id={titleId} className="text-sm font-semibold text-fg">{entry ? t("harness.routeChoose", { model: entry.label }) : t(forDefault ? "launch.accountActiveTitle" : "launch.accountForLaunchTitle")}</h3>
				<p className="mt-0.5 text-xs leading-snug text-fg-3 text-pretty">{t(forDefault ? "launch.dev3AccountDefaultSubtitle" : "launch.dev3AccountForLaunchSubtitle")}</p>
			</div>
			<div className="min-h-0 max-h-[min(28rem,60vh)] overflow-y-auto overscroll-contain p-1.5">
				<div role="radiogroup" aria-labelledby={titleId} onKeyDownCapture={moveRadioFocus} className="space-y-1">
					{offersAuto && (
						<AccountRow testId="dev3-account-row-auto" checked={auto} focusable={focusKey === AUTO_ACCOUNT_ID} identity={<AutoIdentity />} onPick={() => onPick(AUTO_ACCOUNT_ID, autoModel(entry) ?? model)}>
							<span className="block text-fg-3 text-pretty">{autoText(t, launch, preview)}</span>
						</AccountRow>
					)}
					{routes.map((route) => {
						const { account, signIn, option } = route;
						const shown: HarnessSignIn | null = signIn ?? signInOf(account.signIns, option.provider);
						return (
							<AccountRow
								key={route.key}
								testId="dev3-account-row"
								checked={route.key === checkedKey}
								focusable={route.key === focusKey}
								identity={<HarnessAccountIdentity account={account} signIns={shown ? [shown] : []} provider={option.provider} ordinal={accountOrdinal(accounts, account, option.provider)} />}
								onPick={() => onPick(account.id, { provider: option.provider, id: option.id })}
							>
								{(option.catalogOnly || option.unconfirmed) && <span className="block text-fg-2">{t("harness.routeCatalogOnly")}</span>}
								<HarnessAccountLimits report={report} accountId={account.id} signIn={signIn} />
							</AccountRow>
						);
					})}
					{twins.map(({ account, twin }) => (
						<AccountRow key={account.id} testId="dev3-account-row-bedrock" checked={false} focusable={account.id === focusKey} identity={<HarnessAccountIdentity account={account} signIns={account.signIns ?? []} ordinal={accountOrdinal(accounts, account)} />} onPick={() => onPick(account.id, { provider: twin.provider, id: twin.id })}>
							<span className="block text-fg-2 text-pretty">{t("harness.accountOffersOnBedrock", { model: twin.name })}</span>
						</AccountRow>
					))}
					{plain.map((account) => (
						<AccountRow key={account.id} testId="dev3-account-row" checked={account.id === checkedKey} focusable={account.id === focusKey} identity={<HarnessAccountIdentity account={account} signIns={account.signIns ?? []} ordinal={accountOrdinal(accounts, account)} />} onPick={() => onPick(account.id, null)} />
					))}
				</div>
				{keys.length === 0 && launch.settled && <p className="px-3 py-1.5 text-xs text-fg-2">{t("harness.routesNone")}</p>}
				<HarnessUnroutedNotes unrouted={{ ...unrouted, without: unrouted.without.filter(({ twin }) => !twin) }} accounts={accounts} model={entry && { label: entry.label, provider: entry.option.provider }} onSignIn={onSignIn} />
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
