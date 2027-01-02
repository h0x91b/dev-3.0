import type { TranslationKey } from "./i18n";
import { DEV3_AGENT, DEV3_AGENT_ID } from "../shared/dev3-agent";
import { withFormerAgentNames } from "../shared/own-agent-name";
import { ownHarnessOn } from "../shared/own-harness";
import type { GlobalSettings } from "../shared/types";

/** The durable-configuration categories shown by Global Settings. */
export const SETTINGS_CATEGORIES = [
	{
		id: "appearance",
		labelKey: "settings.categoryAppearance",
		descriptionKey: "settings.categoryAppearanceDesc",
	},
	{
		id: "profile",
		labelKey: "settings.categoryProfile",
		descriptionKey: "settings.categoryProfileDesc",
		icon: "\uf007",
	},
	{
		id: "tasks",
		labelKey: "settings.categoryTasks",
		descriptionKey: "settings.categoryTasksDesc",
	},
	{
		id: "notifications",
		labelKey: "settings.categoryNotifications",
		descriptionKey: "settings.categoryNotificationsDesc",
	},
	{
		id: "keyboard",
		labelKey: "settings.categoryKeyboard",
		descriptionKey: "settings.categoryKeyboardDesc",
	},
	{
		id: "terminal",
		labelKey: "settings.categoryTerminal",
		descriptionKey: "settings.categoryTerminalDesc",
	},
	{
		id: "agents",
		labelKey: "settings.categoryAgents",
		descriptionKey: "settings.categoryAgentsDesc",
	},
	{
		id: "accounts",
		labelKey: "settings.categoryAccounts",
		descriptionKey: "settings.categoryAccountsDesc",
	},
	{
		id: "models",
		labelKey: "settings.categoryModels",
		descriptionKey: "settings.categoryModelsDesc",
	},
	{
		id: "extensions",
		labelKey: "settings.categoryExtensions",
		descriptionKey: "settings.categoryExtensionsDesc",
	},
	{
		id: "workspace",
		labelKey: "settings.categoryWorkspace",
		descriptionKey: "settings.categoryWorkspaceDesc",
	},
	{
		id: "system",
		labelKey: "settings.categorySystem",
		descriptionKey: "settings.categorySystemDesc",
	},
] as const satisfies readonly SettingsCategoryDefinition[];

type SettingsCategoryDefinition = {
	readonly id: string;
	readonly labelKey: TranslationKey;
	readonly descriptionKey: TranslationKey;
	/** Nerd Font glyph after the name, tying the row to the notification that leads here. */
	readonly icon?: string;
};

export type SettingsCategoryId = (typeof SETTINGS_CATEGORIES)[number]["id"];

/**
 * Legacy route/event ids kept for callers that predate the category layout.
 * The map below is the one vocabulary boundary for those deep links.
 */
export type LegacySettingsSectionId =
	| "appearance"
	| "behavior"
	| "workspace"
	| "agents"
	| "proxy"
	| "developer";

export type SettingsRouteSectionId = SettingsCategoryId | LegacySettingsSectionId;

export const LEGACY_SETTINGS_CATEGORY_MAP: Record<
	LegacySettingsSectionId,
	SettingsCategoryId
> = {
	appearance: "appearance",
	behavior: "tasks",
	workspace: "workspace",
	agents: "agents",
	proxy: "system",
	developer: "system",
};

/** The inner pages of Agents, each opened from its list: dev3 Agent's, any terminal agent's, and what only Claude Code has. */
export type AgentSettingsPage = "dev3" | "terminal" | "claude";

/** The agent whose page holds the settings only Claude Code has. A stock agent, so it cannot be deleted. */
export const CLAUDE_SETTINGS_AGENT_ID = "builtin-claude";

/**
 * The built-in sections of Global Settings, in page order within each category.
 * Each registers into the `settingsSections` slot; its entries are the rows naming it.
 * One with a `page` is on that inner page of Agents, not on the category's own page.
 */
export const BUILTIN_SETTINGS_SECTIONS = [
	{ id: "appearance", category: "appearance" },
	{ id: "profile", category: "profile" },
	{ id: "behavior", category: "tasks" },
	{ id: "epics", category: "tasks" },
	{ id: "notifications", category: "notifications" },
	{ id: "keyboard", category: "keyboard" },
	{ id: "terminal", category: "terminal" },
	{ id: "agents", category: "agents" },
	{ id: "agents-shared", category: "agents" },
	{ id: "dev3-agent", category: "agents", page: "dev3" },
	{ id: "terminal-agent", category: "agents", page: "terminal" },
	{ id: "claude-status-line", category: "agents", page: "claude" },
	{ id: "claude-mods", category: "agents", page: "claude" },
	{ id: "accounts", category: "accounts" },
	{ id: "models", category: "models" },
	{ id: "extensions", category: "extensions" },
	{ id: "workspace", category: "workspace" },
	{ id: "system", category: "system" },
	{ id: "telemetry", category: "system" },
	{ id: "pxpipe-proxy", category: "system" },
	{ id: "advanced-experience", category: "system" },
	{ id: "developer-tools", category: "system" },
] as const satisfies readonly { readonly id: string; readonly category: SettingsCategoryId; readonly page?: AgentSettingsPage }[];

export type BuiltinSettingsSectionId = (typeof BUILTIN_SETTINGS_SECTIONS)[number]["id"];

export type SettingsEntry = {
	readonly id: string;
	readonly category: SettingsCategoryId;
	/** The built-in section that renders this row; its category must match. */
	readonly section: BuiltinSettingsSectionId;
	readonly titleKey: TranslationKey;
	readonly descriptionKey: TranslationKey;
	/** More of the row's own words that search matches. */
	readonly searchKeys?: readonly TranslationKey[];
	readonly anchor?: string;
	readonly globalField?: keyof GlobalSettings;
	/** `sidecar` = its own versioned file under ~/.dev3.0, outside settings.json. */
	readonly storage: "global" | "local" | "browser" | "surface" | "sidecar";
	/** A beta that hides the row while off: search must not list a row its section does not render. */
	readonly requiresFlag?: "experimentalOwnHarness";
	/** Rendered only when dev3 itself runs on Windows. */
	readonly windowsHostOnly?: true;
};

