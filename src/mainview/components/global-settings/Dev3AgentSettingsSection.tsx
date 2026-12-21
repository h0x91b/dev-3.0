import type { GlobalSettings } from "../../../shared/types";
import type { HarnessResponseStyle } from "../../../shared/harness-response-style";
import type { TFunction } from "../../i18n";
import HarnessResponseStyleSetting from "./HarnessResponseStyleSetting";
import SettingsEntry from "./SettingsEntry";
import SettingsSection from "./SettingsSection";

/**
 * dev3 Agent's own settings, apart from the terminal agents' defaults and presets.
 * Shown whatever the default agent is; hidden while the beta is off, and the stored values stay.
 */
export default function Dev3AgentSettingsSection({
	t,
	globalSettings,
	onResponseStyleChange,
}: {
	t: TFunction;
	globalSettings: GlobalSettings;
	onResponseStyleChange: (level: HarnessResponseStyle) => void;
}) {
	if (globalSettings.experimentalOwnHarness !== true) return null;
	return (
		<SettingsSection title={t("settings.dev3AgentSection")} description={t("settings.dev3AgentSectionDesc")}>
			<SettingsEntry anchor="harness-response-style">
				<HarnessResponseStyleSetting t={t} value={globalSettings.harnessResponseStyle} onChange={onResponseStyleChange} />
			</SettingsEntry>
		</SettingsSection>
	);
}
