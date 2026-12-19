import { useCallback, useEffect, useId, useState } from "react";
import { type HarnessAccountInfo, type HarnessAccountsState, type HarnessSignIn, type HarnessSignInState, harnessProviderName } from "../../../shared/harness-accounts";
import { confirm } from "../../confirm";
import type { TFunction } from "../../i18n";
import { api } from "../../rpc";
import { toast } from "../../toast";
import HarnessContextLimitsPanel, { hasCustomLimits } from "./HarnessContextLimitsPanel";
import HarnessSignInModal from "./HarnessSignInModal";

const PRESS = "transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";
const TEXT_BUTTON = `px-2.5 py-1 text-accent text-xs font-medium hover:bg-accent/10 rounded-lg disabled:opacity-50 ${PRESS}`;

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function SignInChip({ signIn, onSignOut, t }: { signIn: HarnessSignIn; onSignOut: () => void; t: TFunction }) {
	const name = harnessProviderName(signIn.provider);
	return (
		<span className="inline-flex items-center gap-1 text-fg-2 text-xs pl-2 pr-0.5 py-0.5 bg-raised rounded" data-testid={`harness-sign-in-chip-${signIn.provider}`}>
			<span>{name}</span>
			{signIn.type === "api_key" ? <span className="text-fg-muted">· {t("harnessAccounts.apiKey")}</span> : null}
			{signIn.email ? <span className="streamer-private text-fg-muted">· {signIn.email}</span> : null}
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
				<svg aria-hidden className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round">
					<path d="M6 18 18 6M6 6l12 12" />
				</svg>
			</button>
		</span>
	);
}

