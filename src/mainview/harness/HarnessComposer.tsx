import { type RefObject, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { HarnessAccountStatus, HarnessComposerState, HarnessModelOption, HarnessModelRef } from "../../shared/harness-conversation";
import { useT, type TranslationKey } from "../i18n";
import { api } from "../rpc";
import type { Route } from "../state";
import { isTouchPrimary } from "../utils/platform";
import HarnessModelMenu from "./HarnessModelMenu";
import type { HarnessTurnEnd } from "./useHarnessConversation";

const NO_ACCOUNT_MESSAGE = {
	none: "harness.noAccount",
	"signed-out": "harness.accountSignedOut",
	removed: "harness.accountGone",
	"not-harness": "harness.accountNotHarness",
	ready: "harness.accountSignedOut",
} as const satisfies Record<HarnessAccountStatus | "none", TranslationKey>;

/** Drafts outlive switching tasks, never the app. */
const drafts = new Map<string, string>();
/** The message this window last sent per task, until its turn shows whether the prompt reached the model. */
const sent = new Map<string, { text: string; runId: string | null }>();

/** Tests only: what the composer remembers lives for the app, so each test starts without it. */
export function _resetComposerMemory(): void {
	drafts.clear();
	sent.clear();
}
/** Models per account as last listed: shown at once, refreshed each time the list opens. */
const modelCache = new Map<string, HarnessModelOption[]>();

const MAX_INPUT_HEIGHT_PX = 200;
/** Touch and narrow screens get a 44px target (bible §12), in px: the app scales rem down on a phone. */
const TOUCH_TARGET = "max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";

interface HarnessComposerProps {
	projectId: string;
	taskId: string;
	composer: HarnessComposerState;
	runningRunId: string | null;
	/** A newer dev3 continued the conversation: this one would refuse the turn, so nothing can be sent. */
	newerVersion?: boolean;
	/** The agent's last turn ended on a question: what the user writes next answers it. */
	questionPending?: boolean;
	/** The agent's parked calls wait: a message sent now declines them (H4b-2a). */
	approvalPending?: boolean;
	/** How the last turn ended: one that never sent its prompt gives this window's message back. */
	lastEnd?: HarnessTurnEnd | null;
	/** The task is hibernated: the composer offers Wake instead of sending. */
	hibernated?: boolean;
	onWake?: () => Promise<void>;
	/** A model for the next turns (null: the account's default); the account is fixed per variant. */
	onModel: (model: HarnessModelRef | null) => Promise<void>;
	navigate: (route: Route) => void;
	/** The message box, for the view to focus (an ask_user question answered in the user's own words). */
	inputRef?: RefObject<HTMLTextAreaElement | null>;
}

function HarnessComposer({ projectId, taskId, composer, runningRunId, newerVersion = false, questionPending = false, approvalPending = false, lastEnd = null, hibernated = false, onWake, onModel, navigate, inputRef: givenInputRef }: HarnessComposerProps) {
	const t = useT();
	const [text, setText] = useState(() => drafts.get(taskId) ?? "");
	const [sending, setSending] = useState(false);
	const [sentRunId, setSentRunId] = useState<string | null>(null);
	const [waking, setWaking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [models, setModels] = useState<HarnessModelOption[] | null>(null);
	const [modelsFailed, setModelsFailed] = useState(false);
	const ownInputRef = useRef<HTMLTextAreaElement>(null);
	const inputRef = givenInputRef ?? ownInputRef;
	const { choice, account } = composer;
	const running = runningRunId !== null;

	useEffect(() => {
		setText(drafts.get(taskId) ?? "");
		setError(null);
	}, [taskId]);

	useEffect(() => {
		setModels(choice ? (modelCache.get(choice.accountId) ?? null) : null);
		setModelsFailed(false);
	}, [choice?.accountId]);

	useLayoutEffect(() => {
		const input = inputRef.current;
		if (!input) return;
		input.style.height = "auto";
		input.style.height = `${Math.min(input.scrollHeight, MAX_INPUT_HEIGHT_PX)}px`;
	}, [text]);

	const updateText = (value: string) => {
		setText(value);
		drafts.set(taskId, value);
		if (error) setError(null);
	};

	// The end and the send's answer race over the wire: whichever lands second restores.
	useEffect(() => {
		const mine = sent.get(taskId);
		if (!lastEnd || !mine?.runId || mine.runId !== lastEnd.runId) return;
		sent.delete(taskId);
		if (!lastEnd.notRun) return;
		const typed = drafts.get(taskId) ?? "";
		updateText(typed.trim() ? `${mine.text}\n\n${typed}` : mine.text);
	}, [lastEnd, sentRunId, taskId]);

	const loadModels = () => {
		if (!choice) return;
		const accountId = choice.accountId;
		api.request.listHarnessModels({ accountId }).then(
			(list) => {
				modelCache.set(accountId, list);
				setModels(list);
				setModelsFailed(false);
			},
			() => setModelsFailed(true),
		);
	};

	const chooseModel = (model: HarnessModelRef | null) => {
		onModel(model).catch((err) => setError(t("harness.modelChangeFailed", { error: String((err as Error)?.message ?? err) })));
	};

	const writable = !!choice && !newerVersion && !hibernated;

	const wake = async () => {
		if (!onWake || waking) return;
		setWaking(true);
		setError(null);
		try {
			await onWake();
		} catch (err) {
			setError(t("harness.wakeFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			setWaking(false);
		}
	};
	const canSend = writable && !running && !sending && text.trim().length > 0;

	const send = async () => {
		if (!canSend) return;
		setSending(true);
		setError(null);
		sent.set(taskId, { text, runId: null });
		try {
			const { runId } = await api.request.sendHarnessMessage({ projectId, taskId, text });
			updateText("");
			const mine = sent.get(taskId);
			if (mine?.text === text) mine.runId = runId;
			setSentRunId(runId);
		} catch (err) {
			sent.delete(taskId);
			// The draft stays: a refused message is not lost.
			setError(t("harness.sendFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			setSending(false);
			inputRef.current?.focus();
		}
	};

	const stop = () => {
		api.request.abortHarnessTurn({ projectId, taskId }).catch((err) => setError(String((err as Error)?.message ?? err)));
	};

	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
		const explicit = e.metaKey || e.ctrlKey;
		// On a phone Enter is a newline; Send sends. Elsewhere Shift+Enter is the newline.
		if (explicit || (!e.shiftKey && !isTouchPrimary())) {
			e.preventDefault();
			void send();
		}
	};

	return (
		<div className="dev3-ui border-t border-edge bg-base px-3 pb-3 pt-2" data-testid="harness-composer">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
				{newerVersion && (
					<p className="text-xs text-fg-2 text-pretty" data-testid="harness-newer-version">
						{t("harness.newerVersion")}
					</p>
				)}
				{hibernated && (
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-2" data-testid="harness-hibernated">
						<span className="text-pretty">{t("harness.hibernated")}</span>
						{onWake && (
							<button
								type="button"
								disabled={waking}
								className="px-2.5 py-1 text-xs"
								onClick={() => void wake()}
							>
								{t("harness.wake")}
							</button>
						)}
					</div>
				)}
				{!choice && !hibernated && (
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-2" data-testid="harness-no-account">
						<span>{t(NO_ACCOUNT_MESSAGE[account?.status ?? "none"])}</span>
						{/* Settings can sign an account in, never bring a removed or foreign one back to this task. */}
						{(!account || account.status === "signed-out") && (
							<button
								type="button"
								className="px-2.5 py-1 text-xs"
								onClick={() => navigate({ screen: "settings", section: "accounts" })}
							>
								{t("harness.openAccounts")}
							</button>
						)}
					</div>
				)}
				<div className="flex items-end gap-2">
					<textarea
						ref={inputRef}
						rows={1}
						value={text}
						disabled={!writable}
						onChange={(e) => updateText(e.target.value)}
						onKeyDown={onKeyDown}
						aria-label={t("harness.composerLabel")}
						aria-describedby={error ? "harness-send-error" : undefined}
						placeholder={t(questionPending ? "harness.answerPlaceholder" : approvalPending ? "harness.approvalPlaceholder" : "harness.composerPlaceholder")}
						className="min-h-[2.5rem] flex-1 resize-none text-base sm:text-sm"
						data-testid="harness-composer-input"
					/>
					{running ? (
						<button
							type="button"
							onClick={stop}
							className={`flex h-10 shrink-0 items-center gap-1.5 text-sm ${TOUCH_TARGET}`}
							data-testid="harness-stop"
						>
							<span aria-hidden className="h-2.5 w-2.5 rounded-[2px] bg-fg-2" />
							{t("harness.stop")}
						</button>
					) : (
						<button
							type="button"
							onClick={() => void send()}
							disabled={!canSend}
							className={`primary h-10 shrink-0 text-sm ${TOUCH_TARGET}`}
							data-testid="harness-send"
						>
							{t("harness.send")}
						</button>
					)}
				</div>
				{account && (
					<div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
						{account.label !== null && (
							<span className="flex min-w-0 items-center gap-1.5 text-fg-muted" data-testid="harness-account">
								{t("harness.account")}
								<span className="streamer-private truncate text-fg-2">
									{account.label}
									{account.email && account.email !== account.label && <span className="text-fg-muted"> · {account.email}</span>}
								</span>
							</span>
						)}
						{choice && (
							<div className="min-w-0 max-w-[18rem]">
								<HarnessModelMenu
									model={choice.model}
									models={models}
									failed={modelsFailed}
									triggerClassName={TOUCH_TARGET}
									onOpen={loadModels}
									onChange={chooseModel}
								/>
							</div>
						)}
					</div>
				)}
				{error && (
					<p id="harness-send-error" role="status" className="text-xs text-danger" data-testid="harness-send-error">
						{error}
					</p>
				)}
			</div>
		</div>
	);
}

export default HarnessComposer;
