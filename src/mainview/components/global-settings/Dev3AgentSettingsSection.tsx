import type { GlobalSettings } from "../../../shared/types";
import { COORDINATOR_QUESTIONS, type CoordinatorQuestions, coordinatorQuestions } from "../../../shared/coordinator-questions";
import { ownHarnessOn } from "../../../shared/own-harness";
import type { HarnessResponseStyle } from "../../../shared/harness-response-style";
import type { TFunction, TranslationKey } from "../../i18n";
import { CoordinatorAutonomySetting } from "../../harness/CoordinatorAutonomy";
import { SubagentRoleList } from "../../harness/SubagentRoleList";
import { useDev3SignedInAccounts } from "./AgentList";
import HarnessImageGenSetting from "./HarnessImageGenSetting";
import HarnessMcpSection from "./HarnessMcpSection";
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

/** The page's groups, in order: each has a heading and a jump button. */
const GROUPS: { id: string; title: TranslationKey }[] = [
	{ id: "replies", title: "settings.dev3GroupReplies" },
	{ id: "subagents", title: "subagentRoles.title" },
	{ id: "coordinators", title: "settings.dev3GroupCoordinators" },
	{ id: "tools", title: "settings.dev3GroupTools" },
	{ id: "accounts", title: "settings.categoryAccounts" },
];
const headingId = (id: string) => `dev3-agent-${id}`;

function jumpTo(id: string) {
	const heading = document.getElementById(headingId(id));
	heading?.scrollIntoView?.({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
	heading?.focus({ preventScroll: true });
}

/**
 * Settings → Agents → dev3 Agent: its own settings, apart from the terminal agents' presets.
 * Shown whatever the default agent is; hidden while the beta is off, and the stored values stay.
 */
export default function Dev3AgentSettingsSection({
	t,
	globalSettings,
	onResponseStyleChange,
	onAutoCopyToggle,
	onCoordinatorQuestionsChange,
	onOpenAccounts,
}: {
	t: TFunction;
	globalSettings: GlobalSettings;
	onResponseStyleChange: (level: HarnessResponseStyle) => void;
	onAutoCopyToggle: (enabled: boolean) => void;
	onCoordinatorQuestionsChange: (value: CoordinatorQuestions) => void;
	onOpenAccounts: () => void;
}) {
	const on = ownHarnessOn(globalSettings);
	const accounts = useDev3SignedInAccounts(on);
	if (!on) return null;
	const autoCopy = globalSettings.harnessAutoCopySelection !== false;
	return (
		<>
			<nav aria-label={t("settings.dev3JumpTo")} className="flex flex-wrap gap-2">
				{GROUPS.map((group) => (
					<button
						key={group.id}
						type="button"
						onClick={() => jumpTo(group.id)}
						className="min-h-8 rounded-lg border border-edge bg-elevated px-3 text-xs font-medium text-fg-2 transition-colors hover:border-edge-active hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11"
					>
						{t(group.title)}
					</button>
				))}
			</nav>
			<div className="space-y-8">
				<SettingsSection prominent headingId={headingId("replies")} title={t("settings.dev3GroupReplies")}>
					<SettingsEntry anchor="harness-response-style">
						<HarnessResponseStyleSetting t={t} value={globalSettings.harnessResponseStyle} onChange={onResponseStyleChange} />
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
				</SettingsSection>
				<SettingsSection prominent headingId={headingId("subagents")} title={t("subagentRoles.title")}>
					<SettingsEntry anchor="harness-subagent-roles">
						<div data-testid="harness-subagent-roles">
							<p className="text-fg-3 text-sm mb-3">{t("subagentRoles.settingsDesc")}</p>
							<SubagentRoleList ids={null} />
						</div>
					</SettingsEntry>
				</SettingsSection>
				<SettingsSection prominent headingId={headingId("coordinators")} title={t("settings.dev3GroupCoordinators")} description={t("settings.dev3GroupCoordinatorsDesc")}>
					<SettingsEntry anchor="coordinator-autonomy">
						<CoordinatorAutonomySetting />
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
				</SettingsSection>
				<SettingsSection prominent headingId={headingId("tools")} title={t("settings.dev3GroupTools")}>
					<HarnessImageGenSetting t={t} />
					<HarnessMcpSection t={t} />
				</SettingsSection>
				<SettingsSection prominent headingId={headingId("accounts")} title={t("settings.categoryAccounts")}>
					<button
						type="button"
						onClick={onOpenAccounts}
						data-testid="dev3-agent-open-accounts"
						className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-edge bg-glass-card px-4 py-3 text-left transition-colors hover:bg-elevated-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
					>
						<span className="min-w-0 flex-1">
							{accounts !== null && <span className="block text-sm font-semibold text-fg">{accounts ? t.plural("settings.dev3AgentAccounts", accounts) : t("harnessAccounts.notSignedIn")}</span>}
							<span className="mt-0.5 block text-xs text-fg-3 text-pretty">{t("settings.dev3AccountsDesc")}</span>
						</span>
						<span className="shrink-0 text-xs font-medium text-accent">{t("settings.dev3AccountsOpen")}</span>
					</button>
				</SettingsSection>
			</div>
		</>
	);
}
