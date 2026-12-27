import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	type HarnessSignInMethod,
	type HarnessSignInProvider,
	type HarnessSignInPrompt,
	type HarnessSignInState,
	harnessApiKeyOptions,
	harnessProviderName,
	harnessSignInDetail,
	harnessSignInLabel,
} from "../../../shared/harness-accounts";
import type { AwsProfileList } from "../../../shared/aws-profiles";
import { openFilePicker } from "../../folder-picker";
import HarnessAccountName from "../../harness/HarnessAccountName";
import type { NamedAccount } from "../../../shared/harness-account-label";
import { HarnessIcon, type HarnessIconName } from "../../harness/HarnessIcon";
import Select from "../Select";
import SignInChoiceButton from "./SignInChoiceButton";
import { SignInAgainNotice, SignInNotice, signInNeedsNotice } from "./SignInNotice";
import { SignInProviderMark } from "./SignInProviderMark";
import type { TFunction, TranslationKey } from "../../i18n";
import { api } from "../../rpc";
import { toast } from "../../toast";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { registerOverlayLayer } from "../../utils/overlay-layers";

/** The dialog's controls are UI kit controls: the panel carries `.dev3-ui`. */
const PRIMARY = "primary px-3.5 text-sm";
const SECONDARY = "ghost px-3.5 text-sm";
/** A link that reads as the primary button: the kit's anchor button. */
const PRIMARY_LINK = "button primary px-3.5 text-sm";

/** A small action next to a field or a code: raised like the choices, so it does not read as another field. */
const SMALL_ACTION = "raised-action inline-flex items-center gap-1.5 px-2.5 py-1 text-xs";

