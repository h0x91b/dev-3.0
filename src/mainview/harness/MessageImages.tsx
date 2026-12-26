import { useContext, useEffect, useRef, useState } from "react";
import { chatImageVersion, storedReplyMedia } from "../../shared/reply-media";
import { READ_FAILED, READ_REMOVED, useAttachmentRead } from "./read-cache";
import type { HarnessMessageImage } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import type { PreviewItem } from "./AttachmentPreview";
import { base64Bytes } from "./composer-images";
import { openMediaComments, TaskMediaContext } from "./reply-media";
import { TOUCH_TARGET } from "./touch-target";
import { formatBytes } from "../utils/formatBytes";
import { HarnessIcon } from "./HarnessIcon";

/** One look for an attachment on a sent message, the composer tray's card: a thumbnail, then its name over its facts. */
export const ATTACHMENT_CARD = "flex h-12 max-w-[15rem] shrink-0 items-center gap-2 rounded-xl border border-edge bg-elevated ps-1.5 pe-3 text-start";

/** A card that opens the attachment preview. */
export const OPENABLE_CARD = `ghost ${ATTACHMENT_CARD} transition-colors hover:border-accent/50 ${TOUCH_TARGET}`;

/** "1440 × 900 · 212 KB": what the host could tell of an image. */
export function imageFacts(image: Pick<HarnessMessageImage, "width" | "height" | "bytes">): string {
	return [image.width && image.height ? `${image.width} × ${image.height}` : null, image.bytes ? formatBytes(image.bytes) : null].filter(Boolean).join(" · ");
}

export function useNearScreen<T extends Element>(): [React.RefObject<T | null>, boolean] {
	const ref = useRef<T>(null);
	const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
	useEffect(() => {
		const node = ref.current;
		if (near || !node) return;
		const observer = new IntersectionObserver((entries) => {
			if (entries.some((entry) => entry.isIntersecting)) {
				setNear(true);
				observer.disconnect();
			}
		}, { rootMargin: "400px 0px" });
		observer.observe(node);
		return () => observer.disconnect();
	}, [near]);
	return [ref, near];
}

/** Comments still open on one of the chat's own pictures, by its copy in the task's Media. */
function usePictureComments({ inChat }: PreviewItem): number {
	const { media, review } = useContext(TaskMediaContext);
	return inChat ? openMediaComments(review, storedReplyMedia(media, chatImageVersion(inChat.taskId, inChat.image))?.id) : 0;
}

/** The dark chip the media viewer lays on a picture: how many comments on it are open. Its parent is `relative`. */
export function CommentsChip({ count, className = "absolute end-2 top-2" }: { count: number; className?: string }) {
	const t = useT();
	if (count === 0) return null;
	const label = t.plural("harness.mediaOpenComments", count);
	return (
		<span role="img" aria-label={label} title={label} className={`pointer-events-none inline-flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-xs font-semibold tabular-nums text-white ${className}`} data-testid="harness-media-comments">
			<HarnessIcon name="message-square-text" className="size-3.5" />
			{count}
		</span>
	);
}

export const PictureComments = ({ item }: { item: PreviewItem }) => <CommentsChip count={usePictureComments(item)} />;

// The card's thumbnail: a screen's shape, so a screenshot reads as one.
const CARD_THUMB = "h-9 w-12 shrink-0 rounded-md";

/**
 * An image card on a sent message. Its thumbnail loads as the row nears the screen, through the same read the
 * preview uses. One not stored yet (`measure`), which the host gave no facts for, says its size once it has loaded.
 */
export function ImageCard({ item, measure = false, onOpen }: { item: PreviewItem; measure?: boolean; onOpen: (trigger: HTMLElement) => void }) {
	const t = useT();
	const [ref, near] = useNearScreen<HTMLButtonElement>();
	const [url, retry] = useAttachmentRead(item.read, item.key, near);
	const comments = usePictureComments(item);
	const [measured, setMeasured] = useState<string | null>(null);
	const failed = url === READ_FAILED;
	const removed = url === READ_REMOVED;
	const missing = removed ? t("harness.imageRemoved") : url === null ? t("harness.imageGone") : null;
	const facts = item.facts || measured || "";
	const measureLoaded = (img: HTMLImageElement) => {
		if (!measure || item.facts || typeof url !== "string" || !img.naturalWidth) return;
		const data = url.slice(url.indexOf(",") + 1);
		setMeasured(imageFacts({ width: img.naturalWidth, height: img.naturalHeight, bytes: base64Bytes(data) }));
	};
	return (
		<button
			ref={ref}
			type="button"
			onClick={(event) => {
				if (failed) retry();
				onOpen(event.currentTarget);
			}}
			aria-haspopup="dialog"
			aria-label={missing ? `${item.label}: ${missing}` : failed ? `${item.label}: ${t("harness.readFailedPanel")}` : facts ? `${item.label}: ${facts}` : item.label}
			className={OPENABLE_CARD}
			data-testid="harness-message-image"
		>
			{typeof url === "string" ? (
				<img src={url} alt="" onLoad={(event) => measureLoaded(event.currentTarget)} className={`img-edge object-cover ${CARD_THUMB}`} />
			) : failed ? (
				<span title={t("harness.readFailedPanel")} className={`flex items-center justify-center bg-raised text-fg-2 ${CARD_THUMB}`} data-testid="harness-message-image-failed">
					<HarnessIcon name="refresh-cw" className="size-4" />
				</span>
			) : missing ? (
				// Unlike the loading box, it says so (review 2693 N2).
				<span title={missing} className={`flex items-center justify-center border border-dashed border-edge-active text-fg-muted ${CARD_THUMB}`} data-testid="harness-message-image-gone">
					<HarnessIcon name="file-x" className="size-4" />
				</span>
			) : (
				<span aria-hidden="true" className={`block bg-raised ${CARD_THUMB}`} />
			)}
			<span className="flex min-w-0 flex-col text-xs leading-tight">
				<span className="truncate font-semibold text-fg">{item.label}</span>
				{removed && <span className="truncate text-fg-2" title={missing ?? undefined} data-testid="harness-message-image-removed">{t("harness.imageRemovedShort")}</span>}
				{!removed && facts && <span className="truncate tabular-nums text-fg-2" data-testid="harness-message-image-facts">{facts}</span>}
			</span>
			<CommentsChip count={comments} className="shrink-0" />
		</button>
	);
}
