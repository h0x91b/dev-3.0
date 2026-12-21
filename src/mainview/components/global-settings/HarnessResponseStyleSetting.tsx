import { useRef } from "react";
import type { TFunction, TranslationKey } from "../../i18n";
import { HARNESS_RESPONSE_STYLES, type HarnessResponseStyle, harnessResponseStyle } from "../../../shared/harness-response-style";
import { handleRadioGroupKeys } from "../../utils/radioGroupKeys";

const LABELS: Record<HarnessResponseStyle, { title: TranslationKey; description: TranslationKey }> = {
	minimal: { title: "settings.harnessResponseStyleMinimal", description: "settings.harnessResponseStyleMinimalDesc" },
	balanced: { title: "settings.harnessResponseStyleBalanced", description: "settings.harnessResponseStyleBalancedDesc" },
	rich: { title: "settings.harnessResponseStyleRich", description: "settings.harnessResponseStyleRichDesc" },
};

/** How much dev3's own agent answers with inline UI blocks; the description under each level is what tells them apart. */
export default function HarnessResponseStyleSetting({
	t,
	value,
	onChange,
}: {
	t: TFunction;
	/** Stored level; undefined or unknown ⇒ Balanced. */
	value: unknown;
	onChange: (level: HarnessResponseStyle) => void;
}) {
	const selected = harnessResponseStyle(value);
	const radios = useRef<Partial<Record<HarnessResponseStyle, HTMLButtonElement | null>>>({});
	// One tab stop, and focus follows the arrows, so a screen reader announces the newly checked level.
	const select = (level: HarnessResponseStyle) => {
		onChange(level);
		radios.current[level]?.focus();
	};
	return (
		<div>
			<p className="block text-fg text-sm font-semibold mb-2">{t("settings.harnessResponseStyle")}</p>
			<p className="text-fg-3 text-sm mb-3">{t("settings.harnessResponseStyleDesc")}</p>
			<div
				role="radiogroup"
				aria-label={t("settings.harnessResponseStyle")}
				className="grid gap-2 sm:grid-cols-3"
				onKeyDown={(event) => handleRadioGroupKeys(event, [...HARNESS_RESPONSE_STYLES], selected, select)}
			>
				{HARNESS_RESPONSE_STYLES.map((level) => {
					const active = selected === level;
					return (
						<button
							key={level}
							type="button"
							role="radio"
							aria-checked={active}
							tabIndex={active ? 0 : -1}
							ref={(element) => {
								radios.current[level] = element;
							}}
							data-testid={`harness-response-style-${level}`}
							onClick={() => onChange(level)}
							className={`flex items-start gap-3 p-3 rounded-xl border-2 transition-colors text-left ${
								active ? "border-accent shadow-lg shadow-accent/10" : "border-edge hover:border-edge-active"
							}`}
						>
							<span
								aria-hidden="true"
								className={`w-4 h-4 mt-0.5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
									active ? "border-accent" : "border-edge-active"
								}`}
							>
								{active ? <span className="w-2 h-2 rounded-full bg-accent" /> : null}
							</span>
							<span className="min-w-0">
								<span className="block text-fg text-sm font-semibold">{t(LABELS[level].title)}</span>
								<span className="block text-fg-3 text-xs mt-0.5">{t(LABELS[level].description)}</span>
							</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}