/** Icons for the method ids the bundled runtime asks with; any other method shows a key. */
const METHOD_ICONS: Record<string, HarnessIconName> = {
	browser: "globe",
	copy_code: "clipboard",
	device_code: "clipboard",
	"aws-profile": "user",
	"credential-chain": "badge-check",
	adc: "badge-check",
};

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
			className={SMALL_ACTION}
		>
			<HarnessIcon name="copy" className="size-3.5" />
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
			<fieldset className="option-group space-y-2" data-testid="harness-sign-in-prompt">
				<legend className="p-0 text-fg text-sm font-normal normal-case tracking-normal mb-2 text-pretty">{prompt.message}</legend>
				{(prompt.options ?? []).map((option, i) => (
					<SignInChoiceButton
						key={option.id}
						autoFocus={i === 0}
						onClick={() => onAnswer(option.id)}
						icon={<HarnessIcon name={METHOD_ICONS[option.id] ?? "key-round"} className="size-4" />}
						label={option.label}
						detail={option.description}
					/>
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
					className="min-w-0 flex-1 text-sm streamer-private"
				/>
				<button type="submit" disabled={!value.trim()} className={PRIMARY}>
					{t("harnessSignIn.submit")}
				</button>
			</div>
		</form>
	);
}

/**
 * Bedrock's "AWS profile" step: the profiles in the AWS files as a searchable list (any name may be
 * typed), the region the profile sets, and a way to read another config file. The profile name is
 * the answer; region and file travel beside it and are stored with the sign-in.
 */
function AwsProfileForm({ onAnswer, t }: { onAnswer: (value: string, env: Record<string, string>) => void; t: TFunction }) {
	const [configFile, setConfigFile] = useState<string | null>(null);
	const [list, setList] = useState<AwsProfileList | null>(null);
	const [profile, setProfile] = useState("");
	const [region, setRegion] = useState("");
	useEffect(() => {
		let live = true;
		// A profile from the other files is not one this file names: start the pick over.
		setList(null);
		setProfile("");
		setRegion("");
		api.request.listAwsProfiles({ configFile }).then(
			(next) => live && setList(next),
			(err) => live && setList({ profiles: [], source: { kind: "default" }, error: errorText(err) }),
		);
		return () => {
			live = false;
		};
	}, [configFile]);

	const profiles = list?.profiles ?? [];
	const pick = (name: string) => {
		setProfile(name);
		const known = profiles.find((p) => p.name === name);
		if (known) setRegion(known.region ?? "");
	};
	const chooseFile = () =>
		void openFilePicker({ title: t("harnessSignIn.awsFilePickerTitle"), initialPath: configFile, showHidden: true }).then((path) => {
			if (path) setConfigFile(path);
		});
	const source = list?.source;
	const [sourceBefore, sourceAfter] = t("harnessSignIn.awsSourceFile", { path: "\u0000" }).split("\u0000");

	return (
		<form
			className="space-y-3"
			data-testid="harness-sign-in-aws-profile"
			onSubmit={(event) => {
				event.preventDefault();
				const name = profile.trim();
				if (!name) return;
				const env: Record<string, string> = {};
				if (region.trim()) env.AWS_REGION = region.trim();
				if (source?.kind === "file") env[source.envKey] = source.path;
				onAnswer(name, env);
			}}
		>
			<div className="space-y-1.5">
				<label htmlFor="harness-aws-profile" className="block text-fg text-sm">
					{t("harnessSignIn.awsProfile")}
				</label>
				<Select
					id="harness-aws-profile"
					value={profile}
					options={profiles.map((p) => ({ value: p.name, label: p.name }))}
					onChange={pick}
					triggerClassName="!bg-base"
					allowCustom
					preferPrefixMatch
					privateValues
					placeholder={list ? t("harnessSignIn.awsProfileChoose") : t("harnessSignIn.awsProfilesLoading")}
					searchPlaceholder={t("harnessSignIn.awsProfileSearch")}
					searchLabel={t("harnessSignIn.awsProfile")}
					customOptionLabel={(name) => t("harnessSignIn.awsProfileUseTyped", { name })}
					emptyLabel={t("harnessSignIn.awsProfileNone")}
					renderOption={(option, where) => {
						const r = profiles.find((p) => p.name === option.value)?.region;
						return (
							<span className="flex w-full min-w-0 items-baseline gap-2">
								<span className="truncate">{option.label}</span>
								{r && where === "row" ? <span className="ml-auto shrink-0 text-fg-3 text-xs tabular-nums">{r}</span> : null}
							</span>
						);
					}}
				/>
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-fg-3 text-xs">
					<span className="min-w-0 break-all" data-testid="harness-aws-profile-source">
						{source?.kind === "file" ? (
							<>
								{sourceBefore}
								<span className="streamer-private">{source.path}</span>
								{sourceAfter}
							</>
						) : (
							t("harnessSignIn.awsSourceDefault")
						)}
					</span>
					<button type="button" onClick={chooseFile} className={SMALL_ACTION} data-testid="harness-aws-choose-file">
						{t("harnessSignIn.awsChooseFile")}
					</button>
					{configFile ? (
						<button type="button" onClick={() => setConfigFile(null)} className={SMALL_ACTION} data-testid="harness-aws-use-default">
							{t("harnessSignIn.awsUseDefault")}
						</button>
					) : null}
				</div>
				{list?.error ? (
					<p role="alert" className="text-danger text-xs break-words streamer-private">
						{list.error}
					</p>
				) : null}
			</div>
			<div className="space-y-1.5">
				<label htmlFor="harness-aws-region" className="block text-fg text-sm">
					{t("harnessSignIn.awsRegion")}
				</label>
				<input
					id="harness-aws-region"
					type="text"
					value={region}
					autoComplete="off"
					spellCheck={false}
					aria-describedby="harness-aws-region-hint"
					onChange={(event) => setRegion(event.target.value)}
					className="w-full text-sm"
				/>
				<p id="harness-aws-region-hint" className="text-fg-3 text-xs">
					{t("harnessSignIn.awsRegionHint")}
				</p>
			</div>
			<div className="flex justify-end">
				<button type="submit" disabled={!profile.trim()} className={PRIMARY} data-testid="harness-aws-submit">
					{t("harnessSignIn.submit")}
				</button>
			</div>
		</form>
	);
}

function ChooseStep({
	state,
	alreadyUsed,
	onStart,
	busy,
	t,
}: {
	state: HarnessSignInState;
	alreadyUsed: (providerId: string) => boolean;
	onStart: (providerId: string, method: HarnessSignInMethod) => void;
	busy: boolean;
	t: TFunction;
}) {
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
							<SignInChoiceButton
								key={provider.id}
								disabled={busy}
								autoFocus={i === 0}
								onClick={() => onStart(provider.id, "oauth")}
								testId={`harness-sign-in-oauth-${provider.id}`}
								icon={<SignInProviderMark providerId={provider.id} />}
								label={t("harnessSignIn.signInWith", { name: harnessSignInLabel(provider) })}
								detail={signInDetail(t, provider)}
							/>
						))}
					</div>
					{subscriptions
						.filter((p) => signInNeedsNotice(p.id) && alreadyUsed(p.id))
						.map((p) => (
							<SignInAgainNotice key={p.id} providerId={p.id} t={t} />
						))}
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
							className="min-w-0 flex-1 text-sm"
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
/** dev3's own line where the runtime's would not tell two sign-ins apart: both ChatGPT ones name the same plan. */
const DEV3_SIGN_IN_DETAILS: Record<string, TranslationKey> = {
	"openai-codex": "harnessSignIn.detailCodex",
	openai: "harnessSignIn.detailOpenai",
};

function signInDetail(t: TFunction, provider: HarnessSignInProvider): string | null {
	const key = DEV3_SIGN_IN_DETAILS[provider.id];
	return key ? t(key) : harnessSignInDetail(provider);
}

