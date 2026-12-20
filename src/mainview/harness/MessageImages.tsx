import { useContext, useEffect, useRef, useState } from "react";
import { type AttachmentRead, READ_FAILED, useAttachmentRead } from "./read-cache";
import type { HarnessMessageImage } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { messageImageUrl } from "./composer-images";
import { InlineToolsContext, itemPanelId, openHarnessItem, useItemInFront, useItemTabsAvailable } from "./item-tabs";
import { TOUCH_TARGET } from "./touch-target";

/** The item id of a stored message's image: no call id can look like it. */
export const messageImageItemId = (entryId: string, index: number): string => `image:${entryId}/${index}`;

/** A stored image's data URL once its row nears the screen: a long history never reads every image at once. */
export function useMessageImage(projectId: string, taskId: string, entryId: string, index: number, wanted: boolean): [AttachmentRead | undefined, () => void] {
	return useAttachmentRead(() => messageImageUrl(projectId, taskId, entryId, index), `${projectId}/${taskId}/${entryId}/${index}`, wanted);
}

/** A read that failed, unlike a gone one, says so and retries on click (review 2693 n2). */
export function RetryIcon({ className = "size-5" }: { className?: string }) {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
			<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5" />
		</svg>
	);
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

const THUMB = "img-edge size-16 rounded-md object-cover";

function StoredThumb({ projectId, taskId, entryId, at, image, position }: { projectId: string; taskId: string; entryId: string; at?: string; image: HarnessMessageImage; position: number }) {
	const t = useT();
	const [ref, near] = useNearScreen<HTMLButtonElement>();
	const [url, retry] = useMessageImage(projectId, taskId, entryId, image.index, near);
	const failed = url === READ_FAILED;
	const itemId = messageImageItemId(entryId, image.index);
	const tabsAvailable = useItemTabsAvailable(taskId);
	const inTab = useContext(InlineToolsContext);
	const asTab = tabsAvailable && !inTab;
	const selected = useItemInFront(taskId, itemPanelId(taskId, itemId)) && asTab;
	const [inline, setInline] = useState(false);
	const label = t("harness.imageLabel", { n: String(position + 1) });
	const open = (event: React.MouseEvent<HTMLButtonElement>) => {
		if (failed) return retry();
		const item = { id: itemId, name: "image", args: {}, state: "done" as const, projectId, taskId, kind: "image" as const, image: { entryId, index: image.index, position, at } };
		if (asTab && openHarnessItem(item, { from: event.currentTarget, keyboard: event.detail === 0 })) return;
		setInline((value) => !value);
	};
	return (
		<>
			<button
				ref={ref}
				type="button"
				onClick={open}
				aria-label={url === null ? `${label}: ${t("harness.imageGone")}` : failed ? `${label}: ${t("harness.readFailed")}` : label}
				aria-current={selected || undefined}
				aria-expanded={asTab ? undefined : inline}
				className={`ghost shrink-0 rounded-md p-0 ${selected ? "ring-2 ring-accent/60" : ""} ${TOUCH_TARGET}`}
				data-testid="harness-message-image"
			>
				{typeof url === "string" ? (
					<img src={url} alt="" className={THUMB} />
				) : failed ? (
					<span title={t("harness.readFailed")} className="flex size-16 items-center justify-center rounded-md border border-edge bg-raised text-fg-2" data-testid="harness-message-image-failed">
						<RetryIcon />
					</span>
				) : url === null ? (
					// Gone from the session: unlike the loading box, it says so (review 2693 N2).
					<span title={t("harness.imageGone")} className="flex size-16 items-center justify-center rounded-md border border-dashed border-edge-active text-fg-muted" data-testid="harness-message-image-gone">
						<svg viewBox="0 0 16 16" aria-hidden="true" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
							<rect x="2.5" y="3" width="11" height="10" rx="1.5" />
							<path d="M2.5 10.5l3-3 2.5 2.5M3 3.5l10 9" />
						</svg>
					</span>
				) : (
					<span aria-hidden="true" className="block size-16 rounded-md border border-edge bg-raised" />
				)}
			</button>
			{inline && !asTab && typeof url === "string" && <img src={url} alt={label} className="img-edge basis-full rounded-md" data-testid="harness-message-image-inline" />}
		</>
	);
}

/**
 * The images on a user message, under its text (A1). Stored ones load as their row nears the screen and open
 * as a dock tab, like a tool row; the running turn's prompt shows what this window sent, or how many when it
 * was another window.
 */
export function MessageImages({ projectId, taskId, entryId, at, images, sent, count = 0 }: { projectId: string; taskId: string; entryId?: string; at?: string; images?: readonly HarnessMessageImage[]; sent?: readonly string[]; count?: number }) {
	const t = useT();
	if (entryId && images?.length) {
		return (
			<div className="flex flex-wrap gap-2 pt-1" data-testid="harness-message-images">
				{images.map((image, position) => (
					<StoredThumb key={image.index} projectId={projectId} taskId={taskId} entryId={entryId} at={at} image={image} position={position} />
				))}
			</div>
		);
	}
	if (sent?.length) {
		return (
			<div className="flex flex-wrap gap-2 pt-1" data-testid="harness-message-images">
				{sent.map((url, position) => (
					<img key={position} src={url} alt={t("harness.imageLabel", { n: String(position + 1) })} className={THUMB} />
				))}
			</div>
		);
	}
	if (count > 0) {
		return (
			<p className="pt-1 text-xs text-fg-2" data-testid="harness-message-images">
				{t.plural("harness.imagesSent", count)}
			</p>
		);
	}
	return null;
}

/** An image's dock tab: the whole image, fitted to the panel. */
export function MessageImagePanel({ projectId, taskId, entryId, index, label }: { projectId: string; taskId: string; entryId: string; index: number; label: string }) {
	const t = useT();
	const [url, retry] = useMessageImage(projectId, taskId, entryId, index, true);
	if (url === undefined) return null;
	if (url === null) return <p className="text-sm text-fg-2">{t("harness.imageGone")}</p>;
	if (url === READ_FAILED) return <ReadFailed onRetry={retry} />;
	return <img src={url} alt={label} className="img-edge mx-auto max-h-full max-w-full rounded-md object-contain" data-testid="harness-image-panel" />;
}

/** A dock tab whose read failed: the reason and a retry, never "gone". */
export function ReadFailed({ onRetry }: { onRetry: () => void }) {
	const t = useT();
	return (
		<div className="flex flex-col items-start gap-2 text-sm text-fg-2" data-testid="harness-read-failed">
			<p className="text-pretty">{t("harness.readFailedPanel")}</p>
			<button type="button" onClick={onRetry} className="flex items-center gap-1.5 px-2.5 py-1 text-xs">
				<RetryIcon className="size-3.5" />
				{t("harness.retry")}
			</button>
		</div>
	);
}
