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
import { type AttachmentRead, READ_FAILED, useAttachmentRead } from "./read-cache";

/** One attachment the preview can show: a message's image or pasted text, read through the row's own cache. */
export interface PreviewItem {
	/** The read's cache identity: the same key the row's card loads under. */
	key: string;
	kind: "image" | "pasted";
	label: string;
	/** What the card already says of it ("960 × 600 · 121 KB", "42 lines"). */
	facts?: string;
	read: () => Promise<AttachmentRead>;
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

export function openAttachmentPreview(items: readonly PreviewItem[], index: number, trigger: HTMLElement | null = null): void {
	if (!items[index]) return;
	const conversation = trigger?.closest<HTMLElement>("[data-conversation]") ?? null;
	const fallback = conversation?.querySelector<HTMLElement>("textarea") ?? null;
	current = { items: [...items], index, trigger, fallback, owner: conversation?.dataset.conversation ?? null, opened: ++opened };
	emit();
}

export function closeAttachmentPreview(): void {
	if (!current) return;
	current = null;
	emit();
}

/** A conversation going away (another chat tab, another task) takes its open preview with it. */
export function closeAttachmentPreviewOf(conversation: string): void {
	if (current?.owner === conversation) closeAttachmentPreview();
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
	return <AttachmentPreview key={state.opened} items={state.items} initialIndex={state.index} trigger={state.trigger} fallback={state.fallback} />;
}

const ZOOM_STEP = 1.5;
const ICON_BUTTON = "ghost flex size-8 shrink-0 items-center justify-center rounded-lg p-0 text-fg-2 hover:text-fg disabled:opacity-40";

const extensionOf = (dataUrl: string): string => /^data:image\/(png|jpeg|gif|webp);/.exec(dataUrl)?.[1]?.replace("jpeg", "jpg") ?? "png";

function AttachmentPreview({ items, initialIndex, trigger, fallback }: { items: readonly PreviewItem[]; initialIndex: number; trigger: HTMLElement | null; fallback: HTMLElement | null }) {
	const t = useT();
	const [index, setIndex] = useState(initialIndex);
	const item = items[index] ?? items[0];
	const [value, retry] = useAttachmentRead(item.read, item.key, true);
	const isImage = item.kind === "image";
	const loadedImage = isImage && typeof value === "string" ? value : null;
	const zoomState = useSharedZoom();
	const zoom = usePinchZoom(loadedImage !== null, zoomState);
	const stage = useRef<HTMLDivElement | null>(null);
	const trapRef = useFocusTrap<HTMLDivElement>({ shouldRestoreFocus: () => !trigger?.isConnected });

	const close = () => {
		closeAttachmentPreview();
		// After the trap lets go: the card that opened it, when it is still there (a live row may have been replaced).
		requestAnimationFrame(() => {
			const target = trigger?.isConnected ? trigger : fallback?.isConnected ? fallback : null;
			target?.focus({ preventScroll: true });
		});
	};
	useEscapeKey(close);

	// Every attachment is read at once: a live row's own records go once its turn ends, the session's copy stays.
	useEffect(() => {
		for (const each of items) void each.read();
	}, [items]);

	useEffect(() => {
		zoomState.setAnimated(false);
		zoomState.setT(IDENTITY);
	}, [index]);

	const go = (step: number) => setIndex((at) => Math.min(items.length - 1, Math.max(0, at + step)));
	const zoomBy = (factor: number) => {
		const box = stage.current?.getBoundingClientRect();
		if (!box || !loadedImage) return;
		const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, zoomState.t.scale * factor));
		zoomState.setAnimated(true);
		zoomState.setT(clampTransform(zoomAt(zoomState.t, 0, 0, scale), box.width, box.height));
	};
	const fit = () => {
		zoomState.setAnimated(true);
		zoomState.setT(IDENTITY);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			event.preventDefault();
			go(event.key === "ArrowLeft" ? -1 : 1);
		} else if (loadedImage && (event.key === "+" || event.key === "=")) {
			event.preventDefault();
			zoomBy(ZOOM_STEP);
		} else if (loadedImage && event.key === "-") {
			event.preventDefault();
			zoomBy(1 / ZOOM_STEP);
		} else if (loadedImage && event.key === "0") {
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
		void copyTextToClipboard(value).then((copied) => (copied ? toast.success(t("harness.previewCopied")) : toast.error(t("harness.previewCopyFailed"))));
	};

	return createPortal(
		<div
			className="dev3-ui fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3 sm:p-8"
			onMouseDown={(event) => event.target === event.currentTarget && close()}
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
				<header className="flex items-center gap-1 border-b border-edge py-2 pe-2 ps-4">
					<div className="me-auto min-w-0">
						<h2 className="truncate text-sm font-semibold text-fg" data-testid="harness-attachment-preview-label">{item.label}</h2>
						{item.facts && <p className="truncate text-xs tabular-nums text-fg-2">{item.facts}</p>}
					</div>
					{items.length > 1 && (
						<>
							<button type="button" onClick={() => go(-1)} disabled={index === 0} aria-label={t("harness.previewPrevious")} title={t("harness.previewPrevious")} className={ICON_BUTTON} data-testid="harness-attachment-preview-prev">
								<HarnessIcon name="chevron-left" className="size-4" />
							</button>
							<span className="px-1 text-xs tabular-nums text-fg-2" aria-live="polite" data-testid="harness-attachment-preview-position">
								{t("harness.previewPosition", { n: String(index + 1), total: String(items.length) })}
							</span>
							<button type="button" onClick={() => go(1)} disabled={index === items.length - 1} aria-label={t("harness.previewNext")} title={t("harness.previewNext")} className={ICON_BUTTON} data-testid="harness-attachment-preview-next">
								<HarnessIcon name="chevron-right" className="size-4" />
							</button>
							<span aria-hidden="true" className="mx-1 h-5 w-px bg-edge" />
						</>
					)}
					{isImage ? (
						<>
							<button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} disabled={!loadedImage || zoomState.t.scale <= MIN_SCALE} aria-label={t("harness.previewZoomOut")} title={t("harness.previewZoomOut")} className={ICON_BUTTON}>
								<HarnessIcon name="zoom-out" className="size-4" />
							</button>
							<button type="button" onClick={() => zoomBy(ZOOM_STEP)} disabled={!loadedImage || zoomState.t.scale >= MAX_SCALE} aria-label={t("harness.previewZoomIn")} title={t("harness.previewZoomIn")} className={ICON_BUTTON} data-testid="harness-attachment-preview-zoom-in">
								<HarnessIcon name="zoom-in" className="size-4" />
							</button>
							<button type="button" onClick={fit} disabled={!zoom.zoomed} aria-label={t("harness.previewFit")} title={t("harness.previewFit")} className={ICON_BUTTON}>
								<HarnessIcon name="scan" className="size-4" />
							</button>
							<button type="button" onClick={download} disabled={!loadedImage} aria-label={t("imageViewer.download")} title={t("imageViewer.download")} className={ICON_BUTTON}>
								<HarnessIcon name="arrow-down-to-line" className="size-4" />
							</button>
						</>
					) : (
						<button type="button" onClick={copy} disabled={typeof value !== "string"} aria-label={t("harness.previewCopy")} title={t("harness.previewCopy")} className={ICON_BUTTON} data-testid="harness-attachment-preview-copy">
							<HarnessIcon name="copy" className="size-4" />
						</button>
					)}
					<button type="button" onClick={close} aria-label={t("harness.previewClose")} title={t("harness.previewClose")} className={ICON_BUTTON} data-testid="harness-attachment-preview-close">
						<HarnessIcon name="x" className="size-4" />
					</button>
				</header>
				<PreviewBody item={item} value={value} onRetry={retry} stage={stage} zoom={zoom} />
			</div>
		</div>,
		document.body,
	);
}