export default function HarnessSignInModal({
	initial,
	account,
	onClosed,
	startWith,
	onSucceeded,
	t,
}: {
	initial: HarnessSignInState;
	/** The existing account a sign-in is added to; null while adding an account. */
	account: NamedAccount | null;
	onClosed: () => void;
	/** Picked before the dialog opened. */
	startWith?: { provider: string; method: HarnessSignInMethod } | null;
	/** The dialog then closes by itself. */
	onSucceeded?: () => void | Promise<void>;
	t: TFunction;
}) {
	const [state, setState] = useState(initial);
	const [busy, setBusy] = useState(false);
	/** The provider whose notice is open: its sign-in has not started. */
	const [noticeFor, setNoticeFor] = useState<string | null>(null);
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

	const alreadyUsed = (providerId: string) => !!account?.signIns?.some((signIn) => signIn.provider === providerId && signIn.type === "oauth");
	const start = (providerId: string, method: HarnessSignInMethod) =>
		void act(async () => {
			setState(await api.request.startHarnessSignIn({ sessionId, providerId, method }));
			setNoticeFor(null);
		});
	const choose = (providerId: string, method: HarnessSignInMethod) => {
		if (method === "oauth" && signInNeedsNotice(providerId) && !alreadyUsed(providerId)) setNoticeFor(providerId);
		else start(providerId, method);
	};
	const notice = state.phase === "choose" ? noticeFor : null;

	// Once: Back leads to the full list.
	const startPending = useRef(startWith ?? null);
	useEffect(() => {
		const wanted = startPending.current;
		if (!wanted || state.phase !== "choose") return;
		startPending.current = null;
		if (state.providers.some((entry) => entry.id === wanted.provider && (wanted.method === "oauth" ? entry.oauth : entry.apiKey))) choose(wanted.provider, wanted.method);
	});
	const succeededRef = useRef(onSucceeded);
	succeededRef.current = onSucceeded;
	useEffect(() => {
		if (state.phase !== "succeeded" || !succeededRef.current) return;
		const done = succeededRef.current;
		closeRef.current();
		void done();
	}, [state.phase]);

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
	// The account's name masks what is personal in it itself.
	const mended = account && startWith ? t(startWith.method === "oauth" ? "harnessSignIn.titleAgain" : "harnessSignIn.titleKeyAgain", { name: harnessProviderName(startWith.provider) }) : null;
	const [titleBefore, titleAfter] = mended ? [mended, ""] : account ? t("harnessSignIn.titleExisting", { label: "\u0000" }).split("\u0000") : [t(onSucceeded ? "firstStart.aiTitle" : "harnessSignIn.titleNew"), ""];

	return createPortal(
		<div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 glass-scrim p-4" data-testid="harness-sign-in-modal">
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="harness-sign-in-title"
				aria-describedby={notice ? "harness-sign-in-notice" : undefined}
				tabIndex={-1}
				className="dev3-ui glass-dialog border border-edge rounded-2xl shadow-2xl w-[36rem] max-w-full max-h-full flex flex-col outline-none"
			>
				<div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4">
					<h2 id="harness-sign-in-title" className="text-fg text-base font-semibold text-balance min-w-0">
						{titleBefore}
						{account && !mended ? <HarnessAccountName account={account} /> : null}
						{titleAfter}
					</h2>
					<button
						type="button"
						onClick={close}
						aria-label={t("harnessSignIn.close")}
						className="ghost p-1.5 -mr-1.5 shrink-0 text-fg-muted"
						data-testid="harness-sign-in-close"
					>
						<HarnessIcon name="circle-x" className="size-5" />
					</button>
				</div>

				<div className="px-6 pb-2 space-y-4 overflow-y-auto min-h-0" data-phase={state.phase} data-testid="harness-sign-in-body">
					{state.phase === "loading" ? <p role="status" className="text-fg-3 text-sm">{t("harnessSignIn.loading")}</p> : null}

					{notice ? (
						<SignInNotice id="harness-sign-in-notice" providerId={notice} t={t} />
					) : state.phase === "choose" ? (
						<ChooseStep state={state} alreadyUsed={alreadyUsed} busy={busy} onStart={choose} t={t} />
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
										<a href={state.authUrl.url} target="_blank" rel="noreferrer" className={`${PRIMARY_LINK} inline-block`}>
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
							{state.prompt?.kind === "aws-profile" ? (
								<AwsProfileForm
									key={state.prompt.id}
									onAnswer={(value, env) => void act(() => api.request.answerHarnessSignIn({ sessionId, promptId: state.prompt!.id, value, env }))}
									t={t}
								/>
							) : state.prompt ? (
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

				<div className="flex flex-wrap items-center justify-end gap-2 px-6 pt-2 pb-5">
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
					{notice ? (
						<>
							<button type="button" onClick={() => setNoticeFor(null)} className={`${SECONDARY} mr-auto`} data-testid="harness-sign-in-notice-back">
								{t("harnessSignIn.back")}
							</button>
							<button type="button" disabled={busy} onClick={() => start(notice, "oauth")} className={SECONDARY} data-testid="harness-sign-in-notice-continue">
								{t("harnessSignIn.noticeContinue")}
							</button>
							<button type="button" autoFocus disabled={busy} onClick={() => start(notice, "api_key")} className={`${PRIMARY} max-sm:w-full`} data-testid="harness-sign-in-notice-key">
								{t("harnessSignIn.noticeUseKey")}
							</button>
						</>
					) : state.phase === "succeeded" ? (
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