/**
 * Registry metadata only: controls remain bespoke components, while this list
 * owns their searchable copy, category, and scroll anchor.
 */
export const SETTINGS_ENTRIES = [
	{
		id: "theme",
		category: "appearance",
		section: "appearance",
		titleKey: "settings.theme",
		descriptionKey: "settings.themeDesc",
		anchor: "theme",
		globalField: "theme",
		storage: "local",
	},
	{
		id: "language",
		category: "appearance",
		section: "appearance",
		titleKey: "settings.language",
		descriptionKey: "settings.languageDesc",
		anchor: "language",
		storage: "local",
	},
	{
		id: "zoom",
		category: "appearance",
		section: "appearance",
		titleKey: "settings.zoom",
		descriptionKey: "settings.zoomDesc",
		anchor: "zoom",
		storage: "local",
	},
	{
		id: "streamer-mode",
		category: "appearance",
		section: "appearance",
		titleKey: "settings.streamerMode",
		descriptionKey: "settings.streamerModeDesc",
		anchor: "streamer-mode",
		storage: "local",
	},
	{
		id: "user-profile",
		category: "profile",
		section: "profile",
		titleKey: "userProfile.use",
		descriptionKey: "userProfile.useDesc",
		anchor: "user-profile",
		storage: "sidecar",
	},
	{
		id: "user-profile-answer-labels",
		category: "profile",
		section: "profile",
		titleKey: "userProfile.answerLabels",
		descriptionKey: "userProfile.answerLabelsDesc",
		anchor: "user-profile-answer-labels",
		storage: "sidecar",
	},
	{
		id: "user-profile-topics",
		category: "profile",
		section: "profile",
		titleKey: "userProfile.topics",
		descriptionKey: "userProfile.topicsDesc",
		anchor: "user-profile-topics",
		storage: "sidecar",
	},
	{
		id: "user-profile-answers",
		category: "profile",
		section: "profile",
		titleKey: "userProfile.answers",
		descriptionKey: "userProfile.answersDesc",
		anchor: "user-profile-answers",
		storage: "sidecar",
	},
	{
		id: "task-sort-order",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.taskSortOrder",
		descriptionKey: "settings.taskSortOrderDesc",
		anchor: "task-sort-order",
		globalField: "taskSortOrder",
		storage: "global",
	},
	{
		id: "task-open-mode",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.taskOpenMode",
		descriptionKey: "settings.taskOpenModeDesc",
		anchor: "task-open-mode",
		globalField: "taskOpenMode",
		storage: "global",
	},
	{
		id: "return-to-board-on-active-task-click",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.returnToBoardOnActiveTaskClick",
		descriptionKey: "settings.returnToBoardOnActiveTaskClickDesc",
		anchor: "return-to-board-on-active-task-click",
		globalField: "returnToBoardOnActiveTaskClick",
		storage: "global",
	},
	{
		id: "artifact-popup",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.artifactPopup",
		descriptionKey: "settings.artifactPopupDesc",
		anchor: "artifact-popup",
		globalField: "openArtifactsInPopup",
		storage: "global",
	},
	{
		id: "artifact-template",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.artifactTemplate",
		descriptionKey: "settings.artifactTemplateDesc",
		anchor: "artifact-template",
		globalField: "artifactTemplate",
		storage: "global",
	},
	{
		id: "default-diff-view",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.defaultDiffViewMode",
		descriptionKey: "settings.defaultDiffViewModeDesc",
		anchor: "default-diff-view",
		globalField: "defaultDiffViewMode",
		storage: "global",
	},
	{
		id: "watch-by-default",
		category: "notifications",
		section: "notifications",
		titleKey: "settings.watchByDefault",
		descriptionKey: "settings.watchByDefaultDesc",
		anchor: "watch-by-default",
		globalField: "watchByDefault",
		storage: "global",
	},
	{
		id: "suggest-completing-after-merge",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.suggestCompletingTasksAfterMerge",
		descriptionKey: "settings.suggestCompletingTasksAfterMergeDesc",
		anchor: "suggest-completing-after-merge",
		globalField: "suggestCompletingTasksAfterMerge",
		storage: "global",
	},
	{
		id: "resume-agents-on-pr-review-threads",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.resumeAgentsOnPrReviewThreads",
		descriptionKey: "settings.resumeAgentsOnPrReviewThreadsDesc",
		anchor: "resume-agents-on-pr-review-threads",
		globalField: "resumeAgentsOnPrReviewThreads",
		storage: "global",
	},
	{
		id: "completion-offer-style",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.completionOfferStyle",
		descriptionKey: "settings.completionOfferStyleDesc",
		anchor: "completion-offer-style",
		globalField: "completionOfferStyle",
		storage: "global",
	},
	{
		id: "agent-launch-auto-approve",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.agentLaunchAutoApprove",
		descriptionKey: "settings.agentLaunchAutoApproveDesc",
		anchor: "agent-launch-auto-approve",
		globalField: "agentLaunchAutoApproveMinutes",
		storage: "global",
	},
	{
		id: "agent-launch-limit",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.agentLaunchLimit",
		descriptionKey: "settings.agentLaunchLimitDesc",
		anchor: "agent-launch-limit",
		globalField: "agentLaunchLimitMinutes",
		storage: "global",
	},
	{
		id: "start-jobs-at-once",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.startJobsAtOnce",
		descriptionKey: "settings.startJobsAtOnceDesc",
		anchor: "start-jobs-at-once",
		globalField: "startJobsAtOnce",
		storage: "global",
	},
	{
		id: "confirm-extra-agent-close",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.confirmExtraAgentClose",
		descriptionKey: "settings.confirmExtraAgentCloseDesc",
		anchor: "confirm-extra-agent-close",
		globalField: "confirmExtraAgentClose",
		storage: "global",
	},
	{
		id: "epics",
		category: "tasks",
		section: "epics",
		titleKey: "epic.settingsTitle",
		descriptionKey: "epic.settingsDesc",
		anchor: "epics",
		storage: "sidecar",
	},
	{
		id: "auto-hibernate",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.autoHibernate",
		descriptionKey: "settings.autoHibernateDesc",
		anchor: "auto-hibernate",
		globalField: "autoHibernateMinutes",
		storage: "global",
	},
	{
		id: "auto-hibernate-confirm",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.autoHibernateConfirmAfter",
		descriptionKey: "settings.autoHibernateWarning",
		anchor: "auto-hibernate",
		globalField: "autoHibernateConfirmMinutes",
		storage: "global",
	},
	{
		id: "pr-origin-task-link",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.prOriginTaskLink",
		descriptionKey: "settings.prOriginTaskLinkDesc",
		anchor: "pr-origin-task-link",
		globalField: "prOriginTaskLink",
		storage: "global",
	},
	{
		id: "task-complete-sound",
		category: "notifications",
		section: "notifications",
		titleKey: "settings.taskCompleteSound",
		descriptionKey: "settings.taskCompleteSoundDesc",
		anchor: "task-complete-sound",
		globalField: "playSoundOnTaskComplete",
		storage: "global",
	},
	{
		id: "task-questions-sound",
		category: "notifications",
		section: "notifications",
		titleKey: "settings.taskQuestionsSound",
		descriptionKey: "settings.taskQuestionsSoundDesc",
		anchor: "task-questions-sound",
		globalField: "playSoundOnTaskQuestions",
		storage: "global",
	},
	{
		id: "task-review-sound",
		category: "notifications",
		section: "notifications",
		titleKey: "settings.taskReviewSound",
		descriptionKey: "settings.taskReviewSoundDesc",
		anchor: "task-review-sound",
		globalField: "playSoundOnTaskReview",
		storage: "global",
	},
	{
		id: "focus-mode",
		category: "notifications",
		section: "notifications",
		titleKey: "settings.focusMode",
		descriptionKey: "settings.focusModeDesc",
		anchor: "focus-mode",
		globalField: "focusMode",
		storage: "global",
	},
	{
		id: "agent-message-toasts",
		category: "notifications",
		section: "notifications",
		titleKey: "settings.agentMessageToasts",
		descriptionKey: "settings.agentMessageToastsDesc",
		anchor: "agent-message-toasts",
		globalField: "agentMessageToasts",
		storage: "global",
	},
	{
		id: "review-mode-prompt",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.reviewModePrompt",
		descriptionKey: "settings.reviewModePromptDesc",
		anchor: "review-mode-prompt",
		globalField: "reviewModePrompt",
		storage: "global",
	},
	{
		id: "coordinator-prompt",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.coordinatorPrompt",
		descriptionKey: "settings.coordinatorPromptDesc",
		anchor: "coordinator-prompt",
		globalField: "coordinatorPrompt",
		storage: "global",
	},
	{
		id: "tips",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.tipsSection",
		descriptionKey: "settings.tipsDesc",
		anchor: "tips",
		globalField: "tipsDisabled",
		storage: "global",
	},
	{
		id: "auto-open-images",
		category: "tasks",
		section: "behavior",
		titleKey: "settings.autoOpenImages",
		descriptionKey: "settings.autoOpenImagesDesc",
		anchor: "auto-open-images",
		storage: "local",
	},
	{
		id: "app-shortcuts",
		category: "keyboard",
		section: "keyboard",
		titleKey: "settings.appShortcuts",
		descriptionKey: "settings.appShortcutsDesc",
		anchor: "app-shortcuts",
		globalField: "keyboardShortcuts",
		storage: "global",
	},
	{
		id: "digits-follow-spaces",
		category: "keyboard",
		section: "keyboard",
		titleKey: "settings.digitsFollowSpaces",
		descriptionKey: "settings.digitsFollowSpacesDesc",
		anchor: "digits-follow-spaces",
		globalField: "digitsFollowSpaces",
		storage: "global",
	},
	{
		id: "terminal-backend-new-tasks",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.terminalBackend",
		descriptionKey: "settings.terminalBackendDesc",
		anchor: "terminal-backend",
		storage: "sidecar",
	},
	{
		id: "terminal-line-limit",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.terminalLineLimit",
		descriptionKey: "settings.terminalLineLimitDesc",
		anchor: "terminal-line-limit",
		globalField: "terminalFullWidth",
		storage: "global",
	},
	{
		id: "terminal-codex-full-screen",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.codexFullScreen",
		descriptionKey: "settings.codexFullScreenDesc",
		anchor: "terminal-codex-full-screen",
		globalField: "codexFullScreen",
		storage: "global",
	},
	{
		id: "terminal-dim-inactive-panes",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.dimInactivePanes",
		descriptionKey: "settings.dimInactivePanesDesc",
		anchor: "terminal-dim-inactive-panes",
		globalField: "dimInactivePanes",
		storage: "global",
	},
	{
		id: "terminal-pane-titles",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.paneTitles",
		descriptionKey: "settings.paneTitlesDesc",
		anchor: "terminal-pane-titles",
		globalField: "paneTitles",
		storage: "global",
	},
	{
		id: "terminal-confirm-close-pane",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.confirmClosePane",
		descriptionKey: "settings.confirmClosePaneDesc",
		anchor: "terminal-confirm-close-pane",
		globalField: "confirmClosePane",
		storage: "global",
	},
	{
		id: "terminal-shell",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.terminalShell",
		descriptionKey: "settings.terminalShellDesc",
		anchor: "terminal-shell",
		globalField: "terminalShell",
		storage: "global",
	},
	{
		id: "terminal-shell-prompt",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.shellPrompt",
		descriptionKey: "settings.shellPromptDesc",
		anchor: "terminal-shell-prompt",
		globalField: "shellPrompt",
		storage: "global",
	},
	{
		id: "terminal-path-open-mode",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.terminalPathOpenMode",
		descriptionKey: "settings.terminalPathOpenModeDesc",
		anchor: "terminal-path-open-mode",
		globalField: "terminalPathOpenMode",
		storage: "global",
	},
	{
		id: "terminal-font",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.terminalFont",
		descriptionKey: "settings.terminalFontDesc",
		anchor: "terminal-font",
		storage: "local",
	},
	{
		id: "terminal-font-size",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.terminalFontSize",
		descriptionKey: "settings.terminalFontSizeDesc",
		anchor: "terminal-font-size",
		storage: "local",
	},
	{
		id: "terminal-scroll-speed",
		category: "terminal",
		section: "terminal",
		titleKey: "settings.scrollSpeed",
		descriptionKey: "settings.scrollSpeedDesc",
		anchor: "terminal-scroll-speed",
		storage: "local",
	},
	{
		id: "default-agent",
		category: "agents",
		section: "agents",
		titleKey: "settings.defaultAgent",
		descriptionKey: "settings.defaultAgentDesc",
		anchor: "default-agent",
		globalField: "defaultAgentId",
		storage: "global",
	},
	{
		id: "default-config",
		category: "agents",
		section: "agents",
		titleKey: "settings.defaultConfig",
		descriptionKey: "settings.defaultConfigDesc",
		anchor: "default-agent",
		globalField: "defaultConfigId",
		storage: "global",
	},
	{
		id: "coordinator-agent",
		category: "agents",
		section: "agents",
		titleKey: "settings.coordinatorAgent",
		descriptionKey: "settings.coordinatorAgentDesc",
		anchor: "coordinator-agent",
		globalField: "coordinatorAgentId",
		storage: "global",
	},
	{
		id: "coordinator-config",
		category: "agents",
		section: "agents",
		titleKey: "settings.coordinatorAgent",
		descriptionKey: "settings.coordinatorAgentDesc",
		anchor: "coordinator-agent",
		globalField: "coordinatorConfigId",
		storage: "global",
	},
	{
		id: "agents-editor",
		category: "agents",
		section: "agents",
		titleKey: "settings.agents",
		descriptionKey: "settings.agentsDesc",
		anchor: "agents-editor",
		storage: "surface",
	},
	{
		id: "rate-limit-tracking",
		category: "agents",
		section: "agents-shared",
		titleKey: "settings.rateLimitTracking",
		descriptionKey: "settings.rateLimitTrackingDesc",
		anchor: "rate-limit-tracking",
		globalField: "agentRateLimitTracking",
		storage: "global",
	},
	{
		id: "codex-chat-with-permission-hooks",
		category: "agents",
		section: "agents-shared",
		titleKey: "settings.codexChatWithPermissionHooks",
		descriptionKey: "settings.codexChatWithPermissionHooksDesc",
		anchor: "codex-chat-with-permission-hooks",
		globalField: "codexChatWithPermissionHooks",
		storage: "global",
	},
	{
		id: "rate-limit-statusline-account",
		category: "agents",
		section: "claude-status-line",
		titleKey: "settings.statusLineShowAccount",
		descriptionKey: "settings.statusLineShowAccountDesc",
		anchor: "rate-limit-statusline-account",
		globalField: "statusLineShowAccount",
		storage: "global",
	},
	{
		id: "rate-limit-statusline-hide",
		category: "agents",
		section: "claude-status-line",
		titleKey: "settings.statusLineHideUsage",
		descriptionKey: "settings.statusLineHideUsageDesc",
		anchor: "rate-limit-statusline-hide",
		globalField: "statusLineHideUsage",
		storage: "global",
	},
	{
		id: "project-claude-folder",
		category: "agents",
		section: "agents-shared",
		titleKey: "settings.projectClaudeFolder",
		descriptionKey: "settings.projectClaudeFolderDesc",
		anchor: "project-claude-folder",
		storage: "global",
	},
	{
		id: "agent-env-defaults",
		category: "agents",
		section: "agents-shared",
		titleKey: "settings.agentEnvDefaults",
		descriptionKey: "settings.agentEnvDefaultsDesc",
		anchor: "agent-env-defaults",
		globalField: "agentEnvDefaults",
		storage: "global",
	},
	{
		id: "claude-mods",
		category: "agents",
		section: "claude-mods",
		titleKey: "settings.claudeMods",
		descriptionKey: "settings.claudeModsDesc",
		anchor: "claude-mods",
		storage: "surface",
	},
	{
		id: "agent-accounts",
		category: "accounts",
		section: "accounts",
		titleKey: "settings.agentAccounts",
		descriptionKey: "settings.agentAccountsDesc",
		anchor: "agent-accounts",
		storage: "surface",
	},
	{
		id: "api-profiles",
		category: "accounts",
		section: "accounts",
		titleKey: "settings.accountsAddApi",
		descriptionKey: "settings.accountsApiProfilesDesc",
		anchor: "agent-accounts",
		storage: "surface",
	},
	{
		id: "harness-context-limits",
		category: "accounts",
		section: "accounts",
		titleKey: "settings.harnessContextLimits",
		descriptionKey: "settings.harnessContextLimitsDesc",
		anchor: "agent-accounts",
		storage: "sidecar",
	},
	{
		id: "clone-directory",
		category: "workspace",
		section: "workspace",
		titleKey: "settings.cloneBaseDir",
		descriptionKey: "settings.cloneBaseDirDesc",
		anchor: "clone-directory",
		globalField: "cloneBaseDirectory",
		storage: "global",
	},
	{
		id: "external-apps",
		category: "workspace",
		section: "workspace",
		titleKey: "settings.externalApps",
		descriptionKey: "settings.externalAppsDesc",
		anchor: "external-apps",
		globalField: "externalApps",
		storage: "global",
	},
	{
		id: "windows-git",
		category: "workspace",
		section: "workspace",
		titleKey: "settings.windowsGit",
		descriptionKey: "settings.windowsGitDesc",
		anchor: "windows-git",
		globalField: "windowsGit",
		storage: "global",
		windowsHostOnly: true,
	},
	{
		id: "update-channel",
		category: "system",
		section: "system",
		titleKey: "settings.updateChannel",
		descriptionKey: "settings.updateChannelDesc",
		anchor: "update-channel",
		globalField: "updateChannel",
		storage: "global",
	},
	{
		id: "local-network-access",
		category: "system",
		section: "system",
		titleKey: "settings.localNetworkAccess",
		descriptionKey: "settings.localNetworkAccessDesc",
		anchor: "local-network-access",
		globalField: "localNetworkAccess",
		storage: "global",
	},
	{
		id: "remote-tunnel",
		category: "system",
		section: "system",
		titleKey: "settings.remoteTunnel",
		descriptionKey: "settings.remoteTunnelDesc",
		anchor: "remote-tunnel",
		globalField: "remoteTunnel",
		storage: "global",
	},
	{
		id: "static-access-code",
		category: "system",
		section: "system",
		titleKey: "settings.staticAccessCode",
		descriptionKey: "settings.staticAccessCodeDesc",
		anchor: "static-access-code",
		globalField: "staticAccessCode",
		storage: "global",
	},
	{
		id: "remote-port",
		category: "system",
		section: "system",
		titleKey: "settings.remotePort",
		descriptionKey: "settings.remotePortDesc",
		anchor: "remote-port",
		globalField: "remotePort",
		storage: "global",
	},
	{
		id: "remote-silent-update",
		category: "system",
		section: "system",
		titleKey: "settings.remoteSilentUpdate",
		descriptionKey: "settings.remoteSilentUpdateDesc",
		anchor: "remote-silent-update",
		globalField: "remoteSilentUpdate",
		storage: "global",
	},
	{
		id: "remote-confirm-tab-close",
		category: "system",
		section: "system",
		titleKey: "settings.remoteConfirmTabClose",
		descriptionKey: "settings.remoteConfirmTabCloseDesc",
		anchor: "remote-confirm-tab-close",
		globalField: "remoteConfirmTabClose",
		storage: "global",
	},
	{
		id: "remote-auto-fullscreen",
		category: "system",
		section: "system",
		titleKey: "settings.remoteAutoFullscreen",
		descriptionKey: "settings.remoteAutoFullscreenDesc",
		anchor: "remote-auto-fullscreen",
		globalField: "remoteAutoFullscreen",
		storage: "global",
	},
	{
		id: "prevent-sleep",
		category: "system",
		section: "system",
		titleKey: "settings.preventSleep",
		descriptionKey: "settings.preventSleepDesc",
		anchor: "prevent-sleep",
		globalField: "preventSleepWhileRunning",
		storage: "global",
	},
	{
		id: "resource-levels",
		category: "system",
		section: "system",
		titleKey: "settings.resourceLevels",
		descriptionKey: "settings.resourceLevelsDesc",
		anchor: "resource-levels",
		globalField: "resourceLevels",
		storage: "global",
	},
	{
		id: "harness-response-style",
		category: "agents",
		section: "dev3-agent",
		titleKey: "settings.harnessResponseStyle",
		descriptionKey: "settings.harnessResponseStyleDesc",
		anchor: "harness-response-style",
		globalField: "harnessResponseStyle",
		storage: "global",
		requiresFlag: "experimentalOwnHarness",
	},
	{
		id: "coordinator-autonomy",
		category: "agents",
		section: "dev3-agent",
		titleKey: "autonomy.settingTitle",
		descriptionKey: "autonomy.settingDesc",
		searchKeys: ["autonomy.title", "autonomy.always"],
		anchor: "coordinator-autonomy",
		storage: "sidecar",
		requiresFlag: "experimentalOwnHarness",
	},
	{
		id: "harness-subagent-roles",
		category: "agents",
		section: "dev3-agent",
		titleKey: "subagentRoles.title",
		descriptionKey: "subagentRoles.settingsDesc",
		searchKeys: ["subagentRoles.worker", "subagentRoles.scout", "subagentRoles.vision", "subagentRoles.reviewer", "subagentRoles.yourInstructions"],
		anchor: "harness-subagent-roles",
		storage: "sidecar",
		requiresFlag: "experimentalOwnHarness",
	},
	{
		id: "harness-own-subagents",
		category: "agents",
		section: "dev3-agent",
		titleKey: "subagentKinds.title",
		descriptionKey: "subagentKinds.desc",
		anchor: "harness-subagent-roles",
		storage: "sidecar",
		requiresFlag: "experimentalOwnHarness",
	},
	{
		id: "harness-auto-copy-selection",
		category: "agents",
		section: "dev3-agent",
		titleKey: "settings.harnessAutoCopySelection",
		descriptionKey: "settings.harnessAutoCopySelectionDesc",
		anchor: "harness-auto-copy-selection",
		globalField: "harnessAutoCopySelection",
		storage: "global",
		requiresFlag: "experimentalOwnHarness",
	},
	{
		id: "harness-coordinator-questions",
		category: "agents",
		section: "dev3-agent",
		titleKey: "settings.coordinatorQuestions",
		descriptionKey: "settings.coordinatorQuestionsDesc",
		searchKeys: ["settings.coordinatorQuestionsChatDesc", "settings.coordinatorQuestionsBothDesc"],
		anchor: "harness-coordinator-questions",
		globalField: "coordinatorQuestions",
		storage: "global",
		requiresFlag: "experimentalOwnHarness",
	},
	{
		id: "harness-image-gen",
		category: "agents",
		section: "dev3-agent",
		titleKey: "imageGen.setting.title",
		descriptionKey: "imageGen.setting.desc",
		anchor: "harness-image-gen",
		storage: "sidecar",
		requiresFlag: "experimentalOwnHarness",
	},
	{
		id: "auto-cleanup-task-history",
		category: "system",
		section: "system",
		titleKey: "settings.autoCleanupTaskHistory",
		descriptionKey: "settings.autoCleanupTaskHistoryDesc",
		anchor: "auto-cleanup-task-history",
		globalField: "autoCleanupTaskHistory",
		storage: "global",
	},
	{
		id: "log-retention",
		category: "system",
		section: "system",
		titleKey: "settings.logRetention",
		descriptionKey: "settings.logRetentionDesc",
		anchor: "log-retention",
		globalField: "logRetentionDays",
		storage: "global",
	},
	{
		id: "browser-notifications",
		category: "notifications",
		section: "notifications",
		titleKey: "settings.browserNotifications",
		descriptionKey: "settings.browserNotificationsDesc",
		anchor: "browser-notifications",
		storage: "browser",
	},
	{
		id: "push-notifications",
		category: "notifications",
		section: "notifications",
		titleKey: "settings.pushNotifications",
		descriptionKey: "settings.pushNotificationsDesc",
		anchor: "push-notifications",
		storage: "browser",
	},
	{
		id: "model-catalog",
		category: "models",
		section: "models",
		titleKey: "catalog.section",
		descriptionKey: "catalog.sectionDesc",
		anchor: "model-catalog",
		storage: "surface",
	},
	{
		id: "extensions-kill-switch",
		category: "extensions",
		section: "extensions",
		titleKey: "extensions.killSwitch",
		descriptionKey: "extensions.killSwitchDesc",
		anchor: "extensions-kill-switch",
		storage: "sidecar",
	},
	{
		id: "board-view-builtins",
		category: "extensions",
		section: "extensions",
		titleKey: "extensions.builtinsTitle",
		descriptionKey: "extensions.builtinsDesc",
		anchor: "board-view-builtins",
		storage: "sidecar",
	},
	{
		id: "extensions-installed",
		category: "extensions",
		section: "extensions",
		titleKey: "extensions.installedTitle",
		descriptionKey: "extensions.installedDesc",
		anchor: "extensions-installed",
		storage: "sidecar",
	},
	{
		id: "harness-mcp-servers",
		category: "agents",
		section: "dev3-agent",
		titleKey: "harness.mcp.title",
		descriptionKey: "harness.mcp.desc",
		anchor: "harness-mcp-servers",
		storage: "sidecar",
		requiresFlag: "experimentalOwnHarness",
	},
	{
		id: "token-saving-proxy",
		category: "system",
		section: "pxpipe-proxy",
		titleKey: "settings.pxpipeSection",
		descriptionKey: "settings.pxpipeSectionDesc",
		anchor: "token-saving-proxy",
		globalField: "pxpipeProxyEnabled",
		storage: "global",
	},
	{
		id: "simplify-mode",
		category: "appearance",
		section: "appearance",
		titleKey: "settings.simplifyMode",
		descriptionKey: "settings.simplifyModeDesc",
		anchor: "simplify-mode",
		globalField: "simplifiedMode",
		storage: "global",
	},
	{
		id: "experimental-terminal-bidi",
		category: "system",
		section: "advanced-experience",
		titleKey: "settings.terminalBidi",
		descriptionKey: "settings.terminalBidiDesc",
		anchor: "experimental-terminal-bidi",
		globalField: "experimentalTerminalBidi",
		storage: "global",
	},
	{
		id: "experimental-agent-traffic",
		category: "system",
		section: "advanced-experience",
		titleKey: "settings.agentTraffic",
		descriptionKey: "settings.agentTrafficDesc",
		anchor: "experimental-agent-traffic",
		globalField: "experimentalAgentTraffic",
		storage: "global",
	},
	{
		id: "experimental-own-harness",
		category: "system",
		section: "advanced-experience",
		titleKey: "settings.ownHarness",
		descriptionKey: "settings.ownHarnessDesc",
		anchor: "experimental-own-harness",
		globalField: "experimentalOwnHarness",
		storage: "global",
	},
	{
		id: "freeze-diagnostics",
		category: "system",
		section: "advanced-experience",
		titleKey: "settings.freezeDiagnostics",
		descriptionKey: "settings.freezeDiagnosticsDesc",
		anchor: "freeze-diagnostics",
		globalField: "freezeDiagnosticsEnabled",
		storage: "global",
	},
	{
		id: "telemetry",
		category: "system",
		section: "telemetry",
		titleKey: "settings.telemetry",
		descriptionKey: "settings.telemetryDesc",
		anchor: "telemetry",
		globalField: "telemetryDisabled",
		storage: "global",
	},
	{
		id: "developer-tools",
		category: "system",
		section: "developer-tools",
		titleKey: "settings.devTools",
		descriptionKey: "settings.devToolsDesc",
		anchor: "developer-tools",
		storage: "surface",
	},
] as const satisfies readonly SettingsEntry[];

