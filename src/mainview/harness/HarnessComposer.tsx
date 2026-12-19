import { type ClipboardEvent, type DragEvent, type MutableRefObject, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { HARNESS_PROMPT_IMAGE_TYPES, type HarnessAccountStatus, type HarnessComposerState, type HarnessMessageImage, type HarnessModelOption, type HarnessModelRef, type HarnessThinkingLevel, type HarnessUsage } from "../../shared/harness-conversation";
import type { AgentSkillInfo } from "../../shared/types";
import { useT, type TranslationKey } from "../i18n";
import { api } from "../rpc";
import type { Route } from "../state";
import { isTouchPrimary } from "../utils/platform";
import { matchesShortcut } from "../keymap";
import { type ComposerCommandName, composerSuggestions, matchModel, matchThinkingLevel, parseComposerCommand, suggestionQuery, type ComposerSuggestion } from "./composer-commands";
import { TOUCH_TARGET } from "./touch-target";
import HarnessSettingsChip, { type SettingsChipOpen } from "./HarnessSettingsChip";
import type { HarnessTurnEnd } from "./useHarnessConversation";
import { hasFiles, type ImageRefusal, filesOf, readImageFiles, rememberSentImages, type TrayImage, trayFromMessage } from "./composer-images";
import { ImageTray } from "./ImageTray";

const NO_ACCOUNT_MESSAGE = {
	none: "harness.noAccount",
	"signed-out": "harness.accountSignedOut",
	removed: "harness.accountGone",
	"not-harness": "harness.accountNotHarness",
	ready: "harness.accountSignedOut",
} as const satisfies Record<HarnessAccountStatus | "none", TranslationKey>;

/** Drafts outlive switching tasks, never the app. */
const drafts = new Map<string, string>();
/** Attached images wait with the draft, the oldest tasks' dropped past a size bound (review 2693 W3). */
const imageDrafts = new Map<string, TrayImage[]>();
export const MAX_DRAFT_IMAGE_BYTES = 32 * 1024 * 1024;
export function rememberImageDraft(taskId: string, images: TrayImage[]): void {
	imageDrafts.delete(taskId);
	if (images.length === 0) return;
	imageDrafts.set(taskId, images);
	let total = [...imageDrafts.values()].reduce((sum, list) => sum + list.reduce((bytes, image) => bytes + image.bytes, 0), 0);
	for (const [key, list] of imageDrafts) {
		if (total <= MAX_DRAFT_IMAGE_BYTES || key === taskId) break;
		imageDrafts.delete(key);
		total -= list.reduce((bytes, image) => bytes + image.bytes, 0);
	}
}
/** Tests only: whether a task's draft still holds images. */
export function _hasImageDraft(taskId: string): boolean {
	return imageDrafts.has(taskId);
}
/** The message this window last sent per task, until its turn shows whether the prompt reached the model. */
const sent = new Map<string, { text: string; images: TrayImage[]; runId: string | null }>();

/** Tests only: what the composer remembers lives for the app, so each test starts without it. */
export function _resetComposerMemory(): void {
	drafts.clear();
	imageDrafts.clear();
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

/** The user's newest message, being edited in the composer (H8 item 8). */
export interface HarnessEdit {
	entryId: string;
	text: string;
	images?: HarnessMessageImage[];
}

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
	/** An effort for the next turns (null: the account's default). */
	onThinkingLevel: (level: HarnessThinkingLevel | null) => Promise<void>;
	navigate: (route: Route) => void;
	/** The message box, for the view to focus (an ask_user question answered in the user's own words). */
	inputRef?: RefObject<HTMLTextAreaElement | null>;
	/** The message being edited: Send replaces it, Cancel or Escape gives the draft back. */
	editing?: HarnessEdit | null;
	/** Edit the newest message (↑ in an empty box); absent while it cannot be edited. */
	onEditLast?: () => void;
	onEditEnd?: () => void;
	/** Set by the composer: images dropped anywhere on the conversation land in its tray. */
	dropRef?: MutableRefObject<((files: File[]) => void) | null>;
}

function HarnessComposer({ projectId, taskId, composer, runningRunId, newerVersion = false, questionPending = false, approvalPending = false, lastEnd = null, hibernated = false, onWake, onModel, onThinkingLevel, navigate, inputRef: givenInputRef, editing = null, onEditLast, onEditEnd, dropRef }: HarnessComposerProps) {
	const t = useT();
	const [text, setText] = useState(() => drafts.get(taskId) ?? "");
	const [images, setImages] = useState<TrayImage[]>(() => imageDrafts.get(taskId) ?? []);
	const imagesRef = useRef(images);
	imagesRef.current = images;
	const [refused, setRefused] = useState<ImageRefusal[]>([]);
	const [dragging, setDragging] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);
	const [sending, setSending] = useState(false);
	const [loadingImages, setLoadingImages] = useState(false);
	const [sentRunId, setSentRunId] = useState<string | null>(null);
	const [waking, setWaking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [models, setModels] = useState<HarnessModelOption[] | null>(null);
	const [modelsFailed, setModelsFailed] = useState(false);
	const [usage, setUsage] = useState<HarnessUsage | null>(null);
	const [usageError, setUsageError] = useState<string | null>(null);
	const [skills, setSkills] = useState<AgentSkillInfo[]>([]);
	const [caret, setCaret] = useState(0);
	const [activeIndex, setActiveIndex] = useState(0);
	const [dismissedAt, setDismissedAt] = useState<string | null>(null);
	const [chipOpen, setChipOpen] = useState<SettingsChipOpen | null>(null);
	const openChip = (view: SettingsChipOpen["view"], focus?: SettingsChipOpen["focus"]) => setChipOpen((current) => ({ view, focus, n: (current?.n ?? 0) + 1 }));
	const listId = useId();
	const ownInputRef = useRef<HTMLTextAreaElement>(null);
	const inputRef = givenInputRef ?? ownInputRef;
	const { choice, account } = composer;
	const running = runningRunId !== null;

	useEffect(() => {
		setText(drafts.get(taskId) ?? "");
		setImages(imageDrafts.get(taskId) ?? []);
		setRefused([]);
		setError(null);
		setUsage(null);
	}, [taskId]);

	// Editing borrows the box: the draft waits and comes back when the edit is sent or cancelled.
	const stash = useRef<string | null>(null);
	const stashedImages = useRef<TrayImage[] | null>(null);
	const original = useRef("");
	const endedHere = useRef(false);
	const endEdit = () => {
		endedHere.current = true;
		onEditEnd?.();
	};
	useEffect(() => {
		if (editing) {
			stash.current ??= drafts.get(taskId) ?? "";
			stashedImages.current ??= imageDrafts.get(taskId) ?? [];
			original.current = editing.text;
			endedHere.current = false;
			setText(editing.text);
			updateImages([]);
			setRefused([]);
			setError(null);
			const entryId = editing.entryId;
			if (editing.images?.length) {
				// Send waits for them: an edit sent before they land would drop them (review 2693 N5).
				setLoadingImages(true);
				void trayFromMessage(projectId, taskId, entryId, editing.images).then(({ images: loaded, lost }) => {
					if (editingId.current !== entryId) return;
					setLoadingImages(false);
					updateImages([...loaded, ...imagesRef.current]);
					if (lost > 0) setRefused(["gone"]);
				});
			}
			requestAnimationFrame(() => {
				const input = inputRef.current;
				input?.focus();
				input?.setSelectionRange(editing.text.length, editing.text.length);
			});
		} else if (stash.current !== null) {
			// An edit ended from outside (a turn started) keeps its typed text, merged like a not-run send.
			const kept = !endedHere.current && text.trim() && text !== original.current;
			const restored = kept && stash.current.trim() ? `${text}\n\n${stash.current}` : kept ? text : stash.current;
			setText(restored);
			drafts.set(taskId, restored);
			stash.current = null;
			setImages(stashedImages.current ?? []);
			setRefused([]);
			setLoadingImages(false);
			stashedImages.current = null;
		}
	}, [editing?.entryId]);
	const editingId = useRef<string | null>(null);
	editingId.current = editing?.entryId ?? null;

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

	const updateImages = (next: TrayImage[]) => {
		setImages(next);
		imagesRef.current = next;
		if (!editing) rememberImageDraft(taskId, next);
	};
	const attach = async (files: File[]) => {
		if (files.length === 0) return;
		const { images: added, refused: why } = await readImageFiles(imagesRef.current, files);
		updateImages([...imagesRef.current, ...added]);
		setRefused(why);
	};
	const removeImage = (key: string) => {
		updateImages(imagesRef.current.filter((image) => image.key !== key));
		setRefused([]);
	};
	const attachable = !!choice && !newerVersion && !hibernated;
	useEffect(() => {
		if (!dropRef) return;
		dropRef.current = attachable ? (files) => void attach(files) : null;
		return () => {
			dropRef.current = null;
		};
	});

	const updateText = (value: string) => {
		setText(value);
		// An edit's text is not the draft: the draft is what comes back afterwards.
		if (!editing) drafts.set(taskId, value);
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
		if (mine.images.length) updateImages([...mine.images, ...(imageDrafts.get(taskId) ?? [])]);
	}, [lastEnd, sentRunId, taskId]);

	// The chip shows how full the context is: read when the task opens and again at each turn's end.
	const readUsage = (current = () => true) =>
		api.request.getHarnessUsage({ projectId, taskId }).then(
			(next) => {
				if (!current()) return;
				setUsage(next);
				setUsageError(null);
			},
			(err) => current() && setUsageError(String((err as Error)?.message ?? err)),
		);
	useEffect(() => {
		if (!choice) return;
		let current = true;
		void readUsage(() => current);
		return () => {
			current = false;
		};
	}, [taskId, lastEnd, choice?.accountId]);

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
	const chooseThinkingLevel = (level: HarnessThinkingLevel | null) => {
		onThinkingLevel(level).catch((err) => setError(t("harness.effortChangeFailed", { error: String((err as Error)?.message ?? err) })));
	};
	// The chip needs the model's name, window and effort levels: listed once per account, then on each open.
	useEffect(() => {
		if (choice && !modelCache.has(choice.accountId)) void loadModels();
	}, [choice?.accountId]);
	const openedChip = () => {
		void loadModels();
		void readUsage();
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
	const canSend = writable && !running && !sending && !loadingImages && (text.trim().length > 0 || images.length > 0);
	// An edit is a message, and so is anything with images: `/compact` and the other commands are not offered in its place.
	const command = editing || images.length > 0 ? null : parseComposerCommand(text);
	const chosenModel = choice?.model ? models?.find((model) => model.provider === choice.model?.provider && model.id === choice.model?.id) : models?.[0];
	const blindModel = chosenModel && !chosenModel.images ? chosenModel.name : null;
	const payload = () => (images.length ? { images: images.map(({ data, mimeType }) => ({ data, mimeType })) } : {});
	// Reading usage or picking a model or effort touches no turn, so they work while one runs.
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

	const runCommand = async (name: ComposerCommandName, args: string) => {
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
				updateText("");
				openChip("main", "usage");
			} else if (name === "thinking") {
				const level = args ? matchThinkingLevel(args) : undefined;
				if (level === "none") setError(t("harness.effortNoMatch", { query: args }));
				else {
					updateText("");
					if (level === undefined) openChip("main", "effort");
					else chooseThinkingLevel(level);
				}
			} else if (!args) {
				updateText("");
				openChip("model");
			} else {
				const list = (await loadModels()) ?? models ?? [];
				const match = matchModel(list, args);
				if (match === "none") setError(t("harness.modelNoMatch", { query: args }));
				else if (match === "many") {
					setError(t("harness.modelManyMatch", { query: args }));
					openChip("model");
				} else {
					updateText("");
					chooseModel(match);
				}
			}
		} finally {
			setSending(false);
		}
	};

	const sendEdit = async (edit: HarnessEdit) => {
		setSending(true);
		setError(null);
		sent.set(taskId, { text, images, runId: null });
		// Its own turn may start before the answer lands: that end is a send, not an interruption.
		endedHere.current = true;
		try {
			const { runId } = await api.request.editHarnessMessage({ projectId, taskId, entryId: edit.entryId, text, ...payload() });
			rememberSentImages(taskId, runId, images);
			const mine = sent.get(taskId);
			if (mine?.text === text) mine.runId = runId;
			setSentRunId(runId);
			endEdit();
		} catch (err) {
			sent.delete(taskId);
			endedHere.current = false;
			// Still editing: the edited text is not lost.
			setError(t("harness.editFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			setSending(false);
			inputRef.current?.focus();
		}
	};

	const send = async () => {
		if (editing) {
			if (canSend) await sendEdit(editing);
			return;
		}
		if (command) {
			if (canRun) await runCommand(command.name, command.args);
			return;
		}
		if (!canSend) return;
		setSending(true);
		setError(null);
		sent.set(taskId, { text, images, runId: null });
		try {
			const { runId } = await api.request.sendHarnessMessage({ projectId, taskId, text, ...payload() });
			rememberSentImages(taskId, runId, images);
			updateText("");
			updateImages([]);
			setRefused([]);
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
		if (editing && e.key === "Escape" && !e.nativeEvent.isComposing) {
			e.preventDefault();
			endEdit();
			return;
		}
		// typing: false — this box is the field; its own bare ↑ is meant for it, not left to typing.
		if (!editing && onEditLast && text === "" && !e.nativeEvent.isComposing && matchesShortcut(e.nativeEvent, "harness-edit-last", { typing: false })) {
			e.preventDefault();
			onEditLast();
			return;
		}
		if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
		const explicit = e.metaKey || e.ctrlKey;
		// On a phone Enter is a newline; Send sends. Elsewhere Shift+Enter is the newline.
		if (explicit || (!e.shiftKey && !isTouchPrimary())) {
			e.preventDefault();
			void send();
		}
	};

	const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
		const files = filesOf(e.clipboardData?.files);
		if (files.length === 0 || !attachable) return;
		// A page's caption still pastes; a copied file's own name is not text the user meant (review 2693 N6).
		const pasted = e.clipboardData.types.includes("text/plain") ? e.clipboardData.getData("text/plain").trim() : "";
		const names = new Set(files.map((file) => file.name));
		if (!pasted || pasted.split(/\r?\n/).every((line) => names.has(line.trim()))) e.preventDefault();
		void attach(files);
	};
	// Its own drop: never the worktree upload the terminal does, and never the browser opening the file.
	const onDragOver = (e: DragEvent<HTMLDivElement>) => {
		if (!hasFiles(e.dataTransfer)) return;
		e.preventDefault();
		e.stopPropagation();
		if (attachable) setDragging(true);
	};
	const onDrop = (e: DragEvent<HTMLDivElement>) => {
		if (!hasFiles(e.dataTransfer)) return;
		e.preventDefault();
		e.stopPropagation();
		setDragging(false);
		if (attachable) void attach(filesOf(e.dataTransfer.files));
	};

	return (
		<div
			className="dev3-ui border-t border-edge bg-base px-3 pb-3 pt-2"
			data-testid="harness-composer"
			onDragOver={onDragOver}
			onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false)}
			onDrop={onDrop}
		>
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
				{editing && (
					<div className="flex items-center gap-2 text-xs text-fg-2" data-testid="harness-editing">
						<span id="harness-editing-note" className="min-w-0 flex-1 text-pretty">{t("harness.editing")}</span>
						<button type="button" onClick={endEdit} className={`ghost shrink-0 px-2 py-1 text-xs ${TOUCH_TARGET}`} data-testid="harness-edit-cancel">
							{t("harness.editCancel")}
						</button>
					</div>
				)}
				<ImageTray images={images} refused={refused} blindModel={blindModel} onRemove={removeImage} />
				<div className="flex items-end gap-2">
					<div className={`relative flex min-w-0 flex-1 rounded-lg ${dragging ? "ring-2 ring-accent/60" : ""}`} data-testid="harness-composer-box" data-dragging={dragging || undefined}>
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
										onMouseMove={() => setActiveIndex(index)}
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
							onPaste={onPaste}
							aria-label={t("harness.composerLabel")}
							aria-describedby={[editing ? "harness-editing-note" : "", error ? "harness-send-error" : ""].filter(Boolean).join(" ") || undefined}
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
				{choice ? (
					<div className="flex min-w-0 items-center gap-1 text-xs">
						<button
							type="button"
							disabled={!attachable}
							onClick={() => fileInput.current?.click()}
							aria-label={t("harness.attachImages")}
							title={t("harness.attachImages")}
							className={`ghost flex shrink-0 items-center justify-center rounded-md p-1.5 text-fg-2 hover:text-fg ${TOUCH_TARGET}`}
							data-testid="harness-attach"
						>
							<svg viewBox="0 0 16 16" aria-hidden="true" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
								<path d="M13.5 7.5l-5.3 5.3a3.2 3.2 0 0 1-4.5-4.5l5.6-5.6a2.1 2.1 0 0 1 3 3l-5.6 5.6a1.1 1.1 0 0 1-1.5-1.5l5.1-5.1" />
							</svg>
						</button>
						<input
							ref={fileInput}
							type="file"
							accept={HARNESS_PROMPT_IMAGE_TYPES.join(",")}
							multiple
							hidden
							tabIndex={-1}
							onChange={(e) => {
								const files = filesOf(e.currentTarget.files);
								e.currentTarget.value = "";
								void attach(files);
							}}
							data-testid="harness-attach-input"
						/>
						<HarnessSettingsChip
							account={account}
							choice={choice}
							models={models}
							modelsFailed={modelsFailed}
							usage={usage}
							usageError={usageError}
							running={running}
							disabled={!writable}
							onOpen={openedChip}
							onModel={chooseModel}
							onThinkingLevel={chooseThinkingLevel}
							open={chipOpen}
							triggerClassName={TOUCH_TARGET}
						/>
					</div>
				) : (
					account?.label != null && (
						<span className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted" data-testid="harness-account">
							{t("harness.account")}
							<span className="streamer-private truncate text-fg-2">
								{account.label}
								{account.email && account.email !== account.label && <span className="text-fg-muted"> · {account.email}</span>}
							</span>
						</span>
					)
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