function PreviewBody({ item, value, onRetry, stage, zoom }: { item: PreviewItem; value: AttachmentRead | undefined; onRetry: () => void; stage: React.MutableRefObject<HTMLDivElement | null>; zoom: ReturnType<typeof usePinchZoom> }) {
	const t = useT();
	const message = (text: string) => (
		<div className="flex min-h-[12rem] flex-1 items-center justify-center p-6 text-center text-sm text-fg-2 text-pretty" data-testid="harness-attachment-preview-state">
			{text}
		</div>
	);
	if (value === undefined) return message(t("images.loading"));
	if (value === null) return message(t(item.kind === "image" ? "harness.imageGone" : "harness.pastedGone"));
	if (value === READ_FAILED) {
		return (
			<div className="flex min-h-[12rem] flex-1 flex-col items-center justify-center gap-2 p-6 text-sm text-fg-2" data-testid="harness-attachment-preview-state">
				<p>{t("harness.readFailedPanel")}</p>
				<button type="button" onClick={onRetry} className="flex items-center gap-1.5 px-2.5 py-1 text-xs">
					<HarnessIcon name="refresh-cw" className="size-3.5" />
					{t("harness.retry")}
				</button>
			</div>
		);
	}
	if (item.kind === "pasted") {
		// Plain text in a text node: whatever the paste holds, nothing in it is ever parsed as markup.
		return (
			<div className="min-h-0 flex-1 overflow-auto bg-base">
				<pre className="mx-auto max-w-[110ch] whitespace-pre-wrap break-words p-4 font-mono text-xs text-fg" data-testid="harness-attachment-preview-text">
					{value}
				</pre>
			</div>
		);
	}
	return (
		<div
			ref={(node) => {
				stage.current = node;
				zoom.setNode(node);
			}}
			className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden bg-base p-3"
			data-testid="harness-attachment-preview-stage"
		>
			<img
				src={value}
				alt={item.label}
				draggable={false}
				style={{ transform: zoom.transform, transition: zoom.animated ? "transform 150ms cubic-bezier(0.2, 0, 0, 1)" : "none" }}
				className={`img-edge max-h-full max-w-full select-none rounded-md object-contain will-change-transform ${zoom.zoomed ? "cursor-grab" : "cursor-zoom-in"}`}
				data-testid="harness-attachment-preview-image"
			/>
		</div>
	);
}
