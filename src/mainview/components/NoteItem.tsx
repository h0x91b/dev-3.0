import { useState, useEffect, useRef, useCallback } from "react";
import { TaskRefText } from "./TaskRefText";
import type { TaskNote } from "../../shared/types";
import { useT } from "../i18n";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { ImageAttachmentsStrip } from "./ImageAttachmentsStrip";
import { useClipboardPaste } from "../hooks/useClipboardPaste";
import { useFileDrop } from "../hooks/useFileDrop";
import { removeImagePath } from "../utils/imageAttachments";

export function formatDate(iso: string): string {
	try {
		const d = new Date(iso);
		return d.toLocaleString(undefined, {
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		});
	} catch {
		return iso;
	}
}

/**
 * The user note `addTaskNote` just appended: the newest user-sourced id in `after` that `before`
 * lacks. An agent's `dev3 note add` can land while the add is in flight.
 */
export function addedNoteId(before: TaskNote[] | undefined, after: TaskNote[] | undefined): string | null {
	const known = new Set((before ?? []).map((note) => note.id));
	const added = (after ?? []).filter((note) => !known.has(note.id) && note.source === "user");
	return added.length > 0 ? added[added.length - 1].id : null;
}

/** Lines an agent-written note shows before it folds. Written out literally —
 *  Tailwind scans source text, so an interpolated class name never ships. */
const CLAMP_CLASS = "line-clamp-6";

interface NoteItemProps {
	note: TaskNote;
	onSave: (content: string) => void;
	onDelete: () => void;
	projectId?: string;
	taskId?: string;
	/** Fold an agent-written body to {@link CLAMP_CLASS} with a show-more toggle. */
	clamp?: boolean;
	/**
	 * Only the surface whose "+ Add Note" created the note: the same note can be on screen twice,
	 * and a second autofocus would blur, and so discard, the first.
	 */
	autoFocus?: boolean;
}

