import type { KeyboardEvent, ReactNode } from "react";
import type { HarnessComposerAccount } from "../../shared/harness-conversation";
import { isSubscriptionSignIn } from "../../shared/harness-accounts";
import { useT } from "../i18n";
import { harnessAccountNaming } from "./HarnessAccountName";
import { HarnessIcon } from "./HarnessIcon";
import { accountOrdinal, type ModelRoute, type UnroutedAccounts } from "./model-routes";
import { retryHarnessModels } from "./model-lists";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

/** Stands in for an account label inside a translated sentence, so the label can be wrapped for streamer mode. */
export const ACCOUNT_SLOT = "\u2060account\u2060";
export function withPrivateAccount(text: string, label: string, ordinal: number | null): ReactNode {
	const at = text.indexOf(ACCOUNT_SLOT);
	if (at < 0) return text;
	return (
		<>
			{text.slice(0, at)}
			<span className="streamer-private">{label}</span>
			{ordinal !== null && ` (${ordinal})`}
			{text.slice(at + ACCOUNT_SLOT.length)}
		</>
	);
}

/** Arrows only move between radios: a pick may change who pays, so it waits for Space or Enter. */
export function moveRadioFocus(e: KeyboardEvent<HTMLDivElement>): void {
	const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
	if (!step) return;
	// The kit's panel steps focus on Up/Down too: run first (capture) and keep the key from it (review 2678 S1).
	e.preventDefault();
	e.stopPropagation();
	const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')];
	radios[(radios.indexOf(document.activeElement as HTMLButtonElement) + step + radios.length) % radios.length]?.focus();
}

interface AccountRowProps {
	account: HarnessComposerAccount;
	/** The sign-in this row runs on; without a route, everything the account is signed in with. */
	route: ModelRoute | null;
	ordinal: number | null;
	checked: boolean;
	focusable: boolean;
	busy: boolean;
	/** Why it cannot run, for the chat's own account. */
	problem?: string | null;
	onPick?: () => void;
}

/** One account as a way to run the model: its label, the sign-in used there, and who pays. */
export function HarnessAccountRow({ account, route, ordinal, checked, focusable, busy, problem, onPick }: AccountRowProps) {
	const t = useT();
	const signIns = route?.signIn ? [route.signIn] : account.signIns;
	const { name, kind } = harnessAccountNaming(t, account.label, signIns);
	// Another sign-in's email would name the wrong person.
	const email = route?.signIn && (account.signIns?.length ?? 0) > 1 ? (route.signIn.email ?? null) : account.email;
	const details = [kind, email && email !== account.label && email !== name ? email : null].filter(Boolean).join(" · ");
	const payment = route?.signIn ? t(isSubscriptionSignIn(route.signIn.provider, route.signIn.type) ? "harness.routeSubscription" : "harness.routeApiKey") : null;
	return (
		<button
			type="button"
			role="radio"
			aria-checked={checked}
			tabIndex={focusable ? 0 : -1}
			aria-disabled={busy || !!problem || undefined}
			data-popover-keep-open
			onClick={() => !checked && !busy && onPick?.()}
			className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`}
			data-testid="harness-account-row"
		>
			<span className="flex min-w-0 flex-col text-start">
				<span className={`flex min-w-0 gap-1 ${checked ? "font-medium text-fg" : "text-fg-2"}`}>
					<span className="streamer-private truncate">{name}</span>
					{ordinal !== null && <span className="shrink-0">{`(${ordinal})`}</span>}
				</span>
				{details && <span className="streamer-private truncate text-xs text-fg-muted" data-testid="harness-account-kind">{details}</span>}
				{(route?.option.catalogOnly || route?.option.unconfirmed) && <span className="text-xs text-fg-2 text-pretty">{t("harness.routeCatalogOnly")}</span>}
			</span>
			<span className="ms-auto flex shrink-0 items-center gap-2 text-xs text-fg-2">
				{problem ?? payment}
				<HarnessIcon name="check-check" className={`size-3 shrink-0 text-accent ${checked ? "" : "invisible"}`} />
			</span>
		</button>
	);
}

interface HarnessRouteListProps {
	routes: readonly ModelRoute[];
	/** Every account, to number the ones that read the same. */
	accounts: readonly HarnessComposerAccount[];
	checkedKey: string | null;
	busy: boolean;
	labelledBy: string;
	onPick: (route: ModelRoute) => void;
}

/** The accounts that serve one model. */
export function HarnessRouteList({ routes, accounts, checkedKey, busy, labelledBy, onPick }: HarnessRouteListProps) {
	const anyChecked = routes.some((route) => route.key === checkedKey);
	return (
		<div role="radiogroup" aria-labelledby={labelledBy} aria-busy={busy} onKeyDownCapture={moveRadioFocus} data-testid="harness-account-list">
			{routes.map((route, index) => (
				<HarnessAccountRow
					key={route.key}
					account={route.account}
					route={route}
					ordinal={accountOrdinal(accounts, route.account)}
					checked={route.key === checkedKey}
					focusable={anyChecked ? route.key === checkedKey : index === 0}
					busy={busy}
					onPick={() => onPick(route)}
				/>
			))}
		</div>
	);
}

/** Accounts that are not offered, and why: still read, could not be read, or known not to serve the model. */
export function HarnessUnroutedNotes({ unrouted, accounts }: { unrouted: UnroutedAccounts; accounts: readonly HarnessComposerAccount[] }) {
	const t = useT();
	const { loading, unknown, without } = unrouted;
	return (
		<div className="flex flex-col gap-0.5 px-2.5 text-xs text-fg-2 empty:hidden" data-testid="harness-unrouted">
			{loading.length > 0 && <p role="status" className="py-0.5">{t.plural("harness.routesChecking", loading.length)}</p>}
			{unknown.map((account) => (
				<div key={account.id} className="flex items-center gap-2">
					<span className="min-w-0 truncate">{withPrivateAccount(t("harness.routeUnchecked", { account: ACCOUNT_SLOT }), account.label, accountOrdinal(accounts, account))}</span>
					<button type="button" data-popover-keep-open onClick={() => retryHarnessModels(account.id)} className={`!ms-auto !w-auto shrink-0 !px-2 !py-1 text-xs ${POPOVER_TOUCH_TARGET}`} data-testid="harness-route-retry">
						{t("harness.routeRetry")}
					</button>
				</div>
			))}
			{without > 0 && <p className="py-0.5 text-pretty">{t.plural("harness.routesWithout", without)}</p>}
		</div>
	);
}