/** Stable scroll targets that callers may deep-link to inside Settings. */
export type SettingsEntryAnchor = (typeof SETTINGS_ENTRIES)[number] extends infer Entry
	? Entry extends { readonly anchor: infer Anchor extends string }
		? Anchor
		: never
	: never;

/** GlobalSettings fields intentionally kept outside the visible settings registry. */
export const SETTINGS_GLOBAL_FIELD_EXCLUSIONS = [
	// Written by the Default agent row when it picks dev3; that row is registered under defaultAgentId.
	"defaultLaunchAgentId",
	"defaultLaunchConfigId",
	"defaultLaunchAccountId",
	// A new installation's mark that nobody chose the default agent yet; the host owns it.
	"defaultAgentStock",
	// The dashboard's own Skip and its way back.
	"firstStartSkipped",
	// The same for the Coordinator agent row, registered under coordinatorAgentId.
	"coordinatorLaunchAgentId",
	"coordinatorLaunchConfigId",
	"coordinatorLaunchAccountId",
	"hiddenControls",
	"personalHiddenControls",
	"simplifiedModeSource",
	// Arranged on the task header itself (right-click an item), not a settings row.
	"taskHeaderLayout",
	"resolvedTheme",
	// Rendered inside the theme entry, only while Beige is selected.
	"beigeDepth",
	"beigeWarmth",
	// Machine identity for analytics, not a preference — read-only in Debug -> Feature Flags.
	"analyticsDistinctId",
	"customBinaryPaths",
	"agentBinaryPaths",
	"agentCustomBinaryPaths",
	"strictAgentCustomBinaryPaths",
	"importShellEnv",
	"agentsLayoutRevision",
	"favorites",
	// Written by the account surfaces' "Auto (balanced)" default row, not a settings control.
	"autoAccountDefault",
	// Written by the accounts section's per-login Auto switch, not a settings control.
	"autoAccountExclusions",
	// One-way discovery flag for the header's `?`, set by opening help mode — not
	// a preference and deliberately not user-resettable.
	"helpModeDiscovered",
	// Which guided tours have already run. Progress, not a preference.
	"completedTours",
	// Which traffic presentation was last picked. A view mode chosen on the surface
	// itself (like the diff viewer's modes), not a settings row.
	"agentTrafficExperiment",
	// Legacy keys of the removed low-battery feature; kept on disk only so an older
	// co-installed build keeps its own state. No settings row.
	"lowBatteryEnabled",
	"lowBatteryDisabled",
	"lowBatteryAnnounced",
	// Edited inside the terminal-shell-prompt entry, which is registered by `shellPrompt`.
	"shellPromptCustom",
	// The Add Project dialog's auto-configure switch, remembered where it is flipped.
	"autoConfigureNewProjects",
	// The Add Project dialog's in-project storage switch, remembered where it is flipped.
	"newProjectsStoreInProject",
	// Edited inside the artifact-template entry, which is registered by `artifactTemplate`.
	"artifactTemplatePath",
	// Set with the artifact viewer's own button in a dev3 Agent task; the artifact-popup entry says so.
	"dockDev3AgentArtifacts",
	// A comparison for dev3's own development, not offered until its results are accepted.
	"claudeLifecycleShadow",
] as const satisfies readonly (keyof GlobalSettings)[];

