import { type KeyboardEvent, useCallback, useEffect, useId, useState } from "react";
import { harnessProviderName, type HarnessAccountInfo, type HarnessAccountsState, type HarnessSignIn, type HarnessSignInState } from "../../../shared/harness-accounts";
import { accountOwnName, signInFacts } from "../../../shared/harness-account-label";
import { confirm } from "../../confirm";
import { accountLabelWords, harnessAccountText, harnessSignInKindText } from "../../harness/HarnessAccountName";
import { ownChatgptSignIn } from "../../harness/BorrowedSignIn";
import { useHarnessSignIn } from "../../harness/use-harness-sign-in";
import { HarnessIcon } from "../../harness/HarnessIcon";
import type { TFunction } from "../../i18n";
import { api } from "../../rpc";
import { toast } from "../../toast";
import { HarnessAccountIdentity } from "../../harness/HarnessAccountCard";
import { accountOrdinal } from "../../harness/model-routes";
import { type ProviderOption, type ProviderSetting, providerSettings } from "../../harness/provider-settings";
import ProviderSettingNote from "../../harness/ProviderSettingNote";
import HarnessContextLimitsPanel, { hasCustomLimits } from "./HarnessContextLimitsPanel";
import HarnessSignInModal from "./HarnessSignInModal";

const PRESS = "transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";
const TEXT_BUTTON = `px-2.5 py-1 text-accent text-xs font-medium hover:bg-accent/10 rounded-lg disabled:opacity-50 ${PRESS}`;

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function SignInChip({ signIn, onSignOut, t }: { signIn: HarnessSignIn; onSignOut: () => void; t: TFunction }) {
	const name = harnessSignInKindText(t, signIn);
	const facts = signInFacts(accountLabelWords(t), signIn);
	return (
		<span className="inline-flex min-w-0 items-center gap-1 text-fg-2 text-xs pl-2 pr-0.5 py-0.5 bg-raised rounded" data-testid={`harness-sign-in-chip-${signIn.provider}`}>
			<span className="min-w-0 [overflow-wrap:anywhere]">
				{facts.map((part, index) => (
					<span key={index} className={index ? "text-fg-3" : undefined}>
						{index > 0 && " · "}
						<span className={part.private && "streamer-private"}>{part.text}</span>
					</span>
				))}
			</span>
			<button
				type="button"
				onClick={(event) => {
					event.stopPropagation();
					onSignOut();
				}}
				aria-label={t("harnessAccounts.signOutOf", { provider: name })}
				title={t("harnessAccounts.signOutOf", { provider: name })}
				className={`p-0.5 rounded text-fg-muted hover:text-danger hover:bg-danger/10 ${PRESS}`}
			>
				<HarnessIcon name="log-out" className="size-3" />
			</button>
		</span>
	);
}

const ROW = "flex flex-wrap items-center gap-2.5 px-3 py-2 bg-glass-card border rounded-lg";

