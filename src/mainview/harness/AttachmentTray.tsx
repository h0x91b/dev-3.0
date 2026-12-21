import { useState } from "react";
import { MAX_MESSAGE_CHARS, MAX_PROMPT_PASTES } from "../../shared/harness-conversation";
import type { TranslationKey } from "../i18n";
import { currentLocale, useT } from "../i18n";
import { IMAGE_LIMITS, type TrayRefusal, imageSrc, type TrayImage } from "./composer-images";
import type { TrayPaste, WindowRefusal } from "./composer-pastes";
import { formatTokens, formatTokensDown } from "./composer-commands";
import { PastedTextLabel } from "./MessagePastes";
import { formatBytes } from "../utils/formatBytes";
import { TRAY_REMOVE_ICON_TOUCH, TRAY_REMOVE_TOUCH, TRAY_GAP_TOUCH } from "./touch-target";

const REFUSAL_KEY: Record<TrayRefusal, TranslationKey> = {
	type: "harness.imageRefusedType",
	pdf: "harness.fileRefusedPdf",
	unavailable: "harness.fileRefusedUnavailable",
	drawer: "harness.fileRefusedDrawer",
	count: "harness.imageRefusedCount",
	size: "harness.imageRefusedSize",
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
	return { max: String(IMAGE_LIMITS.count), size: String(reason === "total" ? IMAGE_LIMITS.totalMb : IMAGE_LIMITS.eachMb) };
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

/** One look for every tray item: a small card, its remove button in the corner. */
const TRAY_CARD = "relative flex h-12 max-w-[15rem] shrink-0 items-center gap-2 rounded-xl border border-edge bg-elevated pe-7";

/** An attached image as a card: the thumbnail, then its name, pixel size and file size. */
function TrayImageCard({ image, label, onRemove }: { image: TrayImage; label: string; onRemove: () => void }) {
	const [size, setSize] = useState<{ width: number; height: number } | null>(null);
	const detail = [size ? `${size.width} × ${size.height}` : null, formatBytes(image.bytes)].filter(Boolean).join(" · ");
	return (
		<li className={`${TRAY_CARD} ps-1.5`} title={image.name} data-testid="harness-tray-image">
			<img
				src={imageSrc(image)}
				alt={label}
				onLoad={(e) => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
				className="img-edge size-9 shrink-0 rounded-md object-cover"
			/>
			<span className="flex min-w-0 flex-col text-xs leading-tight">
				<span className="truncate font-medium text-fg">{image.name}</span>
				<span className="truncate tabular-nums text-fg-2">{detail}</span>
			</span>
			<RemoveButton label={label} onClick={onRemove} />
		</li>
	);
}

/** The first lines of a paste, for the chip's tooltip. */
const preview = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text);

/**
 * What a message will carry, above the message box: pasted text as chips (A2), then images (A1). It also says what
 * stayed out and why, and warns when the chosen model cannot see images: pi would only swap each one for a note the
 * user never sees.
 */
export function AttachmentTray({ images, pastes, refused, tooBig = null, blindModel, onRemoveImage, onRemovePaste }: {
	images: readonly TrayImage[];
	pastes: readonly TrayPaste[];
	refused: readonly TrayRefusal[];
	/** The draft is too big for the chosen model's context: Send waits, and this says why. */
	tooBig?: WindowRefusal | null;
	blindModel: string | null;
	onRemoveImage: (key: string) => void;
	onRemovePaste: (key: string) => void;
}) {
	const t = useT();
	if (images.length === 0 && pastes.length === 0 && refused.length === 0 && !tooBig) return null;
	return (
		<div className="flex flex-col gap-1.5" data-testid="harness-attachment-tray">
			{(images.length > 0 || pastes.length > 0) && (
				<ul className={`flex flex-wrap gap-x-1.5 gap-y-3 ${TRAY_GAP_TOUCH}`} aria-label={t("harness.attachments")}>
					{pastes.map((paste, position) => {
						const label = t("harness.pastedTextLabel", { n: String(position + 1) });
						return (
							<li key={paste.key} className={`${TRAY_CARD} ps-2`} title={preview(paste.text)} data-testid="harness-tray-paste">
								<PastedTextLabel lines={paste.lines} chars={paste.text.length} />
								<RemoveButton label={label} onClick={() => onRemovePaste(paste.key)} />
							</li>
						);
					})}
					{images.map((image, position) => (
						<TrayImageCard key={image.key} image={image} label={t("harness.imageLabel", { n: String(position + 1) })} onRemove={() => onRemoveImage(image.key)} />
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
