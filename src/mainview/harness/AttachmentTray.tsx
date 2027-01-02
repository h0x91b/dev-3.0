import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { MAX_MESSAGE_CHARS, MAX_PROMPT_PASTES } from "../../shared/harness-conversation";
import type { TranslationKey } from "../i18n";
import { currentLocale, useT } from "../i18n";
import { IMAGE_LIMITS, type TrayRefusal, imageSrc, type TrayImage } from "./composer-images";
import type { TrayPaste, WindowRefusal } from "./composer-pastes";
import { formatTokens, formatTokensDown } from "./composer-commands";
import { PastedTextLabel, pasteSize } from "./MessagePastes";
import { openAttachmentPreview, type PreviewItem, takeParkedEdit } from "./AttachmentPreview";
import { plainRefs } from "../../shared/task-refs";
import { HarnessIcon } from "./HarnessIcon";
import { NEWS_QUOTES_ID, NewsQuote } from "./NewsQuote";
import { formatBytes } from "../utils/formatBytes";
import { ROUND_HIT_TARGET, TRAY_REMOVE_ICON_TOUCH, TRAY_REMOVE_TOUCH, TRAY_GAP_TOUCH } from "./touch-target";

const REFUSAL_KEY: Record<TrayRefusal, TranslationKey> = {
	unavailable: "harness.fileRefusedUnavailable",
	drawer: "harness.fileRefusedDrawer",
	count: "harness.imageRefusedCount",
	total: "harness.imageRefusedTotal",
	unreadable: "harness.attachmentRefusedUnreadable",
	gone: "harness.attachmentRefusedGone",
	pasteCount: "harness.pasteRefusedCount",
	pasteTotal: "harness.pasteRefusedTotal",
	messageTotal: "harness.messageRefusedTotal",
	cleared: "harness.attachmentsCleared",
};