/** Runtime list used by the registry integrity test; the type check catches schema drift. */
export const GLOBAL_SETTINGS_FIELDS = [
	"defaultAgentId",
	"defaultConfigId",
	"defaultLaunchAgentId",
	"defaultLaunchConfigId",
	"defaultLaunchAccountId",
	"defaultAgentStock",
	"firstStartSkipped",
	"taskSortOrder",
	"updateChannel",
	"theme",
	"resolvedTheme",
	"beigeDepth",
	"beigeWarmth",
	"analyticsDistinctId",
	"staticAccessCode",
	"cloneBaseDirectory",
	"autoConfigureNewProjects",
	"newProjectsStoreInProject",
	"customBinaryPaths",
	"agentBinaryPaths",
	"agentCustomBinaryPaths",
	"strictAgentCustomBinaryPaths",
	"experimentalTerminalBidi",
	"hiddenControls",
	"personalHiddenControls",
	"simplifiedModeSource",
	"simplifiedMode",
	"taskHeaderLayout",
	"experimentalAgentTraffic",
	"freezeDiagnosticsEnabled",
	"experimentalOwnHarness",
	"harnessResponseStyle",
	"harnessAutoCopySelection",
	"coordinatorQuestions",
	"agentTrafficExperiment",
	"playSoundOnTaskComplete",
	"playSoundOnTaskQuestions",
	"playSoundOnTaskReview",
	"externalApps",
	"windowsGit",
	"tipsDisabled",
	"telemetryDisabled",
	"helpModeDiscovered",
	"completedTours",
	"taskOpenMode",
	"returnToBoardOnActiveTaskClick",
	"digitsFollowSpaces",
	"terminalPathOpenMode",
	"defaultDiffViewMode",
	"openArtifactsInPopup",
	"dockDev3AgentArtifacts",
	"artifactTemplate",
	"artifactTemplatePath",
	"remoteSilentUpdate",
	"remoteConfirmTabClose",
	"remoteAutoFullscreen",
	"preventSleepWhileRunning",
	"autoCleanupTaskHistory",
	"logRetentionDays",
	"claudeLifecycleShadow",
	"importShellEnv",
	"agentEnvDefaults",
	"terminalShell",
	"dimInactivePanes",
	"terminalFullWidth",
	"codexFullScreen",
	"paneTitles",
	"confirmClosePane",
	"shellPrompt",
	"shellPromptCustom",
	"focusMode",
	"agentMessageToasts",
	"agentRateLimitTracking",
	"codexChatWithPermissionHooks",
	"statusLineShowAccount",
	"statusLineHideUsage",
	"autoAccountDefault",
	"autoAccountExclusions",
	"watchByDefault",
	"suggestCompletingTasksAfterMerge",
	"resumeAgentsOnPrReviewThreads",
	"completionOfferStyle",
	"prOriginTaskLink",
	"agentLaunchAutoApproveMinutes",
	"agentLaunchLimitMinutes",
	"startJobsAtOnce",
	"confirmExtraAgentClose",
	"resourceLevels",
	"autoHibernateMinutes",
	"autoHibernateConfirmMinutes",
	"agentsLayoutRevision",
	"pxpipeProxyEnabled",
	"remoteTunnel",
	"remotePort",
	"localNetworkAccess",
	"favorites",
	"keyboardShortcuts",
	"reviewModePrompt",
	"coordinatorPrompt",
	"coordinatorAgentId",
	"coordinatorConfigId",
	"coordinatorLaunchAgentId",
	"coordinatorLaunchConfigId",
	"coordinatorLaunchAccountId",
	"lowBatteryEnabled",
	"lowBatteryDisabled",
	"lowBatteryAnnounced",
] as const satisfies readonly (keyof GlobalSettings)[];

