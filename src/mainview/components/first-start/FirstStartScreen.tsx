import { type Dispatch, type ReactNode, useEffect, useRef, useState } from "react";
import type { FirstStart, FirstStartAi, PickedFolder } from "../../../shared/first-start";
import { borrowMinutesLeft, harnessProviderName, isSubscriptionSignIn } from "../../../shared/harness-accounts";
import { trackEvent } from "../../analytics";
import { openFolderPicker } from "../../folder-picker";
import { HarnessIcon } from "../../harness/HarnessIcon";
import { ownChatgptSignIn } from "../../harness/BorrowedSignIn";
import { useHarnessSignIn } from "../../harness/use-harness-sign-in";
import { useNow } from "../../hooks/useNow";
import { useT, type TFunction, type TranslationKey } from "../../i18n";
import { api } from "../../rpc";
import { type AppAction, getTaskOpenMode, type Route, taskOpenRoute } from "../../state";
import SignInChoiceButton from "../global-settings/SignInChoiceButton";
import { SignInProviderMark } from "../global-settings/SignInProviderMark";
import AiNeedsDialog from "./AiNeedsDialog";
import FinishedExample from "./FinishedExample";
import { setFirstStartOpen } from "./open-store";

/** Fixed words only: which step a new install got to. Never a folder, a file or a word of the job. */
type Step = "shown" | "ai" | "folder" | "started" | "start_failed" | "skipped" | "own_projects" | "sample_code" | "sample_files" | "example";
const track = (step: Step) => trackEvent("first_start", { step });

const EXAMPLES = ["question", "documents", "research", "video", "data", "code"] as const;
/** The ones that name a piece of work: that the model might answer them itself would hide what a job is. */
const WORK_EXAMPLES = EXAMPLES.filter((id) => id !== "question");
const LINK = "inline-flex items-center min-h-[44px] md:min-h-[32px] text-accent text-sm font-medium rounded-md hover:text-accent-emphasis hover:underline underline-offset-2 disabled:opacity-50";
const PRIMARY = "inline-flex items-center justify-center gap-2 px-6 min-h-[44px] md:min-h-[40px] rounded-xl bg-accent-fill text-white text-sm font-semibold hover:bg-accent-fill-hover transition-[background-color,transform] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed";
const SECONDARY = "secondary-lift inline-flex items-center justify-center gap-2 px-4 min-h-[44px] md:min-h-[38px] bg-raised border border-edge rounded-xl text-fg text-sm font-medium hover:border-edge-active transition-colors";

type Folder = Extract<PickedFolder, { ok: true }>;

function aiName(ai: FirstStartAi): string {
	if (ai.kind === "cli") return ai.name;
	if (ai.type === "oauth" && ai.provider.startsWith("openai")) return "ChatGPT";
	return ai.provider === "anthropic" ? "Claude" : harnessProviderName(ai.provider);
}

function StepBox({ n, state, title, action, children }: { n: number; state: "done" | "now" | "later"; title: string; action?: ReactNode; children?: ReactNode }) {
	const t = useT();
	return (
		<li aria-current={state === "now" ? "step" : undefined} className={`rounded-2xl border bg-glass-card px-4 md:px-5 py-3.5 flex gap-3.5 ${state === "now" ? "border-accent/60" : "border-edge"}`}>
			<span aria-hidden="true" className={`size-7 shrink-0 rounded-full flex items-center justify-center text-sm font-semibold ${state === "done" ? "bg-success/20 text-success" : state === "now" ? "bg-accent-fill text-white" : "border border-edge text-fg-2"}`}>
				{state === "done" ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="size-4"><path d="M20 6 9 17l-5-5" /></svg> : n}
			</span>
			<div className="flex-1 min-w-0">
				<div className="flex items-start gap-3 min-h-[28px]">
					<h3 className="flex-1 min-w-0 text-fg text-base font-semibold leading-7 break-words">
						{state === "done" ? <span className="sr-only">{t("firstStart.doneStep")} </span> : null}
						{title}
					</h3>
					{action ? <div className="shrink-0 -my-2 md:-my-0.5">{action}</div> : null}
				</div>
				{children}
			</div>
		</li>
	);
}