function AccountRow({
	account,
	isDefault,
	onDefault,
	onRename,
	onAddSignIn,
	onSignOut,
	onRemove,
	t,
}: {
	account: HarnessAccountInfo;
	isDefault: boolean;
	onDefault: () => void;
	onRename: (label: string) => void;
	onAddSignIn: () => void;
	onSignOut: (signIn: HarnessSignIn) => void;
	onRemove: () => void;
	t: TFunction;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(account.label);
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
		if (trimmed && trimmed !== account.label) onRename(trimmed);
		else setDraft(account.label);
	}
	return (
		<div className="flex flex-col gap-1.5">
		<div
			role="radio"
			aria-checked={isDefault}
			tabIndex={isDefault ? 0 : -1}
			onClick={isDefault ? undefined : onDefault}
			onKeyDown={(event) => {
				if (event.target !== event.currentTarget) return;
				if ((event.key === "Enter" || event.key === " ") && !isDefault) {
					event.preventDefault();
					onDefault();
				}
				if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
				event.preventDefault();
				const radios = Array.from(event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []);
				const idx = radios.indexOf(event.currentTarget);
				radios[(idx + (event.key === "ArrowDown" ? 1 : -1) + radios.length) % radios.length]?.focus();
			}}
			data-testid={`harness-account-${account.id}`}
			className={`flex flex-wrap items-center gap-2.5 px-3 py-2 bg-elevated border rounded-lg transition-colors ${isDefault ? "border-accent/50" : "border-edge cursor-pointer hover:bg-elevated-hover"}`}
		>
			<span aria-hidden className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ${isDefault ? "border-accent bg-accent" : "border-fg-muted/50"}`} />
			<div className="basis-40 min-w-0 flex-1 flex flex-wrap items-center gap-2">
				{editing ? (
					<input
						type="text"
						value={draft}
						autoFocus
						aria-label={t("settings.accountsRenameFor", { label: account.label })}
						onChange={(event) => setDraft(event.target.value)}
						onClick={(event) => event.stopPropagation()}
						onBlur={commit}
						onKeyDown={(event) => {
							event.stopPropagation();
							if (event.key === "Enter") commit();
							if (event.key === "Escape") {
								setDraft(account.label);
								setEditing(false);
							}
						}}
						className="flex-none w-48 max-w-full px-2 py-0.5 bg-base border border-edge rounded text-fg text-sm outline-none focus:border-accent/40"
					/>
				) : (
					<span className="text-fg text-sm font-medium truncate streamer-private">{account.label}</span>
				)}
				{!editing ? (
					<button
						type="button"
						onClick={(event) => {
							event.stopPropagation();
							setDraft(account.label);
							setEditing(true);
						}}
						className={`p-1 rounded text-fg-3 hover:text-fg hover:bg-elevated-hover shrink-0 ${PRESS}`}
						title={t("settings.accountsRename")}
						aria-label={t("settings.accountsRenameFor", { label: account.label })}
					>
						<svg aria-hidden className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
							<path d="M12 20h9" />
							<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
						</svg>
					</button>
				) : null}
				{account.signIns.map((signIn) => (
					<SignInChip key={signIn.provider} signIn={signIn} onSignOut={() => onSignOut(signIn)} t={t} />
				))}
				{account.signIns.length === 0 ? <span className="text-fg-muted text-xs">{t("harnessAccounts.notSignedIn")}</span> : null}
			</div>
			<div className="ml-auto flex items-center justify-end gap-1 shrink-0">
				{isDefault ? <span className="text-success text-xs px-1.5 py-0.5 bg-success/15 rounded">{t("harnessAccounts.default")}</span> : null}
				<button
					type="button"
					onClick={(event) => {
						event.stopPropagation();
						onAddSignIn();
					}}
					aria-label={t("harnessAccounts.addSignInFor", { label: account.label })}
					className={`text-accent hover:text-accent-emphasis text-xs hover:bg-elevated-hover px-1.5 py-0.5 rounded ${PRESS}`}
				>
					{t("harnessAccounts.addSignIn")}
				</button>
				<button
					type="button"
					onClick={(event) => {
						event.stopPropagation();
						setLimitsOpen((open) => !open);
					}}
					aria-expanded={limitsOpen}
					aria-controls={limitsId}
					aria-label={t("harnessAccounts.contextLimitsFor", { label: account.label })}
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
					aria-label={t("settings.accountsRemoveFor", { label: account.label })}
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
	const [session, setSession] = useState<{ state: HarnessSignInState; accountLabel: string | null } | null>(null);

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
			setSession({ state: opened, accountLabel: account?.label ?? null });
		});
	}

	async function remove(account: HarnessAccountInfo) {
		const ok = await confirm({
			title: t("harnessAccounts.removeTitle", { label: account.label }),
			message: t("harnessAccounts.removeBody"),
			confirmLabel: t("settings.accountsRemoveConfirmLabel"),
			danger: true,
		});
		if (ok) void run(() => api.request.removeHarnessAccount({ accountId: account.id }));
	}

	async function signOut(account: HarnessAccountInfo, signIn: HarnessSignIn) {
		const provider = harnessProviderName(signIn.provider);
		const ok = await confirm({
			title: t("harnessAccounts.signOutTitle", { provider }),
			message: t("harnessAccounts.signOutBody", { label: account.label }),
			confirmLabel: t("harnessAccounts.signOut"),
			danger: true,
		});
		if (ok) void run(() => api.request.signOutHarnessProvider({ accountId: account.id, providerId: signIn.provider }));
	}

	const title = t("harnessAccounts.title");
	return (
		<div className="bg-raised border border-edge rounded-xl p-4 space-y-2.5" data-testid="harness-accounts-block">
			<div className="flex items-center gap-2">
				<span className="text-fg text-sm font-semibold flex-1">{title}</span>
				<button type="button" onClick={() => openSignIn(null)} disabled={busy || session !== null} className={TEXT_BUTTON} data-testid="harness-accounts-add">
					{t("harnessAccounts.add")}
				</button>
			</div>
			<p className="text-fg-3 text-xs text-pretty">{t("harnessAccounts.desc")}</p>
			{state && state.accounts.length > 0 ? (
				<div role="radiogroup" aria-label={title} className="space-y-1.5">
					{state.accounts.map((account) => (
						<AccountRow
							key={account.id}
							account={account}
							isDefault={account.id === state.defaultId}
							onDefault={() => void run(() => api.request.setDefaultHarnessAccount({ accountId: account.id }))}
							onRename={(label) => void run(() => api.request.renameHarnessAccount({ accountId: account.id, label }))}
							onAddSignIn={() => openSignIn(account)}
							onSignOut={(signIn) => void signOut(account, signIn)}
							onRemove={() => void remove(account)}
							t={t}
						/>
					))}
				</div>
			) : state ? (
				<p className="text-fg-muted text-xs">{t("harnessAccounts.none")}</p>
			) : (
				<p className="text-fg-muted text-xs">…</p>
			)}
			{session ? (
				<HarnessSignInModal
					key={session.state.sessionId}
					initial={session.state}
					accountLabel={session.accountLabel}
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