type RegisteredGlobalSettingsField = (typeof SETTINGS_ENTRIES)[number] extends infer Entry
	? Entry extends { readonly globalField?: infer Field }
		? Extract<Field, keyof GlobalSettings>
		: never
	: never;
type ExcludedGlobalSettingsField = (typeof SETTINGS_GLOBAL_FIELD_EXCLUSIONS)[number];
type MissingGlobalSettingsField = Exclude<
	keyof GlobalSettings,
	RegisteredGlobalSettingsField | ExcludedGlobalSettingsField
>;
type UnlistedGlobalSettingsField = Exclude<
	keyof GlobalSettings,
	(typeof GLOBAL_SETTINGS_FIELDS)[number]
>;

type CategoryOfSection<Section> = Extract<(typeof BUILTIN_SETTINGS_SECTIONS)[number], { id: Section }>["category"];
type MisplacedSettingsEntry = (typeof SETTINGS_ENTRIES)[number] extends infer Entry
	? Entry extends { readonly id: infer Id extends string; readonly category: infer Category; readonly section: infer Section }
		? Category extends CategoryOfSection<Section> ? never : Id
		: never
	: never;

/** Compile-time guard: a row lives in a section of its own category. */
export const SETTINGS_SECTION_INTEGRITY: Record<MisplacedSettingsEntry, never> = {};

