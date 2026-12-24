import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AUTO_ACCOUNT_ID, isAutoAccountId } from "../../shared/agent-accounts";
import { isSubscriptionSignIn } from "../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelRef } from "../../shared/harness-conversation";
import type { HarnessAutoAccount, HarnessAutoPreview } from "../../shared/harness-usage";
import { formatResetDelta } from "../../shared/rate-limits";
import { useT } from "../i18n";
import { harnessAccountNaming } from "../harness/HarnessAccountName";
import { HarnessIcon } from "../harness/HarnessIcon";
import { ACCOUNT_SLOT, HarnessUnroutedNotes, moveRadioFocus, withPrivateAccount } from "../harness/HarnessRoutes";
import { autoModel, autoOffered, type LaunchProblem } from "../harness/launch-routes";
import { accountOrdinal, type ModelRoute, unroutedAccounts } from "../harness/model-routes";
import { type Dev3Launch, dev3LaunchProblem } from "../harness/use-dev3-launch";
import { useDialogPanelPosition } from "../utils/useDialogPanelPosition";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { autoReasonText } from "./auto-account-ui";
import { CapturedAgeSuffix, severityText, useWindowLabel } from "./rate-limit-ui";

type T = ReturnType<typeof useT>;

interface Named {
	name: string;
	ordinal: number | null;
	/** What the sign-in is, then whose: only the second is private. */
	kind: string | null;
	email: string | null;
	payment: string | null;
}

/** An account as this launch uses it: the sign-in that pays and that sign-in's own email, never another one's. */
function namedAccount(t: T, account: HarnessComposerAccount, route: ModelRoute | null, accounts: readonly HarnessComposerAccount[]): Named {
	const { signIn } = route ?? {};
	const { name, kind } = harnessAccountNaming(t, account.label, signIn ? [signIn] : account.signIns);
	const email = signIn && (account.signIns?.length ?? 0) > 1 ? signIn.email : account.email;
	return {
		name,
		ordinal: accountOrdinal(accounts, account),
		kind,
		email: email && email !== account.label && email !== name ? email : null,
		payment: signIn ? t(isSubscriptionSignIn(signIn.provider, signIn.type) ? "harness.routeSubscription" : "harness.routeApiKey") : null,
	};
}

function SignInText({ kind, email }: Pick<Named, "kind" | "email">) {
	return <>{kind}{kind && email && " · "}{email && <span className="streamer-private">{email}</span>}</>;
}

/** What was measured on a subscription, or that nothing recent was. */
function UsageLine({ usage }: { usage: HarnessAutoAccount }) {
	const t = useT();
	const labelOf = useWindowLabel();
	const now = Date.now();
	if (!usage.windows.length || usage.capturedAt === null) return <span className="block text-xs text-fg-3">{t("launch.dev3UsageUnread")}</span>;
	const reset = usage.state === "full" ? formatResetDelta(usage.resetsAt, now) : "";
	return (
		<span className="block text-xs text-fg-3 tabular-nums" data-testid="dev3-account-usage">
			{usage.windows.map((window, index) => (
				<span key={window.id}>
					{index > 0 && " · "}
					{labelOf(window)} <span className={severityText(Math.round(window.usedPercent))}>{t("rateLimits.percentUsed", { percent: String(Math.round(window.usedPercent)) })}</span>
				</span>
			))}
			{reset && ` · ${t("rateLimits.resetsIn", { time: reset })}`}
			<CapturedAgeSuffix capturedAt={usage.capturedAt} now={now} />
		</span>
	);
}

/** Who Auto would take and why, in measured figures only; or why it takes nobody. */
function autoText(t: T, launch: Dev3Launch, preview: HarnessAutoPreview | null): ReactNode {
	if (!preview) return t("launch.dev3Checking");
	if (!preview.ok) return autoRefusalText(t, preview);
	const account = launch.accounts?.find((candidate) => candidate.id === preview.accountId);
	const reason = preview.basis === "only" ? t("launch.dev3AutoOnly") : autoReasonText(t, preview.reason);
	if (!account) return reason;
	const { name, ordinal } = namedAccount(t, account, launch.entry?.routes.find((route) => route.account.id === account.id && route.option.provider === launch.model?.provider) ?? null, launch.accounts ?? []);
	return <>{withPrivateAccount(t("launch.dev3AutoWouldRun", { account: ACCOUNT_SLOT }), name, ordinal)} · {reason}</>;
}