export function NoteItem({ note, onSave, onDelete, projectId, taskId, clamp, autoFocus }: NoteItemProps) {
	const t = useT();
	const [value, setValue] = useState(note.content);
	const isAi = note.source === "ai";
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const [expanded, setExpanded] = useState(false);
	const [overflows, setOverflows] = useState(false);
	const editingRef = useRef(false);
	const valueRef = useRef(value);
	valueRef.current = value;
	const onDeleteRef = useRef(onDelete);
	onDeleteRef.current = onDelete;
	const discardedRef = useRef(false);
	/** Local text the saved content has not caught up with yet. */
	const dirtyRef = useRef(false);
	const pastingRef = useRef(false);

	// Only a folded body can be measured, so the verdict is taken while clamped
	// and kept across the expand — unfolded content never overflows itself.
	useEffect(() => {
		const el = bodyRef.current;
		if (!clamp || expanded || !el) return;
		setOverflows(el.scrollHeight > el.clientHeight + 1);
	}, [clamp, expanded, note.content]);

	const insertPath = useCallback((path: string) => {
		dirtyRef.current = true;
		setValue((prev) => {
			const el = textareaRef.current;
			if (!el) {
				const next = prev + (prev && !prev.endsWith("\n") ? "\n" : "") + path + "\n";
				onSave(next);
				return next;
			}
			const start = el.selectionStart;
			const end = el.selectionEnd;
			const prefix = start > 0 && prev[start - 1] !== "\n" ? "\n" : "";
			const insert = prefix + path + "\n";
			const next = prev.slice(0, start) + insert + prev.slice(end);
			onSave(next);
			requestAnimationFrame(() => {
				const pos = start + insert.length;
				el.selectionStart = pos;
				el.selectionEnd = pos;
				el.focus();
			});
			return next;
		});
	}, [onSave]);

	const { handlePaste, isPasting, pasteKind } = useClipboardPaste(projectId ?? "", insertPath);
	pastingRef.current = isPasting;
	const { handleDragOver, handleDragEnter, handleDragLeave, handleDrop, isDragging, isDropBusy } = useFileDrop(projectId ?? "", insertPath, taskId);
	/** An attachment on its way in: the note is about to stop being blank. */
	const attaching = useCallback(() => pastingRef.current || isDropBusy(), [isDropBusy]);

	const handleRemovePath = useCallback((pathToRemove: string) => {
		const next = removeImagePath(value, pathToRemove);
		dirtyRef.current = true;
		setValue(next);
		onSave(next);
	}, [value, onSave]);

	const debouncedSave = useDebouncedCallback((content: string) => {
		if (!discardedRef.current) onSave(content);
	}, 800);

	function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
		const newValue = e.target.value;
		dirtyRef.current = true;
		setValue(newValue);
		debouncedSave(newValue);
	}

	// Sync local value when note updates from outside (e.g. after save returns)
	useEffect(() => {
		setValue(note.content);
		setExpanded(false);
	}, [note.id]);

	// The same note can be on screen twice (inspector preview under the notes
	// overlay); a copy with no unsaved typing follows the saved content.
	useEffect(() => {
		if (note.content === valueRef.current) dirtyRef.current = false;
		else if (!dirtyRef.current) setValue(note.content);
	}, [note.content]);

	/** The × and the blank-note cleanup can both fire for one note; the delete goes out once. */
	const deleteOnce = useCallback(() => {
		if (discardedRef.current) return;
		discardedRef.current = true;
		onDeleteRef.current();
	}, []);

	/** A user note left blank only costs a slot of the per-task note cap. */
	const discardIfBlank = useCallback(() => {
		if (attaching() || valueRef.current.trim() !== "") return;
		deleteOnce();
	}, [attaching, deleteOnce]);

	function handleBlur(e: React.FocusEvent<HTMLTextAreaElement>) {
		// The window losing focus blurs the field but leaves it active: not an abandon.
		if (document.activeElement === e.currentTarget) return;
		// A native drop can blur the field before it lands; the drop focuses it again.
		if (attaching()) return;
		editingRef.current = false;
		discardIfBlank();
		// Another copy of this note may be focused next; it must see this text, not the stale save.
		debouncedSave.flush();
	}

	function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
		if (e.key === "Escape" && value.trim() === "") e.currentTarget.blur();
	}

	// Closing the surface removes the field without a blur. The isConnected check
	// keeps StrictMode's simulated unmount (DOM still attached) from deleting.
	useEffect(() => {
		const el = textareaRef.current;
		return () => {
			if (el && !el.isConnected && editingRef.current) discardIfBlank();
		};
	}, [discardIfBlank]);

	return (
		<div className="mb-2 rounded-lg bg-base border border-edge p-2 group">
			<div className="flex items-center justify-between mb-1">
				<span className={`text-dense font-medium px-1.5 py-0.5 rounded ${
					isAi ? "bg-accent/10 text-accent" : "bg-raised text-fg-3"
				}`}>
					{isAi ? t("notes.sourceAi") : t("notes.sourceUser")}
				</span>
				<div className="flex items-center gap-1.5">
					<span className="text-dense text-fg-muted">{formatDate(note.updatedAt)}</span>
					<button
						onClick={deleteOnce}
						className="opacity-0 group-hover:opacity-100 text-fg-muted hover:text-danger transition-opacity p-0.5"
						title={t("notes.delete")}
					>
						<svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
						</svg>
					</button>
				</div>
			</div>
			{isAi ? (
				<>
					<div
						ref={bodyRef}
						className={`text-xs text-fg-2 whitespace-pre-wrap ${clamp && !expanded ? CLAMP_CLASS : ""}`}
						data-testid="note-body"
					>
						<TaskRefText text={note.content} contextProjectId={projectId} taskId={taskId} />
					</div>
					{clamp && (overflows || expanded) && (
						<button
							type="button"
							onClick={() => setExpanded((prev) => !prev)}
							className="mt-1 text-dense text-accent hover:text-accent-emphasis transition-colors"
							aria-expanded={expanded}
						>
							{expanded ? t("notes.showLess") : t("notes.showMore")}
						</button>
					)}
					<ImageAttachmentsStrip text={note.content} />
				</>
			) : (
				<div
					className="relative"
					onDragOver={projectId ? handleDragOver : undefined}
					onDragEnter={projectId ? handleDragEnter : undefined}
					onDragLeave={projectId ? handleDragLeave : undefined}
					onDrop={projectId ? handleDrop : undefined}
				>
					{isDragging && (
						<div className="absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-accent bg-accent/10 pointer-events-none">
							<div className="flex items-center gap-1.5 text-accent font-medium text-xs">
								<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
									<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
								</svg>
								{t("images.dropHere")}
							</div>
						</div>
					)}
					<textarea
						ref={textareaRef}
						value={value}
						onChange={handleChange}
						onFocus={() => { editingRef.current = true; }}
						onBlur={handleBlur}
						onKeyDown={handleKeyDown}
						onPaste={projectId ? handlePaste : undefined}
						className="w-full bg-transparent text-xs text-fg-2 resize-none outline-none min-h-[2.5rem] rounded"
						placeholder={t("notes.placeholder")}
						autoFocus={autoFocus}
					/>
					{isPasting && (
						<span className="text-dense text-accent animate-pulse">{t(pasteKind === "text" ? "paste.savingText" : "images.pasting")}</span>
					)}
					<ImageAttachmentsStrip text={value} onRemovePath={handleRemovePath} />
				</div>
			)}
		</div>
	);
}
