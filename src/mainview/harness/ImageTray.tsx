import type { TranslationKey } from "../i18n";
import { useT } from "../i18n";
import { IMAGE_LIMITS, type ImageRefusal, imageSrc, type TrayImage } from "./composer-images";
import { TOUCH_TARGET } from "./touch-target";

const REFUSAL_KEY: Record<ImageRefusal, TranslationKey> = {
	type: "harness.imageRefusedType",
	count: "harness.imageRefusedCount",
	size: "harness.imageRefusedSize",
	total: "harness.imageRefusedTotal",
	unreadable: "harness.imageRefusedUnreadable",
	gone: "harness.imageRefusedGone",
};

/**
 * The images a message will carry, above the message box (A1). It also says what stayed out and why, and warns
 * when the chosen model cannot see images: pi would only swap each one for a note the user never sees.
 */
export function ImageTray({ images, refused, blindModel, onRemove }: { images: readonly TrayImage[]; refused: readonly ImageRefusal[]; blindModel: string | null; onRemove: (key: string) => void }) {
	const t = useT();
	if (images.length === 0 && refused.length === 0) return null;
	return (
		<div className="flex flex-col gap-1.5" data-testid="harness-image-tray">
			{images.length > 0 && (
				<ul className="flex flex-wrap gap-2" aria-label={t("harness.attachImages")}>
					{images.map((image, position) => {
						const label = t("harness.imageLabel", { n: String(position + 1) });
						return (
							<li key={image.key} className="relative size-14 shrink-0" data-testid="harness-tray-image">
								<img src={imageSrc(image)} alt={label} title={image.name} className="img-edge size-full rounded-md object-cover" />
								<button
									type="button"
									onClick={() => onRemove(image.key)}
									aria-label={t("harness.removeImage", { name: label })}
									title={t("harness.removeImage", { name: label })}
									className={`ghost absolute end-1 top-1 flex size-5 items-center justify-center rounded-full !bg-overlay p-0 text-fg shadow-sm ${TOUCH_TARGET}`}
									data-testid="harness-tray-remove"
								>
									<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
										<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
									</svg>
								</button>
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
					<p key={reason} className="text-danger text-pretty" data-testid="harness-image-refused" data-reason={reason}>
						{t(REFUSAL_KEY[reason], { max: String(IMAGE_LIMITS.count), size: String(reason === "total" ? IMAGE_LIMITS.totalMb : IMAGE_LIMITS.eachMb) })}
					</p>
				))}
			</div>
		</div>
	);
}
