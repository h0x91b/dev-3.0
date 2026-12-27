import type { GlobalSettings } from "../../../shared/types";
import { COORDINATOR_QUESTIONS, type CoordinatorQuestions, coordinatorQuestions } from "../../../shared/coordinator-questions";
import { ownHarnessOn } from "../../../shared/own-harness";
import type { HarnessResponseStyle } from "../../../shared/harness-response-style";
import type { TFunction, TranslationKey } from "../../i18n";
import { CoordinatorAutonomySetting } from "../../harness/CoordinatorAutonomy";
import { SubagentRoleList } from "../../harness/SubagentRoleList";
import HarnessImageGenSetting from "./HarnessImageGenSetting";
import HarnessResponseStyleSetting from "./HarnessResponseStyleSetting";
import SettingsEntry from "./SettingsEntry";
import SettingsRadioCards from "./SettingsRadioCards";
import SettingsSection from "./SettingsSection";
import SettingsToggle from "./SettingsToggle";

const QUESTIONS_LABELS: Record<CoordinatorQuestions, { title: TranslationKey; description: TranslationKey }> = {
	chat: { title: "settings.coordinatorQuestionsChat", description: "settings.coordinatorQuestionsChatDesc" },
	topics: { title: "settings.coordinatorQuestionsTopics", description: "settings.coordinatorQuestionsTopicsDesc" },
	both: { title: "settings.coordinatorQuestionsBoth", description: "settings.coordinatorQuestionsBothDesc" },
};

/**
 * dev3 Agent's own settings, apart from the terminal agents' defaults and presets.
 * Shown whatever the default agent is; hidden while the beta is off, and the stored values stay.
 */
export default function Dev3AgentSettingsSection({
	t,
	globalSettings,
	onResponseStyleChange,
	onAutoCopyToggle,
	onCoordinatorQuestionsChange,
}: {
	t: TFunction;
	globalSettings: GlobalSettings;
	onResponseStyleChange: (level: HarnessResponseStyle) => void;
	onAutoCopyToggle: (enabled: boolean) => void;
	onCoordinatorQuestionsChange: (value: CoordinatorQuestions) => void;
}) {
	if (!ownHarnessOn(globalSettings)) return null;
	const autoCopy = globalSettings.harnessAutoCopySelection !== false;
	return (
		<SettingsSection title={t("settings.dev3AgentSection")} description={t("settings.dev3AgentSectionDesc")}>
			<SettingsEntry anchor="harness-response-style">
				<HarnessResponseStyleSetting t={t} value={globalSettings.harnessResponseStyle} onChange={onResponseStyleChange} />
			</SettingsEntry>
			<SettingsEntry anchor="coordinator-autonomy">
				<CoordinatorAutonomySetting />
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
			<SettingsEntry anchor="harness-coordinator-questions">
				<SettingsRadioCards
					title={t("settings.coordinatorQuestions")}
					description={t("settings.coordinatorQuestionsDesc")}
					options={COORDINATOR_QUESTIONS.map((value) => ({ value, title: t(QUESTIONS_LABELS[value].title), description: t(QUESTIONS_LABELS[value].description) }))}
					selected={coordinatorQuestions(globalSettings.coordinatorQuestions)}
					testId="harness-coordinator-questions"
					onChange={onCoordinatorQuestionsChange}
				/>
			</SettingsEntry>
			<HarnessImageGenSetting t={t} />
		</SettingsSection>
	);
}
