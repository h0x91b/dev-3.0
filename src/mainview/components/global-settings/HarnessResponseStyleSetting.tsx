import type { TFunction, TranslationKey } from "../../i18n";
import { HARNESS_RESPONSE_STYLES, type HarnessResponseStyle, harnessResponseStyle } from "../../../shared/harness-response-style";
import SettingsRadioCards from "./SettingsRadioCards";

const LABELS: Record<HarnessResponseStyle, { title: TranslationKey; description: TranslationKey }> = {
	minimal: { title: "settings.harnessResponseStyleMinimal", description: "settings.harnessResponseStyleMinimalDesc" },
	balanced: { title: "settings.harnessResponseStyleBalanced", description: "settings.harnessResponseStyleBalancedDesc" },
	rich: { title: "settings.harnessResponseStyleRich", description: "settings.harnessResponseStyleRichDesc" },
};

/** How much dev3's own agent answers with inline UI blocks. */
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
	return (
		<SettingsRadioCards
			title={t("settings.harnessResponseStyle")}
			description={t("settings.harnessResponseStyleDesc")}
			options={HARNESS_RESPONSE_STYLES.map((level) => ({ value: level, title: t(LABELS[level].title), description: t(LABELS[level].description) }))}
			selected={harnessResponseStyle(value)}
			testId="harness-response-style"
			onChange={onChange}
		/>
	);
}