function folderLine(t: TFunction, folder: Folder): string {
	if (folder.kind === "repo") return folder.branch ? t("firstStart.repoBody", { branch: folder.branch }) : t("firstStart.repoBodyNoBranch");
	return t("firstStart.directBody");
}

export default function FirstStartScreen({ start, dispatch, navigate, onSkip, onAddProjects, onSampleCode, refresh }: {
	start: FirstStart;
	dispatch: Dispatch<AppAction>;
	navigate: (route: Route) => void;
	onSkip: () => void;
	onAddProjects: () => void;
	onSampleCode: () => Promise<void>;
	refresh: () => Promise<void>;
}) {
	const t = useT();
	const { ai } = start;
	const signIn = useHarnessSignIn();
	// A Codex found in a terminal gives way to its sign-in here: the first job then runs in this window.
	const [changingAi, setChangingAi] = useState(!!start.codexSignIn && ai?.kind === "cli" && !!ai.codex);
	const [borrowing, setBorrowing] = useState(false);
	const [borrowFailed, setBorrowFailed] = useState(false);
	const [needsOpen, setNeedsOpen] = useState(false);
	const [exampleOpen, setExampleOpen] = useState(false);
	const [folder, setFolder] = useState<Folder | null>(null);
	const [sample, setSample] = useState<"none" | "making" | "made" | "failed">("none");
	const [folderError, setFolderError] = useState<Extract<PickedFolder, { ok: false }>["reason"] | null>(null);
	const [ask, setAsk] = useState("");
	const [starting, setStarting] = useState(false);
	const [samplePending, setSamplePending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const folderButton = useRef<HTMLButtonElement>(null);
	const startButton = useRef<HTMLButtonElement>(null);
	const askField = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		setFirstStartOpen(true);
		track("shown");
		return () => setFirstStartOpen(false);
	}, []);

	const codexInTerminal = !!start.codexSignIn && ai?.kind === "cli" && !!ai.codex;
	const connected = !!ai && !changingAi;
	const borrowed = ai?.kind === "dev3" ? ai.borrowed : undefined;
	const minutesLeft = borrowMinutesLeft(borrowed, useNow(30_000));
	const now = !connected ? 1 : !folder ? 2 : 3;
	const missing: TranslationKey | null = !connected ? "firstStart.missingAi" : !folder ? "firstStart.missingFolder" : !ask.trim() ? "firstStart.missingAsk" : null;

	// Start is enabled by the same change, so the focus waits for it.
	useEffect(() => {
		if (sample === "made") (missing ? askField : startButton).current?.focus();
	}, [sample]);

	const connect = (provider: string | null) =>
		signIn.open(null, {
			startWith: provider ? { provider, method: "oauth" } : null,
			onSucceeded: async () => {
				track("ai");
				// "Change" means this subscription from now on. An API key pays only where the user picks it as one.
				if (ai?.kind === "dev3") {
					const { accounts } = await api.request.listHarnessAccounts({});
					const newest = [...accounts].sort((a, b) => b.createdAt - a.createdAt)[0];
					for (const { provider: signedIn, type } of newest?.signIns ?? []) if (isSubscriptionSignIn(signedIn, type)) await api.request.setHarnessProviderAccount({ provider: signedIn, accountId: newest.id });
				}
				await refresh();
				setChangingAi(false);
				(folder ? askField : folderButton).current?.focus();
			},
		});

	/** Codex's sign-in is used from this click on, never before it. */
	async function borrow() {
		setBorrowing(true);
		const done = await api.request.borrowCodexSignIn().then(({ borrowed: ok }) => ok, () => false);
		await refresh();
		setBorrowing(false);
		setBorrowFailed(!done);
		if (!done) return;
		track("ai");
		setChangingAi(false);
		(folder ? askField : folderButton).current?.focus();
	}

	/** dev3's own ChatGPT sign-in, on the very account that borrows Codex's. */
	const replaceBorrowed = () => ai?.kind === "dev3" && signIn.open({ id: ai.accountId, label: "ChatGPT" }, ownChatgptSignIn(refresh));

	async function chooseFolder() {
		const path = await openFolderPicker({ title: t("firstStart.folderTitle"), allowCreateFolder: true });
		if (!path) return;
		const picked = await api.request.inspectPickedFolder({ path }).catch((): PickedFolder => ({ ok: false, reason: "unreadable" }));
		setFolderError(picked.ok ? null : picked.reason);
		if (!picked.ok) return;
		setFolder(picked);
		setSample("none");
		track("folder");
		askField.current?.focus();
	}

	/** Everything but the AI is then filled in, so the next key press can start it. */
	async function takeSample() {
		setSample("making");
		setFolderError(null);
		const made = await api.request.makeSampleFolder({ name: t("firstStart.sampleFolder"), texts: [t("firstStart.sample.alder"), t("firstStart.sample.birch"), t("firstStart.sample.cedar")] }).catch(() => null);
		if (!made?.ok) return setSample("failed");
		setFolder(made);
		setSample("made");
		setAsk((words) => (words.trim() ? words : example("documents")));
		track("sample_files");
	}

	async function begin() {
		if (missing || !folder || starting) return;
		setStarting(true);
		setError(null);
		const result = await api.request.startFirstJob({ path: folder.path, ask, coordinatorTitle: t("firstStart.coordinatorTitle", { folder: folder.name }), work: WORK_EXAMPLES.some((id) => example(id) === ask.trim()) })
			.catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }));
		if (!result.ok) {
			track("start_failed");
			setError(result.error);
			setStarting(false);
			return;
		}
		track("started");
		dispatch({ type: "addProject", project: result.project });
		navigate(taskOpenRoute(result.taskId, result.project.id, getTaskOpenMode(), false));
	}

	const example = (id: (typeof EXAMPLES)[number]) => t(`firstStart.example.${id}.ask`);
	// A click may replace an example, never a word of theirs.
	const examplesShown = !ask.trim() || EXAMPLES.some((id) => example(id) === ask);
	const how = !folder ? null : folder.kind === "repo" ? t("firstStart.ownCopy") : ai?.kind === "cli" ? t("firstStart.cliAsks", { name: ai.name }) : t("firstStart.neverAsks");

	if (exampleOpen) {
		return (
			<div className="h-full overflow-y-auto px-4 py-4 md:px-7 md:py-5" data-help-id="dashboard.first-start">
				<div className="max-w-[52rem] mx-auto"><FinishedExample onBack={() => setExampleOpen(false)} /></div>
			</div>
		);
	}

	return (
		<div className="h-full overflow-y-auto px-4 py-4 md:px-7 md:py-5" data-testid="first-start" data-help-id="dashboard.first-start">
			<div className="max-w-[52rem] mx-auto">
				<h2 className="text-fg text-2xl font-semibold text-balance">{t("firstStart.title")}</h2>
				<p className="text-fg-2 text-sm md:text-base mt-1 mb-4 text-pretty">{t("firstStart.body")}</p>
				<ol className="space-y-2.5">
					<StepBox
						n={1}
						state={connected ? "done" : "now"}
						title={connected ? (ai.kind === "cli" ? ai.name : t("firstStart.connected", { name: aiName(ai) })) : t("firstStart.aiTitle")}
						action={connected ? <button type="button" className={LINK} aria-label={t("firstStart.changeAi")} onClick={() => setChangingAi(true)}>{t("firstStart.change")}</button>
							: ai && !codexInTerminal ? <button type="button" className={LINK} onClick={() => setChangingAi(false)}>{t("firstStart.keepAi", { name: aiName(ai) })}</button> : undefined}
					>
						{connected ? (ai.kind === "cli" ? <p className="text-fg-2 text-sm">{t("firstStart.cliFound")}</p> : borrowed ? (
							<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
								<p className="flex-1 min-w-[14rem] text-fg-2 text-sm text-pretty">{minutesLeft === null ? t("firstStart.codexUsed") : t("harness.borrowedSoon", { minutes: minutesLeft })}</p>
								{minutesLeft === null ? null : <button type="button" className={`${SECONDARY} max-sm:w-full`} onClick={replaceBorrowed}>{t("harness.borrowedSignIn")}</button>}
							</div>
						) : null) : (
							<>
								{start.codexSignIn ? (
									<div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3" data-testid="first-start-codex">
										<p className="flex-1 min-w-[14rem] text-fg text-sm text-pretty">{t("firstStart.codexFound")}</p>
										<button type="button" className={`${PRIMARY} max-sm:w-full`} disabled={borrowing} onClick={() => void borrow()} data-testid="first-start-codex-use">{t("firstStart.codexUse")}</button>
									</div>
								) : null}
								{borrowFailed ? <p role="alert" className="text-danger text-sm mb-2 text-pretty">{t("firstStart.codexGone")}</p> : null}
								<p className="text-fg-2 text-sm text-pretty">{t(start.codexSignIn ? "firstStart.codexOr" : "firstStart.aiBody")}</p>
								<div className="dev3-ui grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2.5">
									<SignInChoiceButton testId="first-start-chatgpt" icon={<SignInProviderMark providerId="openai" />} label="ChatGPT" detail={t("firstStart.chatgptDetail")} onClick={() => connect("openai")} />
									<SignInChoiceButton testId="first-start-claude" icon={<SignInProviderMark providerId="anthropic" />} label="Claude" detail={t("firstStart.claudeDetail")} onClick={() => connect("anthropic")} />
									<SignInChoiceButton testId="first-start-copilot" icon={<SignInProviderMark providerId="github-copilot" />} label="GitHub Copilot" detail={t("firstStart.copilotDetail")} onClick={() => connect("github-copilot")} />
									<SignInChoiceButton testId="first-start-other" icon={<HarnessIcon name="key-round" className="size-4" />} label={t("firstStart.otherAi")} detail={t("firstStart.otherAiDetail")} onClick={() => connect(null)} />
								</div>
								<p className="text-fg-2 text-sm mt-1.5 flex flex-wrap items-center gap-x-2">
									{t("firstStart.noPlan")}
									<button type="button" className={LINK} onClick={() => setNeedsOpen(true)} data-testid="first-start-needs">{t("firstStart.seeNeeds")}</button>
									{codexInTerminal ? <button type="button" className={`${LINK} sm:ml-auto`} onClick={() => setChangingAi(false)}>{t("firstStart.codexTerminal")}</button> : null}
								</p>
							</>
						)}
					</StepBox>
					<StepBox
						n={2}
						state={folder ? "done" : now === 2 ? "now" : "later"}
						title={!folder ? t("firstStart.folderTitle") : folder.kind === "repo" ? folder.name : t.plural("firstStart.folderFiles", folder.fileCount, { folder: folder.name })}
						action={folder ? <button type="button" className={LINK} aria-label={t("firstStart.changeFolder")} onClick={() => void chooseFolder()}>{t("firstStart.change")}</button> : undefined}
					>
						{folder ? (
							<>
								{folder.kind === "folder" && folder.files.length > 0 ? (
									<ul className="flex flex-wrap gap-1.5 mt-1">
										{folder.files.map((file) => <li key={file} className="max-w-full truncate rounded-lg bg-elevated px-2.5 py-1 text-fg-2 text-xs">{file}</li>)}
										{folder.fileCount > folder.files.length ? <li className="px-1 py-1 text-fg-2 text-xs">{t.plural("firstStart.moreFiles", folder.fileCount - folder.files.length)}</li> : null}
									</ul>
								) : null}
								<p className="text-fg-2 text-sm mt-1.5 text-pretty">{sample === "made" ? t("firstStart.sampleMade") : folderLine(t, folder)}</p>
							</>
						) : (
							<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
								<p className="flex-1 min-w-[14rem] text-fg-2 text-sm text-pretty">{t("firstStart.folderBody")}</p>
								<button ref={folderButton} type="button" className={`${now === 2 ? PRIMARY : SECONDARY} max-sm:w-full`} onClick={() => void chooseFolder()} data-testid="first-start-folder">{t("firstStart.chooseFolder")}</button>
								<button type="button" className={`${LINK} max-sm:w-full max-sm:justify-center sm:-ml-1`} disabled={sample === "making"} onClick={() => void takeSample()} data-testid="first-start-sample">{t("firstStart.useSample")}</button>
							</div>
						)}
						{sample === "failed" ? <p role="alert" className="text-danger text-sm mt-1.5 text-pretty">{t("firstStart.sampleFailed")}</p> : null}
						{folderError ? <p role="alert" className="text-danger text-sm mt-1.5 text-pretty">{t(`firstStart.folderError.${folderError}`)}</p> : null}
					</StepBox>
					<StepBox n={3} state={now === 3 ? "now" : "later"} title={t("firstStart.askTitle")}>
						<textarea
							ref={askField}
							value={ask}
							rows={now === 3 ? 3 : 1}
							aria-label={t("firstStart.askTitle")}
							aria-describedby="first-start-hint"
							placeholder={t("firstStart.askPlaceholder")}
							onChange={(event) => setAsk(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
									event.preventDefault();
									void begin();
								}
							}}
							className="block w-full mt-1.5 max-sm:min-h-[4.75rem] resize-none rounded-xl border border-edge bg-base px-3.5 py-2.5 text-fg text-base placeholder:text-fg-muted outline-none focus:border-accent focus:ring-2 focus:ring-accent/25"
							data-testid="first-start-ask"
						/>
						{now === 3 && examplesShown ? (
							<div className="flex flex-wrap items-center gap-1.5 mt-2" role="group" aria-label={t("firstStart.examples")}>
								<span aria-hidden="true" className="text-fg-2 text-xs mr-0.5">{t("firstStart.examples")}</span>
								{EXAMPLES.map((id) => (
									<button key={id} type="button" onClick={() => { setAsk(example(id)); askField.current?.focus(); }} className="rounded-full border border-edge px-3 min-h-[44px] md:min-h-[28px] text-fg-2 text-xs hover:border-edge-active hover:text-fg transition-colors">{t(`firstStart.example.${id}.label`)}</button>
								))}
							</div>
						) : null}
						<div className="flex flex-wrap items-center gap-x-3 gap-y-2 mt-2.5">
							<p id="first-start-hint" className="flex-1 min-w-[12rem] text-fg-2 text-xs text-pretty">{missing ? t(missing) : how}</p>
							<button ref={startButton} type="button" disabled={!!missing || starting} onClick={() => void begin()} data-testid="first-start-begin" className={`${PRIMARY} max-sm:w-full`}>
								{t(starting ? "firstStart.starting" : "firstStart.start")}
								<HarnessIcon name="arrow-right" className="size-4" />
							</button>
						</div>
						{error ? <p role="alert" className="text-danger text-sm mt-2 text-pretty break-words">{t("firstStart.failed")} <span className="streamer-private">{error}</span></p> : null}
					</StepBox>
				</ol>
				<div className="flex flex-wrap items-center gap-x-4 mt-2.5 text-fg-2 text-sm">
					<span>{t("firstStart.code")}</span>
					<button type="button" className={LINK} onClick={() => { track("own_projects"); onAddProjects(); }} data-testid="first-start-projects">{t("firstStart.addProjects")}</button>
					{/* Without an AI its first task would only stop on a sign-in. */}
					{ai ? <button type="button" className={LINK} disabled={samplePending} onClick={() => { track("sample_code"); setSamplePending(true); void onSampleCode().finally(() => setSamplePending(false)); }}>{t("firstStart.sampleCode")}</button> : null}
					<button type="button" className={`${LINK} md:ml-auto`} onClick={() => { track("skipped"); onSkip(); }} data-testid="first-start-skip">{t("firstStart.skip")}</button>
				</div>
				<p role="status" className="sr-only">{connected ? t("firstStart.connected", { name: aiName(ai) }) : ""} {folder ? folder.name : ""}</p>
			</div>
			{signIn.modal}
			{needsOpen ? <AiNeedsDialog onClose={() => setNeedsOpen(false)} onExample={() => { track("example"); setNeedsOpen(false); setExampleOpen(true); }} /> : null}
		</div>
	);
}