function refusalParams(reason: TrayRefusal): Record<string, string> {
	if (reason === "pasteCount") return { max: String(MAX_PROMPT_PASTES) };
	if (reason === "pasteTotal" || reason === "messageTotal") return { max: new Intl.NumberFormat(currentLocale()).format(MAX_MESSAGE_CHARS) };
	return { max: String(IMAGE_LIMITS.count), size: String(IMAGE_LIMITS.totalMb) };
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
	const t = useT();
	return (
		<button
			type="button"
			onClick={onClick}
			aria-label={t("harness.removeAttachment", { name: label })}
			title={t("harness.removeAttachment", { name: label })}
			className={`ghost absolute -end-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full !bg-overlay p-0 text-fg shadow-sm after:absolute after:-inset-x-3 after:-bottom-3 after:-top-1.5 after:content-[''] ${TRAY_REMOVE_TOUCH}`}
			data-testid="harness-tray-remove"
		>
			<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 ${TRAY_REMOVE_ICON_TOUCH}`} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
				<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
			</svg>
		</button>
	);
}

/** The card's content as one button, opening the preview: the remove button stays its own target. */
const OPEN_IN_CARD = "ghost flex h-full min-w-0 items-center gap-2 !rounded-lg !border-0 !bg-transparent !p-0 text-start hover:!translate-y-0";

/** One look for every tray item: a small card, its remove button in the corner. */
const TRAY_CARD = "relative flex h-12 max-w-[15rem] shrink-0 items-center gap-2 rounded-xl border border-edge bg-elevated pe-7";

/** An attached image as a card: the thumbnail, then its name, pixel size and file size. */
function TrayImageCard({ image, label, onOpen, onRemove }: { image: TrayImage; label: string; onOpen: (trigger: HTMLElement) => void; onRemove: () => void }) {
	const [size, setSize] = useState<{ width: number; height: number } | null>(null);
	const detail = [size ? `${size.width} × ${size.height}` : null, formatBytes(image.bytes)].filter(Boolean).join(" · ");
	return (
		<li className={`${TRAY_CARD} ps-1.5`} title={image.name} data-testid="harness-tray-image">
			<button type="button" onClick={(e) => onOpen(e.currentTarget)} aria-haspopup="dialog" aria-label={`${label}: ${detail}`} className={OPEN_IN_CARD} data-testid="harness-tray-open">
				<img
					src={imageSrc(image)}
					alt=""
					onLoad={(e) => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
					className="img-edge size-9 shrink-0 rounded-md object-cover"
				/>
				<span className="flex min-w-0 flex-col text-xs leading-tight">
					<span className="truncate font-medium text-fg">{image.name}</span>
					<span className="truncate tabular-nums text-fg-2">{detail}</span>
				</span>
			</button>
			<RemoveButton label={label} onClick={onRemove} />
		</li>
	);
}

/** Enter still held from the editor's Save repeats on the card focus came back to: it must not open it again. */
const ignoreHeldEnter = (event: KeyboardEvent) => event.repeat && event.key === "Enter" && event.preventDefault();

/** The first lines of a paste, for the chip's tooltip. */
const preview = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text);

/**
 * What a message will carry, above the message box: pasted text as chips (A2), then images (A1). It also says what
 * stayed out and why, and warns when the chosen model cannot see images: pi would only swap each one for a note the
 * user never sees.
 */
export function AttachmentTray({ projectId, taskId, images, pastes: all, refused, tooBig = null, blindModel, onRemoveImage, onRemovePaste, onEditPaste }: {
	/** The chat the draft belongs to. */
	projectId: string;
	taskId: string;
	images: readonly TrayImage[];
	pastes: readonly TrayPaste[];
	refused: readonly TrayRefusal[];
	/** The draft is too big for the chosen model's context: Send waits, and this says why. */
	tooBig?: WindowRefusal | null;
	blindModel: string | null;
	onRemoveImage: (key: string) => void;
	onRemovePaste: (key: string) => void;
	/** Puts an edited text in that paste's place; false when the draft no longer holds it, or is on its way out. */
	onEditPaste: (key: string, text: string) => boolean;
}) {
	const t = useT();
	/** As `data-conversation` names it. */
	const conversation = `${projectId}/${taskId}`;
	const quotes = all.filter((paste) => paste.news);
	const pastes = all.filter((paste) => !paste.news);
	const list = useRef<HTMLUListElement>(null);
	// The popup outlives the render that opened it: its Save must reach the draft as it is then.
	const actions = useRef({ onEditPaste, onRemovePaste });
	actions.current = { onEditPaste, onRemovePaste };
	const pasteItem = (key: string, label: string, text: string): PreviewItem => ({
		key: `tray:${key}`,
		kind: "pasted",
		label,
		read: () => Promise.resolve(text),
		edit: { save: (edited) => actions.current.onEditPaste(key, edited), remove: () => actions.current.onRemovePaste(key) },
	});
	// The draft's own bytes: nothing is read from the host before the message is sent.
	const previews: PreviewItem[] = [
		...pastes.map((paste, position) => pasteItem(paste.key, t("harness.pastedTextLabel", { n: String(position + 1) }), paste.text)),
		...images.map((image, position): PreviewItem => ({ key: `tray:${image.key}`, kind: "image", label: t("harness.imageLabel", { n: String(position + 1) }), read: () => Promise.resolve(imageSrc(image)) })),
	];
	const open = (index: number) => (trigger: HTMLElement) => openAttachmentPreview(previews, index, trigger);
	const resume = useRef(() => {});
	resume.current = () => {
		const edit = takeParkedEdit(conversation);
		if (!edit) return;
		const at = previews.findIndex((item) => item.key === edit.key);
		const card = list.current?.querySelectorAll<HTMLElement>("[data-testid=harness-tray-open]")[at] ?? null;
		// Its paste left the draft meanwhile: the edit still opens, says so on Save, and can be copied.
		if (at < 0) openAttachmentPreview([pasteItem(edit.key.slice("tray:".length), edit.label, "")], 0, null, { edit, conversation });
		else openAttachmentPreview(previews, at, card, { edit, conversation });
	};
	// An edit left open when the user went to another task opens again with this chat, once its tray is in place.
	useEffect(() => {
		const frame = requestAnimationFrame(() => resume.current());
		return () => cancelAnimationFrame(frame);
	}, [conversation]);
	if (images.length === 0 && all.length === 0 && refused.length === 0 && !tooBig) return null;
	return (
		<div className="flex flex-col gap-1.5" data-testid="harness-attachment-tray">
			{quotes.length > 0 && (
				<ul id={NEWS_QUOTES_ID} className="flex max-h-36 flex-col gap-1.5 overflow-y-auto" aria-label={t("away.quotes")}>
					{quotes.map(({ key, news }) => news && (
						<li key={key} className="flex items-start gap-2 rounded-xl bg-accent/[0.07] py-1.5 pe-1.5 ps-2" data-testid="harness-tray-news">
							<div className="min-w-0 flex-1"><NewsQuote quote={news} projectId={projectId} taskId={taskId} clamp /></div>
							<button type="button" onClick={() => onRemovePaste(key)} aria-label={t("away.quoteRemove", { text: plainRefs(news.text) })} title={t("away.quoteRemoveTitle")} className={`ghost flex size-6 shrink-0 items-center justify-center !rounded-full !p-0 text-fg-2 hover:text-fg ${ROUND_HIT_TARGET}`} data-testid="harness-tray-news-remove">
								<HarnessIcon name="x" className="size-3.5" />
							</button>
						</li>
					))}
				</ul>
			)}
			{(images.length > 0 || pastes.length > 0) && (
				<ul ref={list} className={`flex flex-wrap gap-x-1.5 gap-y-3 ${TRAY_GAP_TOUCH}`} aria-label={t("harness.attachments")}>
					{pastes.map((paste, position) => {
						const label = t("harness.pastedTextLabel", { n: String(position + 1) });
						return (
							<li key={paste.key} className={`${TRAY_CARD} group/paste ps-2 transition-colors hover:border-accent/50`} title={preview(paste.text)} data-testid="harness-tray-paste">
								<button type="button" onClick={(e) => open(position)(e.currentTarget)} aria-haspopup="dialog" onKeyDown={ignoreHeldEnter} tabIndex={0} aria-label={`${label}: ${pasteSize(t, paste.lines, paste.text.length)} · ${t("harness.pasteEdit")}`} className={OPEN_IN_CARD} data-testid="harness-tray-open">
									<PastedTextLabel lines={paste.lines} chars={paste.text.length} name={pastes.length > 1 ? label : undefined} action={t("harness.pasteEdit")} />
								</button>
								<RemoveButton label={label} onClick={() => onRemovePaste(paste.key)} />
							</li>
						);
					})}
					{images.map((image, position) => (
						<TrayImageCard key={image.key} image={image} label={t("harness.imageLabel", { n: String(position + 1) })} onOpen={open(pastes.length + position)} onRemove={() => onRemoveImage(image.key)} />
					))}
				</ul>
			)}
			<div role="status" className="flex flex-col gap-0.5 text-xs">
				{images.length > 0 && blindModel && (
					<p className="text-fg-2 text-pretty" data-testid="harness-images-blind">
						{t("harness.imagesBlind", { model: blindModel })}
					</p>
				)}
				{tooBig && (
					<p className="text-pretty text-danger" data-testid="harness-tray-refused" data-reason="contextWindow">
						{t(tooBig.pasted ? "harness.messageRefusedWindow" : "harness.messageRefusedWindowTyped", { tokens: formatTokens(tooBig.tokens), limit: formatTokensDown(tooBig.limit), window: formatTokens(tooBig.window), model: tooBig.model })}
					</p>
				)}
				{refused.map((reason) => (
					// A cleared draft is a notice, not a refusal of something the user just did.
					<p key={reason} className={`text-pretty ${reason === "cleared" ? "text-fg-2" : "text-danger"}`} data-testid="harness-tray-refused" data-reason={reason}>
						{t(REFUSAL_KEY[reason], refusalParams(reason))}
					</p>
				))}
			</div>
		</div>
	);
}