/** Compile-time guards: adding a GlobalSettings field requires registry disposition. */
export const SETTINGS_REGISTRY_INTEGRITY: Record<MissingGlobalSettingsField, never> = {};
export const GLOBAL_SETTINGS_FIELDS_INTEGRITY: Record<UnlistedGlobalSettingsField, never> = {};

export function isSettingsCategoryId(value: string): value is SettingsCategoryId {
	return SETTINGS_CATEGORIES.some((category) => category.id === value);
}

/** Resolve a route/event section to the current category vocabulary. */
export function normalizeSettingsCategoryId(
	section?: SettingsRouteSectionId,
): SettingsCategoryId {
	if (!section) return SETTINGS_CATEGORIES[0].id;
	return (
		LEGACY_SETTINGS_CATEGORY_MAP[section as LegacySettingsSectionId] ??
		(isSettingsCategoryId(section) ? section : SETTINGS_CATEGORIES[0].id)
	);
}

export interface SettingsTarget {
	section?: SettingsRouteSectionId;
	/** The agent whose page is open; `anchor` and `preset` imply one of their own. */
	agent?: string;
	anchor?: string;
	preset?: { agentId: string };
}

/** The inner page of Agents that shows a row, or null for one on its category's own page. */
export function settingsEntryPage(entry: SettingsEntry): AgentSettingsPage | null {
	const section = BUILTIN_SETTINGS_SECTIONS.find(({ id }) => id === entry.section);
	return section && "page" in section ? section.page : null;
}

