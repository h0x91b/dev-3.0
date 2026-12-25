import { type KeyboardEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { clampTransform, IDENTITY, MAX_SCALE, MIN_SCALE, usePinchZoom, useSharedZoom, zoomAt } from "../hooks/usePinchZoom";
import { useT } from "../i18n";
import { toast } from "../toast";
import { copyTextToClipboard } from "../utils/clipboard";
import { downloadDataUrl } from "../utils/downloadBytes";
import { useFocusTrap } from "../utils/useFocusTrap";
import { HarnessIcon } from "./HarnessIcon";
import { type AttachmentRead, READ_FAILED, READ_REMOVED, useAttachmentRead } from "./read-cache";
import { PastedTextArea, type PasteEditState } from "./PastedTextArea";
import { RemoteMediaFrame, type RemoteMedia } from "./inline-blocks/RemoteMediaFrame";
import { registerUnsentDraftSource, unsentDraftsChanged } from "./unsent-drafts";

/** One attachment the preview can show: a message's image or pasted text, read through the row's own cache. */
export interface PreviewItem {
	/** The read's cache identity: the same key the row's card loads under. */
	key: string;
	kind: "image" | "pasted";
	label: string;
	/** What the card already says of it ("960 × 600 · 121 KB", "42 lines"). */
	facts?: string;
	read: () => Promise<AttachmentRead>;
	/** A picture on the web, already loaded by the reader: shown through its own isolated frame, its bytes never read. */
	remote?: RemoteMedia;
	/** A draft's pasted text is edited here; without it the text is read-only. */
	edit?: {
		/** Puts the text in the draft in place of the old one; false when that paste is not in the draft to take it. */
		save: (text: string) => boolean;
		remove: () => void;
	};
}

/** An unsaved edit whose chat went off screen, kept until that chat shows again. */
export interface ParkedEdit extends PasteEditState {
	key: string;
	label: string;
}

interface PreviewState {
	items: readonly PreviewItem[];
	index: number;
	/** The card that opened it: focus goes back there while it is still on screen. */
	trigger: HTMLElement | null;
	/** Where focus goes when the card is gone (a live row replaced by its stored one): its conversation's composer. */
	fallback: HTMLElement | null;
	/** The conversation that opened it (`data-conversation`): leaving that chat closes it. */
	owner: string | null;
	/** An unsaved edit to reopen with. */
	resume: ParkedEdit | null;
	/** Bumped on each open, so reopening remounts the dialog at the new place. */
	opened: number;
}

// One preview app-wide, held outside the row that opened it: a live row turning into its stored one keeps it open.
let current: PreviewState | null = null;
let opened = 0;
const listeners = new Set<() => void>();
const emit = () => {
	for (const listener of listeners) listener();
};

const parkedEdits = new Map<string, ParkedEdit>();
/** The open editor's unsaved edit, null when there is nothing to lose. */
let openEdit: (() => ParkedEdit | null) | null = null;

// An edit nobody saved is unsent input too: a pending restart waits for it.
registerUnsentDraftSource(function* () {
	const editing = current?.owner && openEdit?.() ? [current.owner] : [];
	for (const owner of [...parkedEdits.keys(), ...editing]) yield { chatKey: owner.slice(owner.indexOf("/") + 1), kind: "attachments" as const };
});

/** The edit `conversation` was left with, handed over once. */
export function takeParkedEdit(conversation: string): ParkedEdit | null {
	const edit = parkedEdits.get(conversation) ?? null;
	parkedEdits.delete(conversation);
	return edit;
}

export function openAttachmentPreview(items: readonly PreviewItem[], index: number, trigger: HTMLElement | null = null, resumed: { edit: ParkedEdit; conversation: string } | null = null): void {
	if (!items[index]) return;
	const conversation = trigger?.closest<HTMLElement>("[data-conversation]") ?? (resumed && document.querySelector<HTMLElement>(`[data-conversation="${CSS.escape(resumed.conversation)}"]`));
	const fallback = conversation?.querySelector<HTMLElement>("textarea") ?? null;
	current = { items: [...items], index, trigger, fallback, owner: conversation?.dataset.conversation ?? null, resume: resumed?.edit ?? null, opened: ++opened };
	emit();
}

export function closeAttachmentPreview(): void {
	if (!current) return;
	current = null;
	emit();
}

/** A conversation going away (another chat tab, another task) takes its open preview with it, an unsaved edit kept. */
export function closeAttachmentPreviewOf(conversation: string): void {
	if (current?.owner !== conversation) return;
	const edit = openEdit?.();
	if (edit) parkedEdits.set(conversation, edit);
	closeAttachmentPreview();
}

/** Tests only. */
export function _resetAttachmentPreview(): void {
	parkedEdits.clear();
	openEdit = null;
	closeAttachmentPreview();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Mounted once, in App: renders the open preview, if any. */
export function AttachmentPreviewHost() {
	const state = useSyncExternalStore(subscribe, () => current);
	if (!state) return null;
	return <AttachmentPreview key={state.opened} items={state.items} initialIndex={state.index} trigger={state.trigger} fallback={state.fallback} resume={state.resume} />;
}

const ZOOM_STEP = 1.5;
const ICON_BUTTON = "ghost flex size-8 shrink-0 items-center justify-center rounded-lg p-0 text-fg-2 hover:text-fg disabled:opacity-40";

const ICON_LINK = "flex size-8 shrink-0 items-center justify-center rounded-lg border border-edge text-fg-2 hover:text-fg";

/** Words, not glyphs, for what decides an edit's fate; `tabIndex` because WebKit's Tab skips plain buttons. */
const EDIT_BUTTON = "shrink-0 px-3 py-1.5 text-xs [@media(pointer:coarse)]:min-h-[44px]";

const extensionOf = (dataUrl: string): string => /^data:image\/(png|jpeg|gif|webp);/.exec(dataUrl)?.[1]?.replace("jpeg", "jpg") ?? "png";

function AttachmentPreview({ items, initialIndex, trigger, fallback, resume: parked }: { items: readonly PreviewItem[]; initialIndex: number; trigger: HTMLElement | null; fallback: HTMLElement | null; resume: ParkedEdit | null }) {
	const t = useT();
	const [index, setIndex] = useState(initialIndex);
	const item = items[index] ?? items[0];
	const [value, retry] = useAttachmentRead(item.read, item.key, !item.remote);
	const isImage = item.kind === "image";
	const loadedImage = isImage && typeof value === "string" ? value : null;
	const [remote, setRemote] = useState<{ key: string; state: RemoteState; attempt: number }>({ key: item.key, state: "loading", attempt: 0 });
	const remoteState = remote.key === item.key ? remote.state : "loading";
	const showsImage = loadedImage !== null || (!!item.remote && remoteState === "shown");
	const zoomState = useSharedZoom();
	const zoom = usePinchZoom(showsImage, zoomState);
	const stage = useRef<HTMLDivElement | null>(null);
	const trapRef = useFocusTrap<HTMLDivElement>({ shouldRestoreFocus: () => !trigger?.isConnected });

	const area = useRef<HTMLTextAreaElement>(null);
	const composing = useRef(false);
	// Good for the first look only: stepping away and back shows the draft, never an edit already undone.
	const [resume, setResume] = useState(parked);
	const resumed = resume?.key === item.key ? resume : null;
	/** What the open editor holds against the draft; `refused` once a save found its paste gone. */
	const [edit, setEdit] = useState({ dirty: !!resumed, blank: false, refused: false });
	const editable = !!item.edit && typeof value === "string";
	/** The edited text, or null while it is still the draft's own. */
	const editedText = (): string | null => {
		const text = area.current?.value;
		// A field reads back with one newline convention, whatever the paste had.
		return !editable || text === undefined || text === value.replace(/\r\n?/g, "\n") ? null : text;
	};
	const onEdit = () => {
		const text = editedText();
		const next = { dirty: text !== null, blank: text !== null && !text.trim(), refused: false };
		if (next.dirty !== edit.dirty || next.blank !== edit.blank || edit.refused) setEdit(next);
		unsentDraftsChanged();
	};
	const readEdit = useRef<() => ParkedEdit | null>(() => null);
	readEdit.current = () => {
		const text = editedText();
		const field = area.current;
		if (text === null || !field) return null;
		return { key: item.key, label: item.label, text, start: field.selectionStart, end: field.selectionEnd, scrollTop: field.scrollTop };
	};
	useEffect(() => {
		const read = () => readEdit.current();
		openEdit = read;
		return () => {
			if (openEdit === read) openEdit = null;
		};
	}, []);

	const close = () => {
		closeAttachmentPreview();
		if (edit.dirty) unsentDraftsChanged();
		// After the trap lets go: the card that opened it, when it is still there (a live row may have been replaced).
		requestAnimationFrame(() => {
			const target = trigger?.isConnected ? trigger : fallback?.isConnected ? fallback : null;
			target?.focus({ preventScroll: true });
		});
	};
	// Escape in an input method's own popup belongs to it.
	useEscapeKey(() => !composing.current && close());
	const save = () => {
		const text = editedText();
		if (text !== null && !item.edit?.save(text)) return setEdit({ ...edit, refused: true });
		close();
	};
	const remove = () => {
		item.edit?.remove();
		close();
	};

	// Every attachment is read at once: a live row's own records go once its turn ends, the session's copy stays.
	useEffect(() => {
		for (const each of items) if (!each.remote) void each.read();
	}, [items]);

	useEffect(() => {
		zoomState.setAnimated(false);
		zoomState.setT(IDENTITY);
	}, [index]);

	const go = (step: number) => {
		if (edit.dirty) return;
		setResume(null);
		setIndex((at) => Math.min(items.length - 1, Math.max(0, at + step)));
	};
	const zoomBy = (factor: number) => {
		const box = stage.current?.getBoundingClientRect();
		if (!box || !showsImage) return;
		const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, zoomState.t.scale * factor));
		zoomState.setAnimated(true);
		zoomState.setT(clampTransform(zoomAt(zoomState.t, 0, 0, scale), box.width, box.height));
	};
	const fit = () => {
		zoomState.setAnimated(true);
		zoomState.setT(IDENTITY);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		// The text's own keys: the caret moves, no attachment does.
		if (event.target === area.current) return;
		if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "a" && area.current) {
			event.preventDefault();
			area.current.focus({ preventScroll: true });
			area.current.select();
			return;
		}
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			event.preventDefault();
			go(event.key === "ArrowLeft" ? -1 : 1);
		} else if (showsImage && (event.key === "+" || event.key === "=")) {
			event.preventDefault();
			zoomBy(ZOOM_STEP);
		} else if (showsImage && event.key === "-") {
			event.preventDefault();
			zoomBy(1 / ZOOM_STEP);
		} else if (showsImage && event.key === "0") {
			event.preventDefault();
			fit();
		}
	};

	const download = () => {
		if (!loadedImage) return;
		try {
			downloadDataUrl(loadedImage, `${item.label}.${extensionOf(loadedImage)}`);
			toast.success(t("imageViewer.saved"));
		} catch {
			toast.error(t("imageViewer.saveFailed"));
		}
	};
	const copy = () => {
		if (typeof value !== "string") return;
		void copyTextToClipboard(editedText() ?? value).then((copied) => (copied ? toast.success(t("harness.previewCopied")) : toast.error(t("harness.previewCopyFailed"))));
	};

	/** On a phone the name takes its own line once the controls beside it would squeeze it out. */
	const crowded = items.length > 1 || editable;

	return createPortal(
		<div
			className="dev3-ui fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3 sm:p-8"
			onMouseDown={(event) => event.target === event.currentTarget && !edit.dirty && close()}
			data-testid="harness-attachment-preview-backdrop"
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-label={item.label}
				tabIndex={-1}
				onKeyDown={onKeyDown}
				className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-edge bg-raised shadow-2xl outline-none"
				data-testid="harness-attachment-preview"
				data-kind={item.kind}
			>
				<header className={`flex items-center gap-1 border-b border-edge py-2 pe-2 ps-4 ${crowded ? "max-sm:flex-wrap max-sm:gap-y-2" : ""}`}>
					<div className={`me-auto min-w-0 ${crowded ? "max-sm:w-full" : ""}`}>
						<h2 className="truncate text-sm font-semibold text-fg" data-testid="harness-attachment-preview-label">{item.label}</h2>
						{item.facts && <p className="truncate text-xs tabular-nums text-fg-2">{item.facts}</p>}
					</div>
					{items.length > 1 && (
						<>
							<button type="button" onClick={() => go(-1)} disabled={edit.dirty || index === 0} aria-label={t("harness.previewPrevious")} title={t(edit.dirty ? "harness.pasteFinishEdit" : "harness.previewPrevious")} className={ICON_BUTTON} data-testid="harness-attachment-preview-prev">
								<HarnessIcon name="chevron-left" className="size-4" />
							</button>
							<span className="whitespace-nowrap px-1 text-xs tabular-nums text-fg-2" aria-live="polite" data-testid="harness-attachment-preview-position">
								{t("harness.previewPosition", { n: String(index + 1), total: String(items.length) })}
							</span>
							<button type="button" onClick={() => go(1)} disabled={edit.dirty || index === items.length - 1} aria-label={t("harness.previewNext")} title={t(edit.dirty ? "harness.pasteFinishEdit" : "harness.previewNext")} className={ICON_BUTTON} data-testid="harness-attachment-preview-next">
								<HarnessIcon name="chevron-right" className="size-4" />
							</button>
							<span aria-hidden="true" className="mx-1 h-5 w-px bg-edge max-sm:me-auto max-sm:bg-transparent" />
						</>
					)}
					{isImage ? (
						<>
							<button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} disabled={!showsImage || zoomState.t.scale <= MIN_SCALE} aria-label={t("harness.previewZoomOut")} title={t("harness.previewZoomOut")} className={ICON_BUTTON}>
								<HarnessIcon name="zoom-out" className="size-4" />
							</button>
							<button type="button" onClick={() => zoomBy(ZOOM_STEP)} disabled={!showsImage || zoomState.t.scale >= MAX_SCALE} aria-label={t("harness.previewZoomIn")} title={t("harness.previewZoomIn")} className={ICON_BUTTON} data-testid="harness-attachment-preview-zoom-in">
								<HarnessIcon name="zoom-in" className="size-4" />
							</button>
							<button type="button" onClick={fit} disabled={!zoom.zoomed} aria-label={t("harness.previewFit")} title={t("harness.previewFit")} className={ICON_BUTTON}>
								<HarnessIcon name="scan" className="size-4" />
							</button>
							{item.remote ? (
								<a href={item.remote.url} target="_blank" rel="noopener noreferrer" aria-label={t("harness.mediaOpenLink")} title={t("harness.mediaOpenLink")} className={`ph-no-capture ${ICON_LINK}`} data-testid="harness-attachment-preview-link">
									<HarnessIcon name="external-link" className="size-4" />
								</a>
							) : (
								<button type="button" onClick={download} disabled={!loadedImage} aria-label={t("imageViewer.download")} title={t("imageViewer.download")} className={ICON_BUTTON}>
									<HarnessIcon name="arrow-down-to-line" className="size-4" />
								</button>
							)}
						</>
					) : (
						<button type="button" onClick={copy} disabled={typeof value !== "string"} aria-label={t("harness.previewCopy")} title={t("harness.previewCopy")} className={ICON_BUTTON} tabIndex={0} data-testid="harness-attachment-preview-copy">
							<HarnessIcon name="copy" className="size-4" />
						</button>
					)}
					{editable ? (
						<>
							<button type="button" onClick={close} tabIndex={0} className={`ghost ms-1 ${EDIT_BUTTON}`} data-testid="harness-paste-cancel">
								{t("harness.editCancel")}
							</button>
							<button type="button" onClick={save} disabled={edit.blank} tabIndex={0} className={`primary ${EDIT_BUTTON}`} data-testid="harness-paste-save">
								{t("harness.pasteSave")}
							</button>
						</>
					) : (
						<button type="button" onClick={close} tabIndex={0} aria-label={t("harness.previewClose")} title={t("harness.previewClose")} className={ICON_BUTTON} data-testid="harness-attachment-preview-close">
							<HarnessIcon name="x" className="size-4" />
						</button>
					)}
				</header>
				{editable && (
					<div role="status" className="text-xs text-fg-2" data-testid="harness-paste-status">
						{(edit.blank || edit.refused) && (
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-edge px-4 py-2">
								<p className="text-pretty">{t(edit.refused ? "harness.pasteSaveGone" : "harness.pasteBlank")}</p>
								{edit.blank && !edit.refused && (
									<button type="button" onClick={remove} tabIndex={0} className={`ghost !text-danger ${EDIT_BUTTON}`} data-testid="harness-paste-remove">
										{t("harness.removeAttachment", { name: item.label })}
									</button>
								)}
							</div>
						)}
					</div>
				)}
				{item.kind === "pasted" && typeof value === "string" ? (
					<PastedTextArea key={item.key} area={area} composing={composing} label={item.label} text={value} resume={resumed} readOnly={!item.edit} onInput={onEdit} />
				) : (
					<PreviewBody
						item={item}
						value={value}
						onRetry={item.remote ? () => setRemote({ key: item.key, state: "loading", attempt: remote.attempt + 1 }) : retry}
						stage={stage}
						zoom={zoom}
						remote={{ state: remoteState, attempt: remote.attempt, set: (state) => setRemote({ key: item.key, state, attempt: remote.attempt }) }}
					/>
				)}
			</div>
		</div>,
		document.body,
	);
}

