import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	type HarnessSignInMethod,
	type HarnessSignInPrompt,
	type HarnessSignInState,
	harnessApiKeyOptions,
	harnessSignInDetail,
	harnessSignInLabel,
} from "../../../shared/harness-accounts";
import type { TFunction } from "../../i18n";
import { api } from "../../rpc";
import { toast } from "../../toast";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { registerOverlayLayer } from "../../utils/overlay-layers";

const PRESS = "transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";
const PRIMARY = `px-3.5 py-2 rounded-xl bg-accent-fill text-white text-sm font-medium hover:bg-accent-fill-hover disabled:opacity-50 ${PRESS}`;
const SECONDARY = `px-3.5 py-2 rounded-xl text-sm text-fg-2 hover:text-fg hover:bg-overlay-hover disabled:opacity-50 ${PRESS}`;

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function CopyButton({ value, label, t }: { value: string; label: string; t: TFunction }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1_500);
		return () => clearTimeout(timer);
	}, [copied]);
	return (
		<button
			type="button"
			onClick={() =>
				void navigator.clipboard.writeText(value).then(
					() => setCopied(true),
					() => toast.error(t("harnessSignIn.copyFailed"), { source: "settings" }),
				)
			}
			className={`px-2.5 py-1 rounded-lg text-xs text-accent hover:text-accent-emphasis hover:bg-accent/10 ${PRESS}`}
		>
			{copied ? t("harnessSignIn.copied") : label}
		</button>
	);
}

/** What the running sign-in asks for: options as buttons, anything else as one field. */
function PromptForm({ prompt, onAnswer, t }: { prompt: HarnessSignInPrompt; onAnswer: (value: string) => void; t: TFunction }) {
	const [value, setValue] = useState("");
	useEffect(() => setValue(""), [prompt.id]);
	if (prompt.type === "select") {
		return (
			<fieldset className="space-y-2" data-testid="harness-sign-in-prompt">
				<legend className="text-fg text-sm mb-2 text-pretty">{prompt.message}</legend>
				{(prompt.options ?? []).map((option, i) => (
					<button
						key={option.id}
						type="button"
						autoFocus={i === 0}
						onClick={() => onAnswer(option.id)}
						className={`w-full text-left px-3.5 py-2.5 rounded-xl bg-elevated border border-edge hover:bg-elevated-hover ${PRESS}`}
					>
						<span className="block text-fg text-sm">{option.label}</span>
						{option.description ? <span className="block text-fg-3 text-xs mt-0.5">{option.description}</span> : null}
					</button>
				))}
			</fieldset>
		);
	}
	return (
		<form
			className="space-y-2"
			data-testid="harness-sign-in-prompt"
			onSubmit={(event) => {
				event.preventDefault();
				if (value.trim()) onAnswer(value.trim());
			}}
		>
			<label htmlFor="harness-sign-in-answer" className="block text-fg text-sm text-pretty">
				{prompt.message}
			</label>
			<div className="flex gap-2">
				<input
					id="harness-sign-in-answer"
					type={prompt.type === "secret" ? "password" : "text"}
					value={value}
					autoFocus
					autoComplete="off"
					spellCheck={false}
					placeholder={prompt.placeholder}
					onChange={(event) => setValue(event.target.value)}
					className="min-w-0 flex-1 px-3 py-2 bg-base border border-edge rounded-lg text-fg text-sm outline-none focus:border-accent/50 streamer-private"
				/>
				<button type="submit" disabled={!value.trim()} className={PRIMARY}>
					{t("harnessSignIn.submit")}
				</button>
			</div>
		</form>
	);
}

