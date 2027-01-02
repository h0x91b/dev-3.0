import { useEffect, useRef, useState, type Dispatch, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { TerminalHandle } from "../TerminalView";
import type { Project, Task } from "../../shared/types";
import { ACTIVE_STATUSES } from "../../shared/types";
import type { AppAction } from "../state";
import { useT, type TFunction } from "../i18n";
import type { PathShell } from "../../shared/terminal-paths";
import { toast } from "../toast";
import { terminalPaths } from "../utils/droppedFiles";
import { useAttachUpload } from "../hooks/useAttachUpload";
import ScheduleMessageModal from "./ScheduleMessageModal";

/** Imperative surface for the host (ExtraKeyBar attach routes paths into the draft). */
export interface TerminalComposerApi {
	/** Append ready-to-insert (already escaped) paths to the draft. */
	appendPaths: (paths: string[], shell?: PathShell) => void;
}

/** Quote once for the same pane that receives the raw paste or owns the draft. */
export function insertTerminalPaths(paths: string[], handle: TerminalHandle, draft: TerminalComposerApi | null, t: TFunction, taskId?: string) {
	const quoted = terminalPaths(paths, handle.pathShell, t, taskId);
	if (!quoted.length) return;
	if (draft) draft.appendPaths(quoted, handle.pathShell);
	else handle.paste(`${quoted.join(" ")} `);
}

interface TerminalComposerProps {
	handle: TerminalHandle;
	/**
	 * When a task context is supplied (the task terminal, not the project-level
	 * terminal), the composer shows a clock button that opens "Send later" seeded
	 * with the composer text — the browser/touch entry point for scheduling a
	 * message (no native menu there). Omitted in project terminals.
	 */
	task?: Task;
	project?: Project;
	dispatch?: Dispatch<AppAction>;
	/**
	 * Enables file-paste uploads when no full `project` is available (the
	 * project-level terminal passes only the id). Uploads land in the project's
	 * worktree uploads dir via `uploadDroppedFile`.
	 */
	projectId?: string;
	/** Populated with the composer's imperative API while mounted. */
	apiRef?: RefObject<TerminalComposerApi | null>;
}

/** Collapsed autogrow ceiling — roughly 4 lines of 16px text. */
const MAX_COLLAPSED_HEIGHT_PX = 120;
/** Ignore minor browser-chrome viewport shifts; a keyboard consumes much more space. */
const KEYBOARD_VIEWPORT_DELTA_PX = 80;

const NERD_FONT = "'JetBrainsMono Nerd Font Mono'";

/**
 * Docked chat-style composer for touch devices (browser mode). The terminal
 * itself never summons the on-screen keyboard in compose mode — prompts are
 * typed here (autocorrect/voice/swipe all work) and delivered to the PTY as a
 * paste-aware submit or insert operation. Insert leaves the text uncommitted
 * on the prompt. Expand turns the bar into a full-surface editor for long prompts.
 *
 * While the composer is focused, `<html data-composer-focused>` collapses
 * non-essential chrome (see index.css) so the terminal tail stays visible
 * above the keyboard.
 */
function TerminalComposer({ handle, task, project, dispatch, projectId, apiRef }: TerminalComposerProps) {
	const t = useT();
	const [text, setText] = useState("");
	const [expanded, setExpanded] = useState(false);
	// The composer text handed to the message window; it moves there, so a reopen cannot add it twice.
	const [scheduleSeed, setScheduleSeed] = useState<string | null>(null);
	const draftShell = useRef<PathShell | null>(null);
	const taRef = useRef<HTMLTextAreaElement>(null);
	const focusedViewportHeightRef = useRef<number | null>(null);

	// "Send later" is only reachable here when a live-agent task context exists.
	const canScheduleLater = !!(task && project && dispatch && ACTIVE_STATUSES.includes(task.status) && task.worktreePath);

	// Attachments need a project to resolve the worktree uploads dir.
	const uploadProjectId = projectId ?? project?.id;
	const { uploading, attach } = useAttachUpload(uploadProjectId, task?.id);

	function autogrow() {
		const ta = taRef.current;
		if (!ta) return;
		if (expanded) {
			ta.style.height = "";
			return;
		}
		ta.style.height = "auto";
		ta.style.height = `${Math.min(ta.scrollHeight, MAX_COLLAPSED_HEIGHT_PX)}px`;
	}

	// Re-measure when the text changes (typing or programmatic path insertion)
	// or the expanded state flips (the textarea element persists).
	useEffect(() => {
		autogrow();
		// autogrow reads the latest `expanded` from the closure of this render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [text, expanded]);

	// Never leave the chrome collapsed behind after unmount.
	useEffect(() => () => {
		delete document.documentElement.dataset.composerFocused;
	}, []);

	function markFocused(on: boolean) {
		if (on) document.documentElement.dataset.composerFocused = "true";
		else delete document.documentElement.dataset.composerFocused;
	}

	function handleFocus() {
		focusedViewportHeightRef.current = window.visualViewport?.height ?? null;
		markFocused(true);
	}

	function handleBlur() {
		focusedViewportHeightRef.current = null;
		markFocused(false);
	}

	useEffect(() => {
		const viewport = window.visualViewport;
		if (!viewport) return;
		const activeViewport = viewport as VisualViewport;

		function syncComposerChrome() {
			const textarea = taRef.current;
			if (!textarea || document.activeElement !== textarea) {
				focusedViewportHeightRef.current = null;
				markFocused(false);
				return;
			}

			const focusedHeight = focusedViewportHeightRef.current;
			if (focusedHeight === null || activeViewport.height > focusedHeight) {
				focusedViewportHeightRef.current = activeViewport.height;
				markFocused(true);
				return;
			}

			markFocused(activeViewport.height < focusedHeight - KEYBOARD_VIEWPORT_DELTA_PX);
		}

		activeViewport.addEventListener("resize", syncComposerChrome);
		return () => activeViewport.removeEventListener("resize", syncComposerChrome);
	}, []);

	/** Append ready-to-insert (already escaped) paths to the draft so the user can caption and send. */
	function appendPaths(paths: string[], shell?: PathShell) {
		if (!paths.length) return;
		if (shell && draftShell.current && shell !== draftShell.current) {
			toast.error(t("fileDrop.shellChanged"), { taskId: task?.id });
			return;
		}
		if (shell) draftShell.current = shell;
		const joined = paths.join(" ");
		setText((prev) => {
			if (!prev) return `${joined} `;
			return /[\s\n]$/.test(prev) ? `${prev}${joined} ` : `${prev} ${joined} `;
		});
	}

	// Expose the draft API to the host — ExtraKeyBar's attach button lives a row
	// below this component and routes uploaded paths here in compose mode.
	useEffect(() => {
		if (!apiRef) return;
		apiRef.current = { appendPaths };
		return () => {
			apiRef.current = null;
		};
	}, [apiRef, t, task?.id]);

	// Phone clipboards deliver screenshots as files on the paste event — the
	// desktop interceptor in TerminalView never sees composer pastes, so handle
	// them here. Plain-text pastes keep the default textarea behavior.
	function onPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
		const files = Array.from(e.clipboardData?.files ?? []);
		if (!files.length || !uploadProjectId) return;
		e.preventDefault();
		void attach(files).then((paths) => {
			insertTerminalPaths(paths, handle, { appendPaths }, t, task?.id);
		});
	}

	function deliver(submit: boolean) {
		if (!text) return;
		if (draftShell.current && draftShell.current !== handle.pathShell) {
			toast.error(t("fileDrop.shellChanged"), { taskId: task?.id });
			return;
		}
		draftShell.current = null;
		if (submit) handle.submit(text);
		else handle.paste(text);
		setText("");
		setExpanded(false);
		requestAnimationFrame(() => {
			const ta = taRef.current;
			if (!ta) return;
			ta.style.height = "auto";
		});
	}

	function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
		// Hardware keyboards: Ctrl/Cmd+Enter sends; plain Enter stays a newline.
		if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
			e.preventDefault();
			deliver(true);
		}
	}

	// preventDefault on mousedown keeps the textarea focused (and the OSK open)
	// while tapping composer buttons — same discipline as ExtraKeyBar.
	const keepFocus = (e: React.MouseEvent) => e.preventDefault();

	const iconBtn =
		"flex-shrink-0 flex items-center justify-center rounded-lg h-11 w-11 select-none active:opacity-70 transition-opacity";

	const buttons = (
		<>
			{uploading && (
				<div
					className="flex-shrink-0 self-center w-4 h-4 border-2 border-fg-muted/30 border-t-accent rounded-full animate-spin"
					data-testid="terminal-composer-uploading"
				/>
			)}
			<button
				type="button"
				className={`${iconBtn} bg-elevated text-fg-2`}
				onMouseDown={keepFocus}
				onClick={() => setExpanded((v) => !v)}
				aria-label={expanded ? t("terminal.composerCollapse") : t("terminal.composerExpand")}
				title={expanded ? t("terminal.composerCollapse") : t("terminal.composerExpand")}
			>
				<span className="text-lg leading-none" style={{ fontFamily: NERD_FONT }}>
					{expanded ? "\u{F0294}" : "\u{F0293}"}
				</span>
			</button>
			{canScheduleLater && (
				<button
					type="button"
					className={`${iconBtn} bg-elevated text-fg-2 disabled:opacity-40`}
					onMouseDown={keepFocus}
					onClick={() => {
						draftShell.current = null;
						setScheduleSeed(text);
						setText("");
					}}
					disabled={!text}
					aria-label={t("terminal.composerScheduleLater")}
					title={t("terminal.composerScheduleLater")}
				>
					<span className="text-lg leading-none" style={{ fontFamily: NERD_FONT }}>
						{"\u{F0954}"}
					</span>
				</button>
			)}
			<button
				type="button"
				className={`${iconBtn} bg-elevated text-fg-2 disabled:opacity-40`}
				onMouseDown={keepFocus}
				onClick={() => deliver(false)}
				disabled={!text}
				aria-label={t("terminal.composerInsert")}
				title={t("terminal.composerInsert")}
			>
				<span className="text-lg leading-none" style={{ fontFamily: NERD_FONT }}>
					{"\u{F0192}"}
				</span>
			</button>
			<button
				type="button"
				className={`${iconBtn} bg-accent-fill text-white disabled:opacity-40`}
				onMouseDown={keepFocus}
				onClick={() => deliver(true)}
				disabled={!text}
				aria-label={t("terminal.composerSend")}
				title={t("terminal.composerSend")}
			>
				<span className="text-lg leading-none" style={{ fontFamily: NERD_FONT }}>
					{"\u{F048A}"}
				</span>
			</button>
		</>
	);

	const textarea = (
		<textarea
			ref={taRef}
			value={text}
			onChange={(e) => {
				if (!e.target.value) draftShell.current = null;
				setText(e.target.value);
				autogrow();
			}}
			onKeyDown={onKeyDown}
			onPaste={onPaste}
			onFocus={handleFocus}
			onBlur={handleBlur}
			placeholder={t("terminal.composerPlaceholder")}
			rows={1}
			autoCapitalize="off"
			autoCorrect="on"
			spellCheck={false}
			className={`flex-1 min-w-0 resize-none rounded-lg bg-elevated text-fg text-base leading-snug px-3 py-2.5 border border-edge focus:border-accent outline-none placeholder:text-fg-muted ${expanded ? "min-h-0 h-full" : "min-h-[2.75rem]"}`}
			data-testid="terminal-composer-input"
		/>
	);

	// ONE tree for both states — only classNames flip. A separate JSX branch
	// would remount the textarea on expand, dropping focus and closing the OSK.
	// Collapsed: a docked bar (buttons are flex items via display:contents).
	// Expanded: a full-surface editor overlaying the terminal area.
	return (
		<div
			className={
				expanded
					? "absolute inset-0 z-30 bg-base flex flex-col gap-2 p-2"
					: "flex-shrink-0 flex items-end gap-2 px-2 py-1.5 bg-base border-t border-edge"
			}
			data-terminal-composer
			data-testid="terminal-composer"
		>
			{textarea}
			<div className={expanded ? "flex flex-shrink-0 items-center justify-end gap-2" : "contents"}>{buttons}</div>
			{scheduleSeed !== null && task && project && dispatch && createPortal(
				<ScheduleMessageModal
					task={task}
					project={project}
					dispatch={dispatch}
					initialText={scheduleSeed}
					onClose={() => setScheduleSeed(null)}
				/>,
				document.body,
			)}
		</div>
	);
}

export default TerminalComposer;
