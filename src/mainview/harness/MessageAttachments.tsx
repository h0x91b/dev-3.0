import type { HarnessMessageImage, HarnessPastedPart, HarnessPendingSource } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { openAttachmentPreview, type PreviewItem } from "./AttachmentPreview";
import { messageImageUrl, pendingImageUrl } from "./composer-images";
import { messagePastedText, pendingPastedText } from "./composer-pastes";
import { ATTACHMENT_CARD, ImageCard, imageFacts, OPENABLE_CARD } from "./MessageImages";
import { PastedTextLabel, PasteFoldedMark, pasteSize } from "./MessagePastes";
import { pendingSourceKey } from "./read-cache";

interface MessageAttachmentsProps {
	projectId: string;
	taskId: string;
	/** A stored message's entry: its attachments are read from the session. */
	entryId?: string;
	/** A message the session has not stored yet (a steer, the running prompt): read from the host's own records. */
	pending?: HarnessPendingSource;
	pasted: readonly HarnessPastedPart[];
	folded?: ReadonlySet<number>;
	/** A stored message's images (A1). */
	images?: readonly HarnessMessageImage[];
	/** The running prompt's images as this window sent them. */
	sent?: readonly string[];
	/** How many images a pending message carries. */
	count?: number;
	/** Which of the images this row shows, by position (end excluded), when a turn's other rows show the rest. */
	range?: readonly [number, number];
}

type Card = { item: PreviewItem; paste?: HarnessPastedPart };

/**
 * The pasted texts and images on a user message, as one wrapping row of cards. An image opens the task's media viewer
 * with the row's other images beside it; a pasted text opens the attachment preview. A message with no source to read from (a recovery's
 * preview) shows its image count, as before.
 */
export function MessageAttachments({ projectId, taskId, entryId, pending, pasted, folded, images, sent, count = 0, range }: MessageAttachmentsProps) {
	const t = useT();
	const scope = entryId ? `m:${entryId}` : pending ? pendingSourceKey(pending) : null;
	const cards: Card[] = [];
	pasted.forEach((part, position) => {
		if (!scope) return;
		const read = entryId ? () => messagePastedText(projectId, taskId, entryId, part.index) : () => pendingPastedText(projectId, taskId, pending as HarnessPendingSource, part.index);
		cards.push({ paste: part, item: { key: `${projectId}/${taskId}/${scope}/pasted/${part.index}`, kind: "pasted", label: t("harness.pastedTextLabel", { n: String(position + 1) }), facts: pasteSize(t, part.lines, part.chars), read } });
	});
	const imageLabel = (position: number) => t("harness.imageLabel", { n: String(position + 1) });
	const shown = (position: number) => !range || (position >= range[0] && position < range[1]);
	if (entryId && images?.length) {
		images.forEach((image, position) => {
			if (!shown(position)) return;
			cards.push({ item: { key: `${projectId}/${taskId}/${scope}/image/${image.index}`, kind: "image", label: imageLabel(position), facts: imageFacts(image) || undefined, inChat: { projectId, taskId, image: { of: "message", entryId, index: image.index } }, read: () => messageImageUrl(projectId, taskId, entryId, image.index) } });
		});
	} else if (sent?.length) {
		sent.forEach((url, position) => {
			if (!shown(position)) return;
			cards.push({ item: { key: `${projectId}/${taskId}/${scope ?? "sent"}/image/${position}`, kind: "image", label: imageLabel(position), ...(pending && { inChat: { projectId, taskId, image: { of: "pending", source: pending, index: position } } }), read: () => Promise.resolve(url) } });
		});
	} else if (pending && count > 0) {
		for (let index = 0; index < count; index++) {
			if (!shown(index)) continue;
			cards.push({ item: { key: `${projectId}/${taskId}/${scope}/image/${index}`, kind: "image", label: imageLabel(index), inChat: { projectId, taskId, image: { of: "pending", source: pending, index } }, read: () => pendingImageUrl(projectId, taskId, pending, index) } });
		}
	}
	const items = cards.map((card) => card.item);
	const open = (index: number) => (trigger: HTMLElement) => openAttachmentPreview(items, index, trigger);
	const unreadPastes = scope ? [] : pasted;
	const uncarded = range ? range[1] - range[0] : count;
	const countOnly = uncarded > 0 && !cards.some((card) => card.item.kind === "image");
	if (cards.length === 0 && unreadPastes.length === 0 && !countOnly) return null;
	return (
		<div className="contents" data-testid="harness-message-attachments-cards">
			{cards.map((card, index) =>
				card.paste ? (
					<button
						key={card.item.key}
						type="button"
						onClick={(event) => open(index)(event.currentTarget)}
						aria-haspopup="dialog"
						aria-label={`${card.item.label}: ${card.item.facts} · ${t("harness.pasteView")}`}
						tabIndex={0}
						className={`group/paste ${OPENABLE_CARD}`}
						data-testid="harness-message-paste"
					>
						<PastedTextLabel lines={card.paste.lines} chars={card.paste.chars} name={pasted.length > 1 ? card.item.label : undefined} action={t("harness.pasteView")} />
						{folded?.has(card.paste.index) && <PasteFoldedMark />}
					</button>
				) : (
					<ImageCard key={card.item.key} item={card.item} measure={!entryId} onOpen={open(index)} />
				),
			)}
			{unreadPastes.map((part) => (
				<span key={part.index} className={ATTACHMENT_CARD} data-testid="harness-message-paste">
					<PastedTextLabel lines={part.lines} chars={part.chars} />
				</span>
			))}
			{countOnly && (
				<p className="flex h-12 items-center text-xs text-fg-2" data-testid="harness-message-images">
					{t.plural("harness.imagesSent", uncarded)}
				</p>
			)}
		</div>
	);
}