function ChooseStep({ state, onStart, busy, t }: { state: HarnessSignInState; onStart: (providerId: string, method: HarnessSignInMethod) => void; busy: boolean; t: TFunction }) {
	const subscriptions = state.providers.filter((p) => p.oauth);
	const keyProviders = harnessApiKeyOptions(state.providers);
	const [keyProvider, setKeyProvider] = useState("");
	return (
		<div className="space-y-5">
			{subscriptions.length > 0 ? (
				<section className="space-y-2" aria-labelledby="harness-sign-in-subscriptions">
					<h3 id="harness-sign-in-subscriptions" className="text-fg-2 text-xs font-medium">
						{t("harnessSignIn.subscriptions")}
					</h3>
					<div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
						{subscriptions.map((provider, i) => (
							<button
								key={provider.id}
								type="button"
								disabled={busy}
								autoFocus={i === 0}
								onClick={() => onStart(provider.id, "oauth")}
								data-testid={`harness-sign-in-oauth-${provider.id}`}
								className={`text-left px-3.5 py-2.5 rounded-xl bg-elevated border border-edge hover:bg-elevated-hover disabled:opacity-50 ${PRESS}`}
							>
								<span className="block text-fg text-sm font-medium">{t("harnessSignIn.signInWith", { name: harnessSignInLabel(provider) })}</span>
								{harnessSignInDetail(provider) ? <span className="block text-fg-3 text-xs mt-0.5 truncate">{harnessSignInDetail(provider)}</span> : null}
							</button>
						))}
					</div>
				</section>
			) : null}
			{keyProviders.length > 0 ? (
				<section className="space-y-2" aria-labelledby="harness-sign-in-api-keys">
					<h3 id="harness-sign-in-api-keys" className="text-fg-2 text-xs font-medium">
						{t("harnessSignIn.apiKeys")}
					</h3>
					<div className="flex flex-wrap gap-2">
						<select
							aria-label={t("harnessSignIn.apiKeyProvider")}
							value={keyProvider}
							onChange={(event) => setKeyProvider(event.target.value)}
							className="min-w-0 flex-1 px-3 py-2 bg-base border border-edge rounded-lg text-fg text-sm outline-none focus:border-accent/50"
							data-testid="harness-sign-in-key-provider"
						>
							<option value="" disabled>
								{t("harnessSignIn.chooseApiKeyProvider")}
							</option>
							{keyProviders.map((option) => (
								<option key={option.id} value={option.id}>
									{option.label}
								</option>
							))}
						</select>
						<button type="button" disabled={busy || !keyProvider} onClick={() => onStart(keyProvider, "api_key")} className={PRIMARY} data-testid="harness-sign-in-key-continue">
							{t("harnessSignIn.continue")}
						</button>
					</div>
				</section>
			) : null}
		</div>
	);
}

/**
 * Settings → Accounts → dev3 harness: one sign-in session. Everything the provider asks for is
 * shown here (a link to open, a device code, a field to paste into), so it works the same on the
 * desktop and in a remote browser. Closing it ends the session on the host.
 */
