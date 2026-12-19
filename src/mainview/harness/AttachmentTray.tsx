import { MAX_MESSAGE_CHARS, MAX_PROMPT_PASTES } from "../../shared/harness-conversation";
import type { TranslationKey } from "../i18n";
import { currentLocale, useT } from "../i18n";
import { IMAGE_LIMITS, type TrayRefusal, imageSrc, type TrayImage } from "./composer-images";
import type { TrayPaste } from "./composer-pastes";
import { PastedTextLabel } from "./MessagePastes";
import { TOUCH_TARGET } from "./touch-target";

const REFUSAL_KEY: Record<TrayRefusal, TranslationKey> = {
	type: "harness.imageRefusedType",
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
			className={`ghost absolute end-1 top-1 flex size-5 items-center justify-center rounded-full !bg-overlay p-0 text-fg shadow-sm ${TOUCH_TARGET}`}
			data-testid="harness-tray-remove"
		>
			<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
				<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
			</svg>
		</button>
	);
}

/** The first lines of a paste, for the chip's tooltip. */
const preview = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text);

/**
 * What a message will carry, above the message box: pasted text as chips (A2), then images (A1). It also says what
 * stayed out and why, and warns when the chosen model cannot see images: pi would only swap each one for a note the
 * user never sees.
 */
export function AttachmentTray({ images, pastes, refused, blindModel, onRemoveImage, onRemovePaste }: {
	images: readonly TrayImage[];
	pastes: readonly TrayPaste[];
	refused: readonly TrayRefusal[];
	blindModel: string | null;
	onRemoveImage: (key: string) => void;
	onRemovePaste: (key: string) => void;
}) {
	const t = useT();
	if (images.length === 0 && pastes.length === 0 && refused.length === 0) return null;
	return (
		<div className="flex flex-col gap-1.5" data-testid="harness-attachment-tray">
			{(images.length > 0 || pastes.length > 0) && (
				<ul className="flex flex-wrap gap-2" aria-label={t("harness.attachments")}>
					{pastes.map((paste, position) => {
						const label = t("harness.pastedTextLabel", { n: String(position + 1) });
						return (
							<li key={paste.key} className="relative flex h-14 max-w-[14rem] shrink-0 items-center rounded-md border border-edge bg-raised pe-7 ps-2.5" title={preview(paste.text)} data-testid="harness-tray-paste">
								<PastedTextLabel lines={paste.lines} chars={paste.text.length} />
								<RemoveButton label={label} onClick={() => onRemovePaste(paste.key)} />
							</li>
						);
					})}
					{images.map((image, position) => {
						const label = t("harness.imageLabel", { n: String(position + 1) });
						return (
							<li key={image.key} className="relative size-14 shrink-0" data-testid="harness-tray-image">
								<img src={imageSrc(image)} alt={label} title={image.name} className="img-edge size-full rounded-md object-cover" />
								<RemoveButton label={label} onClick={() => onRemoveImage(image.key)} />
							</li>
						);
					})}
				</ul>
			)}
			<div role="status" className="flex flex-col gap-0.5 text-xs">
				{images.length > 0 && blindModel && (
					<p className="text-fg-2 text-pretty" data-testid="harness-images-blind">
						{t("harness.imagesBlind", { model: blindModel })}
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