type RemoteState = "loading" | "shown" | "failed";

interface PreviewBodyProps {
	item: PreviewItem;
	value: AttachmentRead | undefined;
	onRetry: () => void;
	stage: React.MutableRefObject<HTMLDivElement | null>;
	zoom: ReturnType<typeof usePinchZoom>;
	remote: { state: RemoteState; attempt: number; set: (state: RemoteState) => void };
}

function PreviewBody({ item, value, onRetry, stage, zoom, remote }: PreviewBodyProps) {
	const t = useT();
	const message = (text: string) => (
		<div className="flex min-h-[12rem] flex-1 items-center justify-center p-6 text-center text-sm text-fg-2 text-pretty" data-testid="harness-attachment-preview-state">
			{text}
		</div>
	);
	const failed = item.remote ? remote.state === "failed" : value === READ_FAILED;
	if (!item.remote && value === undefined) return message(t("images.loading"));
	if (!item.remote && value === null) return message(t(item.kind === "image" ? "harness.imageGone" : "harness.pastedGone"));
	if (!item.remote && value === READ_REMOVED) return message(t("harness.imageRemoved"));
	if (failed) {
		return (
			<div className="flex min-h-[12rem] flex-1 flex-col items-center justify-center gap-2 p-6 text-sm text-fg-2" data-testid="harness-attachment-preview-state">
				<p className="max-w-prose text-center text-pretty">{t(item.remote ? "harness.mediaUnavailable" : "harness.readFailedPanel")}</p>
				<button type="button" onClick={onRetry} className="flex items-center gap-1.5 px-2.5 py-1 text-xs">
					<HarnessIcon name="refresh-cw" className="size-3.5" />
					{t("harness.retry")}
				</button>
			</div>
		);
	}
	const style = { transform: zoom.transform, transition: zoom.animated ? "transform 150ms cubic-bezier(0.2, 0, 0, 1)" : "none" };
	return (
		<div
			ref={(node) => {
				stage.current = node;
				zoom.setNode(node);
			}}
			className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden bg-base p-3"
			data-testid="harness-attachment-preview-stage"
		>
			{item.remote ? (
				<div className={`absolute inset-3 ${zoom.zoomed ? "cursor-grab" : "cursor-zoom-in"}`} style={style} data-testid="harness-attachment-preview-remote">
					<RemoteMediaFrame
						key={`${item.key}:${remote.attempt}`}
						media={item.remote}
						label={item.label}
						passive
						onEvent={(event) => event.state !== "escape" && event.state !== "ready" && remote.set(event.state === "loaded" ? "shown" : "failed")}
						className="size-full border-0"
					/>
					{remote.state === "loading" && <p role="status" className="absolute inset-0 flex items-center justify-center text-sm text-fg-2">{t("images.loading")}</p>}
				</div>
			) : <img
				src={value as string}
				alt={item.label}
				draggable={false}
				style={style}
				className={`img-edge max-h-full max-w-full select-none rounded-md object-contain will-change-transform ${zoom.zoomed ? "cursor-grab" : "cursor-zoom-in"}`}
				data-testid="harness-attachment-preview-image"
			/>}
		</div>
	);
}
