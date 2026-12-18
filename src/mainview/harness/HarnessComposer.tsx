import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { HarnessAccountStatus, HarnessComposerState, HarnessModelOption, HarnessModelRef, HarnessUsage } from "../../shared/harness-conversation";
import type { AgentSkillInfo } from "../../shared/types";
import { useT, type TranslationKey } from "../i18n";
import { api } from "../rpc";
import type { Route } from "../state";
import { isTouchPrimary } from "../utils/platform";
import { composerSuggestions, formatTokens, formatUsd, matchModel, parseComposerCommand, suggestionQuery, type ComposerSuggestion } from "./composer-commands";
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
	modelCache.clear();
	skillList = null;
}
/** Models per account as last listed: shown at once, refreshed each time the list opens. */
const modelCache = new Map<string, HarnessModelOption[]>();
/** The skills a turn loads, listed once per app: they change only when the user installs one. */
let skillList: Promise<AgentSkillInfo[]> | null = null;
function harnessSkills(): Promise<AgentSkillInfo[]> {
	skillList ??= Promise.resolve().then(() => api.request.listHarnessSkills({})).catch(() => {
		skillList = null;
		return [];
	});
	return skillList;
}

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
	const [usage, setUsage] = useState<HarnessUsage | null>(null);
	const [skills, setSkills] = useState<AgentSkillInfo[]>([]);
	const [caret, setCaret] = useState(0);
	const [activeIndex, setActiveIndex] = useState(0);
	const [dismissedAt, setDismissedAt] = useState<string | null>(null);
	const [modelMenuSignal, setModelMenuSignal] = useState(0);
	const listId = useId();
	const ownInputRef = useRef<HTMLTextAreaElement>(null);
	const inputRef = givenInputRef ?? ownInputRef;
	const { choice, account } = composer;
	const running = runningRunId !== null;

	useEffect(() => {
		setText(drafts.get(taskId) ?? "");
		setError(null);
		setUsage(null);
	}, [taskId]);

	useEffect(() => {
		let live = true;
		void harnessSkills().then((list) => live && setSkills(list));
		return () => {
			live = false;
		};
	}, []);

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

	// An open usage notice follows the conversation: each turn's end reads it again.
	const showingUsage = usage !== null;
	useEffect(() => {
		if (!showingUsage || !lastEnd) return;
		let current = true;
		api.request.getHarnessUsage({ projectId, taskId }).then(
			(next) => current && setUsage(next),
			() => {},
		);
		return () => {
			current = false;
		};
	}, [lastEnd]);

	const loadModels = (): Promise<HarnessModelOption[] | null> => {
		if (!choice) return Promise.resolve(null);
		const accountId = choice.accountId;
		return api.request.listHarnessModels({ accountId }).then(
			(list) => {
				modelCache.set(accountId, list);
				setModels(list);
				setModelsFailed(false);
				return list;
			},
			() => {
				setModelsFailed(true);
				return null;
			},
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
	const command = parseComposerCommand(text);
	// Reading usage or picking a model touches no turn, so they work while one runs.
	const canRun = command !== null && writable && !sending && (command.name !== "compact" || !running);

	const query = writable ? suggestionQuery(text, caret) : null;
	const suggestions = query !== null && dismissedAt !== text ? composerSuggestions(query, skills) : [];
	const suggesting = suggestions.length > 0;
	const active = Math.min(activeIndex, suggestions.length - 1);

	useEffect(() => {
		if (suggesting) document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
	}, [suggesting, active, listId]);

	const accept = (suggestion: ComposerSuggestion) => {
		const input = inputRef.current;
		const rest = text.slice(input?.selectionStart ?? text.length);
		const next = suggestion.insert + rest.replace(/^\S*/, "");
		updateText(next);
		setActiveIndex(0);
		requestAnimationFrame(() => {
			if (!input) return;
			input.focus();
			input.setSelectionRange(suggestion.insert.length, suggestion.insert.length);
			setCaret(suggestion.insert.length);
		});
	};

	const runCommand = async (name: "compact" | "usage" | "model", args: string) => {
		setSending(true);
		setError(null);
		try {
			if (name === "compact") {
				try {
					await api.request.compactHarnessConversation({ projectId, taskId, instructions: args });
					updateText("");
				} catch (err) {
					setError(t("harness.compactFailed", { error: String((err as Error)?.message ?? err) }));
				}
			} else if (name === "usage") {
				try {
					setUsage(await api.request.getHarnessUsage({ projectId, taskId }));
					updateText("");
					// The context window comes with the model list.
					if (!models) void loadModels();
				} catch (err) {
					setError(t("harness.usageFailed", { error: String((err as Error)?.message ?? err) }));
				}
			} else if (!args) {
				updateText("");
				setModelMenuSignal((signal) => signal + 1);
			} else {
				const list = (await loadModels()) ?? models ?? [];
				const match = matchModel(list, args);
				if (match === "none") setError(t("harness.modelNoMatch", { query: args }));
				else if (match === "many") {
					setError(t("harness.modelManyMatch", { query: args }));
					setModelMenuSignal((signal) => signal + 1);
				} else {
					updateText("");
					chooseModel(match);
				}
			}
		} finally {
			setSending(false);
		}
	};

	const send = async () => {
		if (command) {
			if (canRun) await runCommand(command.name, command.args);
			return;
		}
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
		if (suggesting && !e.nativeEvent.isComposing) {
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				const step = e.key === "ArrowDown" ? 1 : -1;
				setActiveIndex((active + step + suggestions.length) % suggestions.length);
				return;
			}
			if (e.key === "Tab" || (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey)) {
				const chosen = suggestions[active];
				// A command typed in full runs on Enter instead of being offered again.
				if (!(e.key === "Enter" && chosen.insert.trim() === text.trim() && command)) {
					e.preventDefault();
					accept(chosen);
					return;
				}
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setDismissedAt(text);
				return;
			}
		}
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
				{usage && <UsageNotice usage={usage} models={models} onDismiss={() => setUsage(null)} />}
				<div className="flex items-end gap-2">
					<div className="relative flex min-w-0 flex-1">
						{suggesting && (
							<div
								id={listId}
								role="listbox"
								aria-label={t("harness.suggestions")}
								data-open=""
								className="popover"
								style={{ position: "absolute", bottom: "calc(100% + 4px)", left: 0, right: 0, maxWidth: "none", maxHeight: "16rem" }}
								data-testid="harness-suggestions"
							>
								{suggestions.map((suggestion, index) => (
									<button
										key={suggestion.key}
										id={`${listId}-${index}`}
										type="button"
										role="option"
										tabIndex={-1}
										aria-selected={index === active}
										className={index === active ? "!bg-accent/15" : undefined}
										onMouseEnter={() => setActiveIndex(index)}
										// Keeps the caret in the message box.
										onMouseDown={(e) => e.preventDefault()}
										onClick={() => accept(suggestion)}
									>
										<span className="shrink-0 font-medium">{suggestion.label}</span>
										<span className="truncate text-xs text-fg-muted">{typeof suggestion.description === "string" ? suggestion.description : t(suggestion.description.key)}</span>
									</button>
								))}
							</div>
						)}
						<textarea
							ref={inputRef}
							rows={1}
							value={text}
							disabled={!writable}
							onChange={(e) => {
								updateText(e.target.value);
								setCaret(e.target.selectionStart);
							}}
							onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
							onKeyDown={onKeyDown}
							aria-label={t("harness.composerLabel")}
							aria-describedby={error ? "harness-send-error" : undefined}
							aria-autocomplete="list"
							aria-controls={suggesting ? listId : undefined}
							aria-activedescendant={suggesting ? `${listId}-${active}` : undefined}
							placeholder={t(questionPending ? "harness.answerPlaceholder" : approvalPending ? "harness.approvalPlaceholder" : "harness.composerPlaceholder")}
							className="min-h-[2.5rem] flex-1 resize-none text-base sm:text-sm"
							data-testid="harness-composer-input"
						/>
					</div>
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
							disabled={!canSend && !canRun}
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
									onOpen={() => void loadModels()}
									onChange={chooseModel}
									openSignal={modelMenuSignal}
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

/** What `/usage` read, until dismissed: tokens, the context against the model's window, and cost. */
function UsageNotice({ usage, models, onDismiss }: { usage: HarnessUsage; models: HarnessModelOption[] | null; onDismiss: () => void }) {
	const t = useT();
	const contextWindow = usage.model ? models?.find((model) => model.provider === usage.model?.provider && model.id === usage.model?.id)?.contextWindow : undefined;
	const lines: string[] = [];
	if (usage.replies === 0) lines.push(t("harness.usageNone"));
	else {
		const { input, output, cacheRead } = usage.tokens;
		lines.push(t("harness.usageTokens", { input: formatTokens(input), output: formatTokens(output), cacheRead: formatTokens(cacheRead) }));
		if (usage.contextTokens === null) lines.push(t("harness.usageContextUnknown"));
		else if (contextWindow) lines.push(t("harness.usageContext", { used: formatTokens(usage.contextTokens), window: formatTokens(contextWindow), percent: String(Math.round((usage.contextTokens / contextWindow) * 100)) }));
		else lines.push(t("harness.usageContextUsed", { used: formatTokens(usage.contextTokens) }));
		if (usage.costUsd !== null) lines.push(t(usage.subscription ? "harness.usageCostPartial" : "harness.usageCost", { cost: formatUsd(usage.costUsd) }));
		else if (usage.subscription) lines.push(t("harness.usageSubscription"));
	}
	return (
		<section aria-label={t("harness.usageHeading")} className="flex items-start gap-3 rounded-lg border border-edge bg-raised px-3 py-2 text-xs" data-testid="harness-usage">
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<h3 className="font-medium text-fg">{t("harness.usageHeading")}</h3>
				{lines.map((line) => (
					<p key={line} className="tabular-nums text-fg-2">
						{line}
					</p>
				))}
			</div>
			<button type="button" className="ghost px-2 py-0.5 text-xs" onClick={onDismiss} data-testid="harness-usage-dismiss">
				{t("harness.dismiss")}
			</button>
		</section>
	);
}

export default HarnessComposer;