/** That inner page by name; null for a row on its category's own page. */
export function settingsEntryPageName(entry: SettingsEntry): string | null {
	const page = settingsEntryPage(entry);
	return page === "dev3" ? DEV3_AGENT.name : page === "claude" ? "Claude" : null;
}

/** The page a target opens. A named row decides over `section`, so a link written before the row moved still lands on it. */
export function settingsLocation({ section, agent, anchor, preset }: SettingsTarget): { category: SettingsCategoryId; agentId: string | null } {
	const entry = anchor ? (SETTINGS_ENTRIES as readonly SettingsEntry[]).find((candidate) => candidate.anchor === anchor) : undefined;
	const page = entry && settingsEntryPage(entry);
	const agentId = agent ?? preset?.agentId ?? (page === "dev3" ? DEV3_AGENT_ID : page === "claude" ? CLAUDE_SETTINGS_AGENT_ID : null);
	return { category: agentId ? "agents" : (entry?.category ?? normalizeSettingsCategoryId(section)), agentId };
}

/** The rows a built-in section owns, in registry order. */
export function settingsEntriesOfSection(section: BuiltinSettingsSectionId): readonly SettingsEntry[] {
	return SETTINGS_ENTRIES.filter((entry) => entry.section === section);
}

/** Whether a row is rendered under these settings: a beta-gated one only while its beta is on. */
export function settingsEntryShown(entry: SettingsEntry, settings: Pick<GlobalSettings, "experimentalOwnHarness">): boolean {
	return entry.requiresFlag === undefined || ownHarnessOn(settings);
}

/** Matches `query` against `entries` — the settings page passes what the sections slot holds. */
export function filterSettingsEntries(
	query: string,
	localizedText: (key: TranslationKey) => string,
	entries: readonly SettingsEntry[] = SETTINGS_ENTRIES,
): readonly SettingsEntry[] {
	const normalized = query.trim().toLocaleLowerCase();
	if (!normalized) return entries;
	return entries.filter((entry) => {
		const text = [entry.titleKey, entry.descriptionKey, ...(entry.searchKeys ?? [])].map((key) => localizedText(key)).join(" ");
		const haystack = withFormerAgentNames(text).toLocaleLowerCase();
		return haystack.includes(normalized);
	});
}

export function groupSettingsEntriesByCategory(
	entries: readonly SettingsEntry[],
) {
	return SETTINGS_CATEGORIES.map((category) => ({
		category,
		entries: entries.filter((entry) => entry.category === category.id),
	})).filter((group) => group.entries.length > 0);
}