function autoRefusalText(t: T, preview: Extract<HarnessAutoPreview, { ok: false }>): string {
	const time = formatResetDelta(preview.earliestResetAt, Date.now());
	switch (preview.why) {
		case "no-account": return t("launch.dev3AutoNoAccount");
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
}

/** The account a dev3 launch runs on, scoped to its model: which sign-in pays, how, and what is left on it. */
export default function Dev3AccountField({ id, launch, preview, labelClass, className = "col-span-full min-w-0", onPick, onSignIn }: Dev3AccountFieldProps) {
	const t = useT();
	const [anchor, setAnchor] = useState<DOMRect | null>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const problemId = useId();
	const close = useCallback(() => {
		setAnchor(null);
		buttonRef.current?.focus();
	}, []);
	const { accounts, current, entry, route } = launch;
	if (!accounts) return null;
	const auto = isAutoAccountId(current.stored);
	const problem = dev3LaunchProblem(launch, preview);
	const modelName = entry?.label ?? launch.model?.id ?? "";
	const named = current.account ? namedAccount(t, current.account, route, accounts) : null;
	const usage = !auto && route?.billing === "subscription" ? preview?.accounts.find((item) => item.accountId === route.account.id) : undefined;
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
				className={`flex min-h-[34px] w-full items-center gap-2.5 rounded-lg border bg-elevated px-3 py-1.5 text-start text-sm outline-none transition-colors focus-visible:border-accent max-sm:min-h-[44px] ${anchor ? "border-accent" : problem && problem !== "checking" ? "border-danger/60 hover:border-danger" : "border-edge hover:border-edge-active"}`}
			>
				<HarnessIcon name="circle-user-round" className="size-4 shrink-0 text-fg-3" />
				<span className="min-w-0 flex-1">
					<span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
						{auto ? <span className="font-medium text-fg">{t("launch.dev3Auto")}</span> : named ? (
							<>
								<span className="flex min-w-0 max-w-full gap-1 font-medium text-fg" data-testid="dev3-account-name">
									<span className="streamer-private truncate">{named.name}</span>
									{named.ordinal !== null && <span className="shrink-0">({named.ordinal})</span>}
								</span>
								{(named.kind || named.email) && <span className="min-w-0 truncate text-xs text-fg-3" data-testid="dev3-account-details"><SignInText {...named} /></span>}
							</>
						) : <span className="text-fg-2">{t("launch.dev3AccountChoose")}</span>}
					</span>
					{auto && !problem && <span className="block text-xs text-fg-3 text-pretty" data-testid="dev3-account-auto">{autoText(t, launch, preview)}</span>}
					{usage && <UsageLine usage={usage} />}
				</span>
				{(auto || named?.payment) && <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-xs text-fg-2" data-testid="dev3-account-payment">{auto ? t("harness.routeSubscription") : named?.payment}</span>}
				<svg aria-hidden className={`size-3 shrink-0 text-fg-3 transition-transform duration-150 ${anchor ? "rotate-180" : ""}`} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
					<polyline points="2,4 6,8 10,4" />
				</svg>
			</button>
			{problem && (
				<p id={problemId} role="status" className={`mt-1 text-xs text-pretty ${problem === "checking" ? "text-fg-3" : "text-danger"}`} data-testid="dev3-account-problem">
					{problemText(t, problem, modelName, preview)}
					{signInFix && (
						<>
							{" "}
							<button type="button" onClick={() => onSignIn(problem === "nobody-serves" ? null : current.account)} className="underline underline-offset-2 hover:text-fg transition-colors">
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
					onClose={close}
					onPick={(accountId, model) => {
						close();
						onPick(accountId, model);
					}}
					onSignIn={() => {
						close();
						onSignIn(null);
					}}
				/>
			)}
		</div>
	);
}

interface RowProps {
	checked: boolean;
	focusable: boolean;
	onPick: () => void;
	title: ReactNode;
	details?: ReactNode;
	badge: string | null;
	children?: ReactNode;
	testId: string;
}

function AccountRow({ checked, focusable, onPick, title, details, badge, children, testId }: RowProps) {
	return (
		<button
			type="button"
			role="radio"
			aria-checked={checked}
			tabIndex={focusable ? 0 : -1}
			data-overlay-autofocus={focusable ? "" : undefined}
			data-testid={testId}
			onClick={onPick}
			className="flex w-full items-start gap-2.5 px-3 py-2 text-start outline-none transition-colors hover:bg-overlay-hover focus-visible:bg-overlay-hover focus-visible:!-outline-offset-2 max-sm:min-h-[44px]"
		>
			<span aria-hidden className={`mt-1 size-3 shrink-0 rounded-full border-2 ${checked ? "border-accent bg-accent" : "border-fg-3"}`} />
			<span className="min-w-0 flex-1">
				<span className="flex min-w-0 gap-1 text-sm text-fg">{title}</span>
				{details && <span className="block truncate text-xs text-fg-3">{details}</span>}
				{children}
			</span>
			{badge && <span className="mt-0.5 shrink-0 rounded bg-raised px-1.5 py-0.5 text-xs text-fg-2">{badge}</span>}
		</button>
	);
}

interface AccountPanelProps {
	anchor: DOMRect;
	triggerRef: React.RefObject<HTMLButtonElement | null>;
	launch: Dev3Launch;
	preview: HarnessAutoPreview | null;
	onClose: () => void;
	onPick: Dev3AccountFieldProps["onPick"];
	onSignIn: () => void;
}

function AccountPanel({ anchor, triggerRef, launch, preview, onClose, onPick, onSignIn }: AccountPanelProps) {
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
	const checkedKey = auto ? AUTO_ACCOUNT_ID : (launch.route?.key ?? (model ? null : (current.account?.id ?? null)));
	const keys = [...(offersAuto ? [AUTO_ACCOUNT_ID] : []), ...routes.map((route) => route.key), ...plain.map((account) => account.id)];
	const focusKey = checkedKey && keys.includes(checkedKey) ? checkedKey : keys[0];
	return createPortal(
		<div
			ref={panelRef}
			role="dialog"
			aria-labelledby={titleId}
			data-testid="dev3-account-panel"
			className="fixed z-[10000] glass-float w-[27rem] max-w-[calc(100vw-1rem)] rounded-xl border border-edge-active pb-1.5 shadow-2xl shadow-black/40"
			style={position}
			onClick={(e) => e.stopPropagation()}
		>
			<div className="border-b border-edge px-3 pb-2 pt-2.5">
				<h3 id={titleId} className="text-sm font-semibold text-fg">{entry ? t("harness.routeChoose", { model: entry.label }) : t("launch.accountForLaunchTitle")}</h3>
				<p className="mt-0.5 text-xs leading-snug text-fg-3 text-pretty">{t("launch.dev3AccountForLaunchSubtitle")}</p>
			</div>
			<div className="max-h-[min(24rem,50vh)] overflow-y-auto overscroll-contain py-1">
				<div role="radiogroup" aria-labelledby={titleId} onKeyDownCapture={moveRadioFocus}>
					{offersAuto && (
						<AccountRow testId="dev3-account-row-auto" checked={auto} focusable={focusKey === AUTO_ACCOUNT_ID} badge={t("harness.routeSubscription")} title={t("launch.dev3Auto")} onPick={() => onPick(AUTO_ACCOUNT_ID, autoModel(entry) ?? model)}>
							<span className="block text-xs text-fg-3 text-pretty">{autoText(t, launch, preview)}</span>
						</AccountRow>
					)}
					{routes.map((route) => {
						const { name, ordinal, kind, email, payment } = namedAccount(t, route.account, route, accounts);
						const usage = route.billing === "subscription" && route.option.provider === model?.provider ? preview?.accounts.find((item) => item.accountId === route.account.id) : undefined;
						return (
							<AccountRow
								key={route.key}
								testId="dev3-account-row"
								checked={route.key === checkedKey}
								focusable={route.key === focusKey}
								badge={payment}
								title={<><span className="streamer-private truncate">{name}</span>{ordinal !== null && <span className="shrink-0">({ordinal})</span>}</>}
								details={(kind || email) && <SignInText kind={kind} email={email} />}
								onPick={() => onPick(route.account.id, { provider: route.option.provider, id: route.option.id })}
							>
								{(route.option.catalogOnly || route.option.unconfirmed) && <span className="block text-xs text-fg-2">{t("harness.routeCatalogOnly")}</span>}
								{usage && <UsageLine usage={usage} />}
							</AccountRow>
						);
					})}
					{plain.map((account) => {
						const { name, ordinal, kind, email } = namedAccount(t, account, null, accounts);
						return <AccountRow key={account.id} testId="dev3-account-row" checked={account.id === checkedKey} focusable={account.id === focusKey} badge={null} title={<><span className="streamer-private truncate">{name}</span>{ordinal !== null && <span className="shrink-0">({ordinal})</span>}</>} details={(kind || email) && <SignInText kind={kind} email={email} />} onPick={() => onPick(account.id, null)} />;
					})}
				</div>
				{keys.length === 0 && launch.settled && <p className="px-3 py-1.5 text-xs text-fg-2">{t("harness.routesNone")}</p>}
				<HarnessUnroutedNotes unrouted={unroutedAccounts(launch.lists, entry, null)} accounts={accounts} />
			</div>
			<div className="border-t border-edge px-1.5 pt-1">
				<button
					type="button"
					data-testid="dev3-account-add"
					onClick={onSignIn}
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