export default function HarnessSignInModal({
	initial,
	accountLabel,
	onClosed,
	t,
}: {
	initial: HarnessSignInState;
	/** The existing account a sign-in is added to; null while adding an account. */
	accountLabel: string | null;
	onClosed: () => void;
	t: TFunction;
}) {
	const [state, setState] = useState(initial);
	const [busy, setBusy] = useState(false);
	const trapRef = useFocusTrap<HTMLDivElement>();
	const closing = useRef(false);
	const pendingUnmountClose = useRef<ReturnType<typeof setTimeout> | null>(null);
	const sessionId = initial.sessionId;

	/** Ends the host session once; a running sign-in holds a local callback port until it does. */
	const endSession = useCallback(() => {
		if (closing.current) return;
		closing.current = true;
		void api.request.closeHarnessSignIn({ sessionId }).catch(() => {});
	}, [sessionId]);

	useEffect(() => {
		// StrictMode re-runs effects at once: a close deferred to the next tick is cancelled by the re-run.
		if (pendingUnmountClose.current) clearTimeout(pendingUnmountClose.current);
		window.addEventListener("pagehide", endSession);
		return () => {
			window.removeEventListener("pagehide", endSession);
			pendingUnmountClose.current = setTimeout(endSession, 0);
		};
	}, [endSession]);

	useEffect(() => {
		const onChanged = (event: Event) => {
			const next = (event as CustomEvent<HarnessSignInState>).detail;
			if (next.sessionId === sessionId) setState(next);
		};
		window.addEventListener("rpc:harnessSignInChanged", onChanged);
		// A push may have landed before this listener: read the session once.
		void api.request.getHarnessSignIn({ sessionId }).then((current) => current && setState(current), () => {});
		return () => window.removeEventListener("rpc:harnessSignInChanged", onChanged);
	}, [sessionId]);

	async function act(action: () => Promise<unknown>) {
		setBusy(true);
		try {
			await action();
		} catch (err) {
			toast.error(errorText(err), { source: "settings" });
		} finally {
			setBusy(false);
		}
	}

	function close() {
		if (closing.current) return;
		endSession();
		onClosed();
	}
	// A layer, so Escape closes this before the Launch dialog it may sit on (both listen in the capture phase).
	const closeRef = useRef(close);
	closeRef.current = close;
	useEffect(() => {
		const el = trapRef.current;
		return el ? registerOverlayLayer(el, () => closeRef.current()) : undefined;
	}, [trapRef]);

	const provider = state.providers.find((p) => p.id === state.providerId) ?? null;
	const providerName = provider ? (state.method === "oauth" ? harnessSignInLabel(provider) : provider.apiKey?.name ?? provider.name) : "";
	// Only the account's label is private in streamer mode, not the words around it.
	const [titleBefore, titleAfter] = accountLabel ? t("harnessSignIn.titleExisting", { label: "\u0000" }).split("\u0000") : [t("harnessSignIn.titleNew"), ""];

	return createPortal(
		<div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" data-testid="harness-sign-in-modal">
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="harness-sign-in-title"
				tabIndex={-1}
				className="bg-overlay border border-edge rounded-2xl shadow-2xl w-[36rem] max-w-full max-h-full flex flex-col outline-none"
			>
				<div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4">
					<h2 id="harness-sign-in-title" className="text-fg text-base font-semibold text-balance min-w-0">
						{titleBefore}
						{accountLabel ? <span className="streamer-private">{accountLabel}</span> : null}
						{titleAfter}
					</h2>
					<button
						type="button"
						onClick={close}
						aria-label={t("harnessSignIn.close")}
						className={`text-fg-muted hover:text-fg p-1.5 -mr-1.5 rounded-lg hover:bg-fg/5 shrink-0 ${PRESS}`}
						data-testid="harness-sign-in-close"
					>
						<svg aria-hidden className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
							<path d="M6 18 18 6M6 6l12 12" />
						</svg>
					</button>
				</div>

				<div className="px-6 space-y-4 overflow-y-auto min-h-0" data-phase={state.phase} data-testid="harness-sign-in-body">
					{state.phase === "loading" ? <p role="status" className="text-fg-3 text-sm">{t("harnessSignIn.loading")}</p> : null}

					{state.phase === "choose" ? (
						<ChooseStep
							state={state}
							busy={busy}
							onStart={(providerId, method) => void act(() => api.request.startHarnessSignIn({ sessionId, providerId, method }).then(setState))}
							t={t}
						/>
					) : null}

					{state.phase === "running" ? (
						<>
							<p role="status" className="text-fg text-sm font-medium">{t("harnessSignIn.running", { name: providerName })}</p>
							{state.info ? (
								<div className="text-fg-2 text-xs space-y-1">
									<p className="text-pretty">{state.info.message}</p>
									{state.info.links.map((link) => (
										<a key={link.url} href={link.url} target="_blank" rel="noreferrer" className="block text-accent hover:text-accent-emphasis underline underline-offset-2 break-all">
											{link.label ?? link.url}
										</a>
									))}
								</div>
							) : null}
							{state.authUrl ? (
								<div className="rounded-xl bg-accent/10 px-3.5 py-3 space-y-2" data-testid="harness-sign-in-auth-url">
									<div className="flex flex-wrap items-center gap-2">
										<a href={state.authUrl.url} target="_blank" rel="noreferrer" className={`${PRIMARY} inline-block`}>
											{t("harnessSignIn.openLink")}
										</a>
										<CopyButton value={state.authUrl.url} label={t("harnessSignIn.copyLink")} t={t} />
									</div>
									{state.authUrl.instructions ? <p className="text-fg-2 text-xs text-pretty">{state.authUrl.instructions}</p> : null}
								</div>
							) : null}
							{state.deviceCode ? (
								<div className="rounded-xl bg-accent/10 px-3.5 py-3 space-y-2" data-testid="harness-sign-in-device-code">
									<p className="text-fg-2 text-xs">{t("harnessSignIn.deviceCode")}</p>
									<div className="flex flex-wrap items-center gap-2">
										<code className="text-fg text-lg font-mono tracking-widest streamer-private">{state.deviceCode.userCode}</code>
										<CopyButton value={state.deviceCode.userCode} label={t("harnessSignIn.copyCode")} t={t} />
									</div>
									<a href={state.deviceCode.verificationUri} target="_blank" rel="noreferrer" className="text-accent hover:text-accent-emphasis text-xs underline underline-offset-2 break-all">
										{state.deviceCode.verificationUri}
									</a>
								</div>
							) : null}
							{state.prompt ? (
								<PromptForm
									prompt={state.prompt}
									onAnswer={(value) => void act(() => api.request.answerHarnessSignIn({ sessionId, promptId: state.prompt!.id, value }))}
									t={t}
								/>
							) : null}
							{state.progress ? <p className="text-fg-3 text-xs">{state.progress}</p> : null}
						</>
					) : null}

					{state.phase === "succeeded" ? (
						<div role="status" className="rounded-xl bg-success/10 px-3.5 py-3">
							<p className="text-fg text-sm font-medium">{t("harnessSignIn.succeeded", { name: providerName })}</p>
							<p className="text-fg-2 text-xs mt-0.5">{t("harnessSignIn.succeededBody")}</p>
						</div>
					) : null}

					{state.phase === "failed" ? (
						<div role="alert" className="rounded-xl bg-danger/10 px-3.5 py-3">
							<p className="text-fg text-sm font-medium">{t("harnessSignIn.failed")}</p>
							{state.busyPort ? (
								<p className="text-fg-2 text-xs mt-0.5 text-pretty">{t("harnessSignIn.portBusy", { port: String(state.busyPort) })}</p>
							) : state.error ? (
								<p className="text-fg-2 text-xs mt-0.5 break-words streamer-private">{state.error}</p>
							) : null}
						</div>
					) : null}
				</div>

				<div className="flex flex-wrap items-center justify-end gap-2 px-6 pt-4 pb-5">
					{state.phase === "running" ? (
						<button type="button" onClick={() => void act(() => api.request.cancelHarnessSignIn({ sessionId }))} className={SECONDARY} data-testid="harness-sign-in-back">
							{t("harnessSignIn.back")}
						</button>
					) : null}
					{state.phase === "failed" && state.providers.length > 0 ? (
						<button type="button" disabled={busy} onClick={() => void act(() => api.request.resetHarnessSignIn({ sessionId }).then(setState))} className={PRIMARY}>
							{t("harnessSignIn.tryAgain")}
						</button>
					) : null}
					{state.phase === "succeeded" ? (
						<button type="button" autoFocus onClick={close} className={PRIMARY} data-testid="harness-sign-in-done">
							{t("harnessSignIn.done")}
						</button>
					) : (
						<button type="button" onClick={close} className={SECONDARY} data-testid="harness-sign-in-cancel">
							{t("harnessSignIn.cancel")}
						</button>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