/** One provider's setting for new tasks. A click or Enter picks, the arrows only move: each pick is saved at once. */
function ProviderChoices({ setting: { family, options, chosen, keysOnly }, accounts, busy, onPick, t }: { setting: ProviderSetting; accounts: readonly HarnessAccountInfo[]; busy: boolean; onPick: (option: ProviderOption) => void; t: TFunction }) {
	const id = useId();
	const stop = chosen ?? options[0];
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		event.preventDefault();
		const radios = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'));
		const index = radios.indexOf(document.activeElement as HTMLElement);
		radios[(index + (event.key === "ArrowDown" ? 1 : -1) + radios.length) % radios.length]?.focus();
	};
	return (
		<section className="space-y-1.5" data-testid={`harness-provider-${family}`}>
			<h4 id={id} className="text-fg-2 text-xs font-semibold">{harnessProviderName(family)}</h4>
			<div role="radiogroup" aria-labelledby={id} onKeyDown={onKeyDown} className="space-y-1">
				{options.map((option) => {
					const { account, signIn } = option;
					const checked = option === chosen;
					return (
						<button
							key={option.id}
							type="button"
							role="radio"
							aria-checked={checked}
							tabIndex={option === stop ? 0 : -1}
							disabled={busy}
							onClick={() => checked || onPick(option)}
							data-testid={`harness-provider-${family}-${option.id}`}
							className={`${ROW} w-full text-left transition-colors max-md:min-h-11 ${checked ? "border-accent/50" : "border-edge hover:bg-elevated-hover"}`}
						>
							<span aria-hidden className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ${checked ? "border-accent bg-accent" : "border-fg-muted/50"}`} />
							<span className="min-w-0 flex-1 text-sm">
								{account && signIn
									? <HarnessAccountIdentity account={account} signIns={[signIn]} provider={signIn.provider} ordinal={accountOrdinal(accounts, account, signIn.provider)} />
									: <span className="text-fg font-medium">{t("launch.accountAuto")}</span>}
							</span>
							{checked && <span className="text-success-strong text-xs px-1.5 py-0.5 bg-success/15 rounded">{t("harnessAccounts.default")}</span>}
						</button>
					);
				})}
			</div>
			<ProviderSettingNote chosen={chosen} keysOnly={keysOnly} />
		</section>
	);
}

function AccountRow({
	account,
	onRename,
	onAddSignIn,
	onReplaceBorrowed,
	onSignOut,
	onRemove,
	t,
}: {
	account: HarnessAccountInfo;
	onRename: (label: string) => void;
	onAddSignIn: () => void;
	/** dev3's own ChatGPT sign-in in place of the one borrowed from Codex. */
	onReplaceBorrowed: () => void;
	onSignOut: (signIn: HarnessSignIn) => void;
	onRemove: () => void;
	t: TFunction;
}) {
	const [editing, setEditing] = useState(false);
	const ownName = accountOwnName(account);
	const [draft, setDraft] = useState(ownName ?? "");
	const label = harnessAccountText(t, account);
	const [limitsOpen, setLimitsOpen] = useState(false);
	const [customLimits, setCustomLimits] = useState(false);
	const limitsId = useId();
	useEffect(() => {
		api.request.getHarnessContextLimits({ accountId: account.id }).then(
			(state) => setCustomLimits(hasCustomLimits(state.setting)),
			() => {},
		);
	}, [account.id]);
	function commit() {
		setEditing(false);
		const trimmed = draft.trim();
		if (trimmed !== (ownName ?? "")) onRename(trimmed);
	}
	const borrowEnded = !!account.borrowed && !account.borrowed.endsAt;
	const shownName = ownName ?? (account.signIns.length ? null : account.label);
	const rename = editing ? null : (
		<button
			type="button"
			onClick={(event) => {
				event.stopPropagation();
				setDraft(ownName ?? "");
				setEditing(true);
			}}
			className={`p-1 rounded text-fg-3 hover:text-fg hover:bg-elevated-hover shrink-0 ${PRESS}`}
			title={t(ownName ? "settings.accountsRename" : "harnessAccounts.nameIt")}
			aria-label={t("settings.accountsRenameFor", { label })}
		>
			<HarnessIcon name="text-cursor-input" className="size-3.5" />
		</button>
	);
	return (
		<div className="flex flex-col gap-1.5">
		<div data-testid={`harness-account-${account.id}`} className={`${ROW} border-edge`}>
			<div className="basis-40 min-w-0 flex-1 flex flex-wrap items-center gap-2">
				{editing ? (
					<input
						type="text"
						value={draft}
						autoFocus
						placeholder={t("harnessAccounts.ownNamePlaceholder")}
						aria-label={t("settings.accountsRenameFor", { label })}
						onChange={(event) => setDraft(event.target.value)}
						onClick={(event) => event.stopPropagation()}
						onBlur={commit}
						onKeyDown={(event) => {
							event.stopPropagation();
							if (event.key === "Enter") commit();
							if (event.key === "Escape") {
								setEditing(false);
							}
						}}
						className="flex-none w-48 max-w-full px-2 py-0.5 bg-base border border-edge rounded text-fg text-sm outline-none focus:border-accent/40"
					/>
				) : shownName ? (
					<span className="text-fg text-sm font-medium truncate streamer-private" data-testid="harness-account-own-name">{shownName}</span>
				) : null}
				{shownName && rename}
				{account.signIns.map((signIn) => (
					<SignInChip key={signIn.provider} signIn={signIn} onSignOut={() => onSignOut(signIn)} t={t} />
				))}
				{!shownName && rename}
				{borrowEnded ? <span className="text-warning-strong text-xs">{t("harness.borrowedEnded")}</span> : account.signIns.length === 0 ? <span className="text-fg-muted text-xs">{t("harnessAccounts.notSignedIn")}</span> : null}
			</div>
			<div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1">
				<button
					type="button"
					onClick={(event) => {
						event.stopPropagation();
						onAddSignIn();
					}}
					aria-label={t("harnessAccounts.connectProviderFor", { label })}
					className={`text-accent hover:text-accent-emphasis text-xs hover:bg-elevated-hover px-1.5 py-0.5 rounded ${PRESS}`}
				>
					{t("harnessAccounts.connectProvider")}
				</button>
				{account.borrowed && (
					<button
						type="button"
						onClick={(event) => {
							event.stopPropagation();
							onReplaceBorrowed();
						}}
						className={`text-accent hover:text-accent-emphasis text-xs hover:bg-elevated-hover px-1.5 py-0.5 rounded ${PRESS}`}
					>
						{t("harness.borrowedSignIn")}
					</button>
				)}
				<button
					type="button"
					onClick={(event) => {
						event.stopPropagation();
						setLimitsOpen((open) => !open);
					}}
					aria-expanded={limitsOpen}
					aria-controls={limitsId}
					aria-label={t("harnessAccounts.contextLimitsFor", { label })}
					data-testid={`context-limits-toggle-${account.id}`}
					className={`text-accent hover:text-accent-emphasis text-xs hover:bg-elevated-hover px-1.5 py-0.5 rounded ${PRESS}`}
				>
					{customLimits ? t("harnessAccounts.contextLimitsCustom") : t("harnessAccounts.contextLimits")}
				</button>
				<button
					type="button"
					onClick={(event) => {
						event.stopPropagation();
						onRemove();
					}}
					aria-label={t("settings.accountsRemoveFor", { label })}
					className={`text-danger text-xs hover:bg-danger/10 px-1.5 py-0.5 rounded ${PRESS}`}
				>
					{t("settings.accountsRemove")}
				</button>
			</div>
		</div>
		{limitsOpen && <HarnessContextLimitsPanel id={limitsId} accountId={account.id} signedIn={account.signIns.length > 0} onChange={setCustomLimits} t={t} />}
		</div>
	);
}

/**
 * Settings → Accounts → dev3 harness: the own harness's accounts, apart from every terminal agent's.
 * Rendered only while Settings → Advanced Experience → Own harness is on.
 */
export default function HarnessAccountsBlock({ t }: { t: TFunction }) {
	const [state, setState] = useState<HarnessAccountsState | null>(null);
	const [busy, setBusy] = useState(false);
	const own = useHarnessSignIn();
	const [session, setSession] = useState<{ state: HarnessSignInState; account: HarnessAccountInfo | null } | null>(null);

	const load = useCallback(() => {
		api.request.listHarnessAccounts({}).then(setState, (err) => toast.error(t("harnessAccounts.loadFailed", { error: errorText(err) }), { source: "settings" }));
	}, [t]);

	useEffect(() => {
		load();
		window.addEventListener("rpc:harnessAccountsChanged", load);
		return () => window.removeEventListener("rpc:harnessAccountsChanged", load);
	}, [load]);

	async function run(action: () => Promise<HarnessAccountsState | void>) {
		setBusy(true);
		try {
			const next = await action();
			if (next) setState(next);
		} catch (err) {
			toast.error(errorText(err), { source: "settings" });
		} finally {
			setBusy(false);
		}
	}

	function openSignIn(account: HarnessAccountInfo | null) {
		void run(async () => {
			const opened = await api.request.openHarnessSignIn({ accountId: account?.id ?? null });
			setSession({ state: opened, account });
		});
	}

	async function remove(account: HarnessAccountInfo) {
		const ok = await confirm({
			title: t("harnessAccounts.removeTitle", { label: harnessAccountText(t, account) }),
			personal: true,
			message: t(account.borrowed ? "harnessAccounts.removeBorrowedBody" : "harnessAccounts.removeBody"),
			confirmLabel: t("settings.accountsRemoveConfirmLabel"),
			danger: true,
		});
		if (ok) void run(() => api.request.removeHarnessAccount({ accountId: account.id }));
	}

	async function signOut(account: HarnessAccountInfo, signIn: HarnessSignIn) {
		const provider = harnessSignInKindText(t, signIn);
		const ok = await confirm({
			title: t("harnessAccounts.signOutTitle", { provider }),
			message: t(signIn.borrowed ? "harnessAccounts.signOutBorrowedBody" : "harnessAccounts.signOutBody", { label: harnessAccountText(t, account) }),
			personal: true,
			confirmLabel: t("harnessAccounts.signOut"),
			danger: true,
		});
		if (ok) void run(() => api.request.signOutHarnessProvider({ accountId: account.id, providerId: signIn.provider }));
	}

	const title = t("harnessAccounts.title");
	const settings = providerSettings(state);
	return (
		<div className="bg-glass-card border border-edge rounded-xl p-4 space-y-2.5" data-testid="harness-accounts-block">
			<div className="flex items-center gap-2">
				<span className="text-fg text-sm font-semibold flex-1">{title}</span>
				<button type="button" onClick={() => openSignIn(null)} disabled={busy || session !== null} className={TEXT_BUTTON} data-testid="harness-accounts-add">
					{t("harnessAccounts.add")}
				</button>
			</div>
			<p className="text-fg-3 text-xs text-pretty">{t("harnessAccounts.desc")}</p>
			{state && state.accounts.length > 0 ? (
				<>
				{settings.length > 0 && (
					<section className="space-y-3 pb-2" data-testid="harness-provider-settings">
						<div>
							<h3 className="text-fg text-sm font-medium">{t("harnessAccounts.newTasks")}</h3>
							<p className="text-fg-3 text-xs text-pretty">{t("harnessAccounts.newTasksHint")} {t("harnessAccounts.autoHint")}</p>
						</div>
						{settings.map((setting) => (
							<ProviderChoices key={setting.family} setting={setting} accounts={state.accounts} busy={busy} onPick={({ choice }) => void run(() => api.request.setHarnessProviderAccount({ provider: setting.family, ...choice }))} t={t} />
						))}
					</section>
				)}
				<div role="group" aria-label={t("harnessAccounts.signedIn")} className="space-y-1.5">
					<h3 className="text-fg text-sm font-medium">{t("harnessAccounts.signedIn")}</h3>
					{state.accounts.map((account) => (
						<AccountRow
							key={account.id}
							account={account}
							onRename={(label) => void run(() => api.request.renameHarnessAccount({ accountId: account.id, label }))}
							onAddSignIn={() => openSignIn(account)}
							onReplaceBorrowed={() => own.open(account, ownChatgptSignIn())}
							onSignOut={(signIn) => void signOut(account, signIn)}
							onRemove={() => void remove(account)}
							t={t}
						/>
					))}
				</div>
				</>
			) : state ? (
				<p className="text-fg-muted text-xs">{t("harnessAccounts.none")}</p>
			) : (
				<p className="text-fg-muted text-xs">…</p>
			)}
			{own.modal}
			{session ? (
				<HarnessSignInModal
					key={session.state.sessionId}
					initial={session.state}
					account={session.account}
					onClosed={() => {
						setSession(null);
						load();
					}}
					t={t}
				/>
			) : null}
		</div>
	);
}
