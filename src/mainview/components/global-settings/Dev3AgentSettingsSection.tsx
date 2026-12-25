import type { GlobalSettings } from "../../../shared/types";
import { ownHarnessOn } from "../../../shared/own-harness";
import type { HarnessResponseStyle } from "../../../shared/harness-response-style";
import type { TFunction } from "../../i18n";
import { SubagentRoleList } from "../../harness/SubagentRoleList";
import HarnessImageGenSetting from "./HarnessImageGenSetting";
import HarnessResponseStyleSetting from "./HarnessResponseStyleSetting";
import SettingsEntry from "./SettingsEntry";
import SettingsSection from "./SettingsSection";
import SettingsToggle from "./SettingsToggle";

/**
 * dev3 Agent's own settings, apart from the terminal agents' defaults and presets.
 * Shown whatever the default agent is; hidden while the beta is off, and the stored values stay.
 */
export default function Dev3AgentSettingsSection({
	t,
	globalSettings,
	onResponseStyleChange,
	onAutoCopyToggle,
	onQuestionCardsToggle,
}: {
	t: TFunction;
	globalSettings: GlobalSettings;
	onResponseStyleChange: (level: HarnessResponseStyle) => void;
	onAutoCopyToggle: (enabled: boolean) => void;
	onQuestionCardsToggle: (enabled: boolean) => void;
}) {
	if (!ownHarnessOn(globalSettings)) return null;
	const autoCopy = globalSettings.harnessAutoCopySelection !== false;
	const questionCards = globalSettings.coordinatorQuestionCards !== false;
	return (
		<SettingsSection title={t("settings.dev3AgentSection")} description={t("settings.dev3AgentSectionDesc")}>
			<SettingsEntry anchor="harness-response-style">
				<HarnessResponseStyleSetting t={t} value={globalSettings.harnessResponseStyle} onChange={onResponseStyleChange} />
			</SettingsEntry>
			<SettingsEntry anchor="harness-subagent-roles">
				<div data-testid="harness-subagent-roles">
					<p className="block text-fg text-sm font-semibold mb-2">{t("subagentRoles.title")}</p>
					<p className="text-fg-3 text-sm mb-3">{t("subagentRoles.settingsDesc")}</p>
					<SubagentRoleList ids={null} />
				</div>
			</SettingsEntry>
			<SettingsEntry anchor="harness-auto-copy-selection">
				<div data-testid="harness-auto-copy-selection">
					<p className="block text-fg text-sm font-semibold mb-2">{t("settings.harnessAutoCopySelection")}</p>
					<p className="text-fg-3 text-sm mb-3">{t("settings.harnessAutoCopySelectionDesc")}</p>
					<SettingsToggle
						checked={autoCopy}
						ariaLabel={t("settings.harnessAutoCopySelection")}
						onLabel={t("settings.on")}
						offLabel={t("settings.off")}
						onToggle={() => onAutoCopyToggle(!autoCopy)}
					/>
				</div>
			</SettingsEntry>
			<SettingsEntry anchor="harness-coordinator-question-cards">
				<div data-testid="harness-coordinator-question-cards">
					<p className="block text-fg text-sm font-semibold mb-2">{t("settings.coordinatorQuestionCards")}</p>
					<p className="text-fg-3 text-sm mb-3">{t("settings.coordinatorQuestionCardsDesc")}</p>
					<SettingsToggle
						checked={questionCards}
						ariaLabel={t("settings.coordinatorQuestionCards")}
						onLabel={t("settings.on")}
						offLabel={t("settings.off")}
						onToggle={() => onQuestionCardsToggle(!questionCards)}
					/>
				</div>
			</SettingsEntry>
			<HarnessImageGenSetting t={t} />
		</SettingsSection>
	);
}
