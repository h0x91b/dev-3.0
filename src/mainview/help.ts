import type { TranslationKey } from "./i18n";
import type { TaskStatus } from "../shared/types";

/**
 * Single source of truth for every inline-help topic (bible §5.4).
 *
 * Like `keymap.ts` and `tips/builtins.ts`, this registry declares help content as data:
 * the same topics feed the section-level `HelpSpot` (i) buttons, the
 * screen-wide help-mode overlay (`HelpOverlay`), and any future docs surface.
 * Help copy is NEVER hardcoded in components — components reference a topic id
 * and the card renders from here.
 *
 * A zone participates in help mode by carrying `data-help-id="<topic id>"` on
 * its container element (mirrors the hint overlay's `data-hint-id`).
 *
 * Coverage law + correlation invariant (bible §5.4): every user-facing
 * surface/section and every non-self-evident form field (`field.*` namespace)
 * must have a topic reachable in help mode, shipped in the same commit as the
 * UI. Every registry-backed HelpSpot auto-renders its `data-help-id`, and
 * `__tests__/help.test.ts` fails on dangling ids and orphan topics.
 */

/** Navigation-only actions a HelpCard link may trigger (read-only surface). */
export type HelpLinkAction = "open-keyboard-shortcuts" | "enter-help-mode";

export interface HelpTopic {
	/** Stable, unique id; also the `data-help-id` value for help-mode zones. */
	id: string;
	titleKey: TranslationKey;
	bodyKey: TranslationKey;
	/**
	 * Ids from `keymap.ts` rendered as shortcut chips on the card.
	 * Validated against the keymap registry by a test.
	 */
	shortcutIds?: string[];
	/** Optional navigation link at the card's bottom. */
	link?: { labelKey: TranslationKey; action: HelpLinkAction };
}

/**
 * Dismissing the header's first-run callout. Handled in `App.tsx`, which owns the
 * settings object — the same one-way flag entering help mode sets, so a user who
 * closes the callout is never nagged again either.
 */
export const HELP_ATTRACTOR_DISMISS_EVENT = "help:dismiss-attractor";

export const HELP_TOPICS: HelpTopic[] = [
	// ── Board columns ──
	{ id: "board.column.todo", titleKey: "help.board.column.todo.title", bodyKey: "help.board.column.todo.body" },
	{ id: "board.column.in-progress", titleKey: "help.board.column.inProgress.title", bodyKey: "help.board.column.inProgress.body" },
	{ id: "board.column.user-questions", titleKey: "help.board.column.userQuestions.title", bodyKey: "help.board.column.userQuestions.body" },
	{ id: "board.column.review-by-ai", titleKey: "help.board.column.reviewByAi.title", bodyKey: "help.board.column.reviewByAi.body" },
	{ id: "board.column.review-by-user", titleKey: "help.board.column.reviewByUser.title", bodyKey: "help.board.column.reviewByUser.body" },
	{ id: "board.column.review-by-colleague", titleKey: "help.board.column.reviewByColleague.title", bodyKey: "help.board.column.reviewByColleague.body" },
	{ id: "board.column.completed", titleKey: "help.board.column.completed.title", bodyKey: "help.board.column.completed.body" },
	{ id: "board.column.cancelled", titleKey: "help.board.column.cancelled.title", bodyKey: "help.board.column.cancelled.body" },

	// ── Board chrome ──
	{
		id: "board.filter-bar",
		titleKey: "help.board.filterBar.title",
		bodyKey: "help.board.filterBar.body",
		shortcutIds: ["focus-search"],
	},
	{
		id: "board.priority-filter",
		titleKey: "help.board.priorityFilter.title",
		bodyKey: "help.board.priorityFilter.body",
	},
	{
		id: "filters.dsl",
		titleKey: "help.filters.dsl.title",
		bodyKey: "help.filters.dsl.body",
		shortcutIds: ["focus-search"],
	},
	{ id: "board.task-card", titleKey: "help.board.taskCard.title", bodyKey: "help.board.taskCard.body" },

	// ── Dashboard ──
	{ id: "dashboard.projects", titleKey: "help.dashboard.projects.title", bodyKey: "help.dashboard.projects.body" },
	{ id: "dashboard.stats-entry", titleKey: "help.dashboard.statsEntry.title", bodyKey: "help.dashboard.statsEntry.body" },
	{ id: "dashboard.project-row", titleKey: "help.dashboard.projectRow.title", bodyKey: "help.dashboard.projectRow.body" },
	{ id: "dashboard.spaces", titleKey: "help.dashboard.spaces.title", bodyKey: "help.dashboard.spaces.body" },
	{ id: "dashboard.add-project", titleKey: "help.dashboard.addProject.title", bodyKey: "help.dashboard.addProject.body" },
	// The one project every install starts with, explained by nothing but a
	// four-word subtitle — so the first row a newcomer sees was the least
	// understandable one.
	{ id: "dashboard.ops-board", titleKey: "help.dashboard.opsBoard.title", bodyKey: "help.dashboard.opsBoard.body" },
	// First-run panel, shown while no git repository has been added yet. Not a
	// REQUIRED_HELP_SURFACES entry: it is conditional by design, like the memory
	// pill — but help mode must still be able to explain it while it is there.
	{ id: "dashboard.first-start", titleKey: "help.dashboard.firstStart.title", bodyKey: "help.dashboard.firstStart.body" },
	{ id: "dashboard.first-run", titleKey: "help.dashboard.firstRun.title", bodyKey: "help.dashboard.firstRun.body" },

	// ── Task inspector ──
	{
		id: "inspector.panel",
		titleKey: "help.inspector.panel.title",
		bodyKey: "help.inspector.panel.body",
		link: { labelKey: "help.ui.explainScreen", action: "enter-help-mode" },
	},
	{ id: "inspector.context-bar", titleKey: "help.inspector.contextBar.title", bodyKey: "help.inspector.contextBar.body" },
	{ id: "inspector.session-bar", titleKey: "help.inspector.sessionBar.title", bodyKey: "help.inspector.sessionBar.body" },
	{ id: "inspector.git-bar", titleKey: "help.inspector.gitBar.title", bodyKey: "help.inspector.gitBar.body" },
	{ id: "inspector.runtime-bar", titleKey: "help.inspector.runtimeBar.title", bodyKey: "help.inspector.runtimeBar.body" },
	{ id: "inspector.metadata", titleKey: "help.inspector.metadata.title", bodyKey: "help.inspector.metadata.body" },
	{ id: "inspector.notes", titleKey: "help.inspector.notes.title", bodyKey: "help.inspector.notes.body" },
	// Conditional: present only while a completion offer waits on the task, so not a REQUIRED_HELP_SURFACES entry.
	{ id: "task.completion-strip", titleKey: "help.task.completionStrip.title", bodyKey: "help.task.completionStrip.body" },

	// ── Diff viewer ──
	{ id: "diff.modes", titleKey: "help.diff.modes.title", bodyKey: "help.diff.modes.body" },
	{ id: "diff.review", titleKey: "help.diff.review.title", bodyKey: "help.diff.review.body" },
	{ id: "diff.files-aside", titleKey: "help.diff.filesAside.title", bodyKey: "help.diff.filesAside.body" },
	{ id: "diff.github-review", titleKey: "help.diff.githubReview.title", bodyKey: "help.diff.githubReview.body" },
	{ id: "diff.exec-config", titleKey: "help.diff.execConfig.title", bodyKey: "help.diff.execConfig.body" },

	// ── Settings sections ──
	{ id: "settings.agents", titleKey: "help.settings.agents.title", bodyKey: "help.settings.agents.body" },
	{ id: "settings.appearance", titleKey: "help.settings.appearance.title", bodyKey: "help.settings.appearance.body" },
	{ id: "settings.profile", titleKey: "help.settings.profile.title", bodyKey: "help.settings.profile.body" },
	{ id: "settings.tasks", titleKey: "help.settings.tasks.title", bodyKey: "help.settings.tasks.body" },
	{ id: "settings.notifications", titleKey: "help.settings.notifications.title", bodyKey: "help.settings.notifications.body" },
	{ id: "settings.keyboard", titleKey: "help.settings.keyboard.title", bodyKey: "help.settings.keyboard.body", shortcutIds: ["keyboard-shortcuts"] },
	{ id: "settings.terminal", titleKey: "help.settings.terminal.title", bodyKey: "help.settings.terminal.body" },
	{ id: "settings.accounts", titleKey: "help.settings.accounts.title", bodyKey: "help.settings.accounts.body" },
	{ id: "settings.system", titleKey: "help.settings.system.title", bodyKey: "help.settings.system.body" },
	{ id: "settings.workspace", titleKey: "help.settings.workspace.title", bodyKey: "help.settings.workspace.body" },
	{ id: "settings.devtools", titleKey: "help.settings.devtools.title", bodyKey: "help.settings.devtools.body" },
	{ id: "settings.rate-limits", titleKey: "help.settings.rateLimits.title", bodyKey: "help.settings.rateLimits.body" },
	{ id: "settings.pxpipe", titleKey: "help.settings.pxpipe.title", bodyKey: "help.settings.pxpipe.body" },
	{ id: "settings.advancedExperience", titleKey: "help.settings.advancedExperience.title", bodyKey: "help.settings.advancedExperience.body" },

	// ── Project settings (tabs) ──
	{ id: "project-settings.board", titleKey: "help.projectSettings.board.title", bodyKey: "help.projectSettings.board.body" },
	{ id: "project-settings.project", titleKey: "help.projectSettings.project.title", bodyKey: "help.projectSettings.project.body" },
	{ id: "project-settings.worktree", titleKey: "help.projectSettings.worktree.title", bodyKey: "help.projectSettings.worktree.body" },
	{ id: "project-settings.automations", titleKey: "help.projectSettings.automations.title", bodyKey: "help.projectSettings.automations.body" },

	// ── Stats ──
	{ id: "stats.overview", titleKey: "help.stats.overview.title", bodyKey: "help.stats.overview.body" },
	{ id: "stats.model-configuration", titleKey: "help.stats.modelConfiguration.title", bodyKey: "help.stats.modelConfiguration.body" },

	// ── Modals ──
	{ id: "modal.create-task", titleKey: "help.modal.createTask.title", bodyKey: "help.modal.createTask.body" },
	{ id: "modal.launch-variants", titleKey: "help.modal.launchVariants.title", bodyKey: "help.modal.launchVariants.body" },
	{ id: "modal.add-project", titleKey: "help.modal.addProject.title", bodyKey: "help.modal.addProject.body" },
	{ id: "modal.import-conversations", titleKey: "help.modal.importConversations.title", bodyKey: "help.modal.importConversations.body" },
	{ id: "modal.spawn-agent", titleKey: "help.modal.spawnAgent.title", bodyKey: "help.modal.spawnAgent.body" },
	{ id: "modal.migrate-to-dev3", titleKey: "help.modal.migrateToDev3.title", bodyKey: "help.modal.migrateToDev3.body" },
	{ id: "modal.task-detail", titleKey: "help.modal.taskDetail.title", bodyKey: "help.modal.taskDetail.body" },
	{ id: "modal.automation", titleKey: "help.modal.automation.title", bodyKey: "help.modal.automation.body" },
	{ id: "modal.schedule-message", titleKey: "help.modal.scheduleMessage.title", bodyKey: "help.modal.scheduleMessage.body" },
	{ id: "modal.bug-hunters", titleKey: "help.modal.bugHunters.title", bodyKey: "help.modal.bugHunters.body" },

	// ── Viewers & workspace ──
	{ id: "viewer.images", titleKey: "help.viewer.images.title", bodyKey: "help.viewer.images.body" },
	{ id: "viewer.artifact", titleKey: "help.viewer.artifact.title", bodyKey: "help.viewer.artifact.body" },
	{ id: "workspace.topics", titleKey: "help.workspace.topics.title", bodyKey: "help.workspace.topics.body" },

	// ── Terminal ──
	{ id: "terminal.quick-shell", titleKey: "help.terminal.quickShell.title", bodyKey: "help.terminal.quickShell.body" },
	// The biggest thing on the task screen and, until now, the only one help mode
	// said nothing about. Mounted on the ordinary task screen only — the immersive
	// fullscreen terminal stays chrome-free (§5).
	{ id: "terminal.task", titleKey: "help.terminal.task.title", bodyKey: "help.terminal.task.body" },

	// ── Form fields ──
	{ id: "field.task-branch", titleKey: "help.field.taskBranch.title", bodyKey: "help.field.taskBranch.body" },
	{ id: "field.streamer-mode", titleKey: "help.field.streamerMode.title", bodyKey: "help.field.streamerMode.body" },

	// ── Header / sidebar ──
	{
		id: "header.utilities",
		titleKey: "help.header.utilities.title",
		bodyKey: "help.header.utilities.body",
		link: { labelKey: "help.ui.openShortcuts", action: "open-keyboard-shortcuts" },
	},
	{ id: "header.rateLimits", titleKey: "help.header.rateLimits.title", bodyKey: "help.header.rateLimits.body" },
	{ id: "header.memory", titleKey: "help.header.memory.title", bodyKey: "help.header.memory.body" },
	{ id: "header.systemLoad", titleKey: "help.header.systemLoad.title", bodyKey: "help.header.systemLoad.body" },
	// Remote-only and conditional, like the memory pill: registered so help mode can
	// explain it, deliberately not in REQUIRED_HELP_SURFACES, which covers surfaces
	// that are always there.
	{
		id: "header.connectionQuality",
		titleKey: "help.header.connectionQuality.title",
		bodyKey: "help.header.connectionQuality.body",
	},
	{ id: "header.tmux-sessions", titleKey: "help.header.tmuxSessions.title", bodyKey: "help.header.tmuxSessions.body" },
	// Both agent-traffic topics are conditional — the glyph exists only while agents
	// are talking, and the log is an overlay the user opens — so they are registered
	// for help mode but stay out of REQUIRED_HELP_SURFACES, same as the memory pill.
	{
		id: "header.agent-traffic",
		titleKey: "help.header.agentTraffic.title",
		bodyKey: "help.header.agentTraffic.body",
		shortcutIds: ["agent-traffic-log"],
	},
	{ id: "traffic.log", titleKey: "help.traffic.log.title", bodyKey: "help.traffic.log.body" },
	{ id: "sidebar.active-tasks", titleKey: "help.sidebar.activeTasks.title", bodyKey: "help.sidebar.activeTasks.body" },
	// Three glyphs and no labels: the one control on the task screen that changes
	// what the whole list means, and it explained itself only through tooltips.
	{ id: "sidebar.scope", titleKey: "help.sidebar.scope.title", bodyKey: "help.sidebar.scope.body" },
	{ id: "sidebar.show-hidden", titleKey: "help.sidebar.showHidden.title", bodyKey: "help.sidebar.showHidden.body" },

	// ── Tips ──
	// Occupies prime real estate on an empty board, so a newcomer meets it before
	// they meet a task. Conditional (tips can be switched off), hence registered
	// but not a REQUIRED_HELP_SURFACES entry.
	{ id: "tips.card", titleKey: "help.tips.card.title", bodyKey: "help.tips.card.body" },
];

/**
 * Coverage floor (bible §5.4 "help coverage is owed, not earned").
 *
 * The dangling/orphan checks in `help.test.ts` only police ids that are ALREADY
 * referenced — a §5 surface with NO help id at all reads as "fine" to them. This
 * curated list is the positive contract: every canonical §5 surface/section (and
 * every non-self-evident field we commit to explaining) MUST resolve to a topic
 * AND be reachable in help mode. The drift test asserts both, so a new surface
 * cannot ship uncovered — the same lockstep `keymap.ts` imposes on shortcuts.
 *
 * Scope: surfaces/sections only, not every sub-zone (e.g. `diff.files-aside`
 * lives in the registry but isn't a required floor entry). Dynamic
 * `board.column.*` ids are intentionally omitted — they mount via
 * `statusHelpTopicId` and are guarded by the per-status test instead.
 *
 * Deliberately EXCLUDED (documented, not oversight): transient nav/help overlays
 * (command palette, keyboard-shortcuts reference, hint overlay, task switcher),
 * confirm/error/search modals, native/browser menu bars, the **immersive
 * fullscreen** terminal (§5 forbids its chrome — the ordinary task screen's
 * terminal is `terminal.task` and IS required), and the Diagnostics surface
 * (§5.5 — remote-only, conditional, self-evident, earned entry).
 */
export const REQUIRED_HELP_SURFACES: string[] = [
	// Board
	"board.filter-bar",
	"board.priority-filter",
	"filters.dsl",
	"board.task-card",
	// Dashboard
	"dashboard.projects",
	"dashboard.stats-entry",
	"dashboard.project-row",
	"dashboard.spaces",
	"dashboard.add-project",
	"dashboard.ops-board",
	// Task inspector
	"inspector.panel",
	"inspector.context-bar",
	"inspector.session-bar",
	"inspector.git-bar",
	"inspector.runtime-bar",
	"inspector.metadata",
	"inspector.notes",
	// Diff review viewer (§5.3)
	"diff.modes",
	"diff.review",
	"diff.files-aside",
	"diff.github-review",
	"diff.exec-config",
	// Viewers & workspace
	"viewer.images",
	"viewer.artifact",
	"workspace.topics",
	// Terminal
	"terminal.quick-shell",
	"terminal.task",
	// Global settings sections
	"settings.agents",
	"settings.appearance",
	"settings.profile",
	"settings.tasks",
	"settings.notifications",
	"settings.keyboard",
	"settings.terminal",
	"settings.accounts",
	"settings.system",
	"settings.workspace",
	"settings.devtools",
	"settings.rate-limits",
	"settings.pxpipe",
	// Project settings tabs
	"project-settings.board",
	"project-settings.project",
	"project-settings.worktree",
	"project-settings.automations",
	// Stats
	"stats.overview",
	"stats.model-configuration",
	// Modals (create/config surfaces owed help)
	"modal.create-task",
	"modal.launch-variants",
	"modal.add-project",
	"modal.import-conversations",
	"modal.spawn-agent",
	"modal.migrate-to-dev3",
	"modal.task-detail",
	"modal.automation",
	"modal.schedule-message",
	"modal.bug-hunters",
	// Header / sidebar
	"header.utilities",
	"header.rateLimits",
	"header.tmux-sessions",
	"sidebar.active-tasks",
	"sidebar.scope",
	"sidebar.show-hidden",
	// Form fields (non-self-evident behavior)
	"field.task-branch",
	"field.streamer-mode",
];

const TOPIC_BY_ID = new Map(HELP_TOPICS.map((topic) => [topic.id, topic]));

/** DOM event used to deliver HelpCard link actions to App-level handlers. */
export const HELP_LINK_ACTION_EVENT = "help:link-action";

/**
 * Fire a HelpCard navigation link action. `App.tsx` listens and routes:
 * `open-keyboard-shortcuts` → shortcuts modal, `enter-help-mode` → HelpOverlay.
 * An event (not prop drilling) so any surface can host a HelpSpot without
 * plumbing callbacks through the tree.
 */
export function dispatchHelpLinkAction(action: HelpLinkAction): void {
	window.dispatchEvent(new CustomEvent(HELP_LINK_ACTION_EVENT, { detail: action }));
}

export function helpTopic(id: string): HelpTopic | undefined {
	return TOPIC_BY_ID.get(id);
}

/** The board-column help topic for a task status. */
export function statusHelpTopicId(status: TaskStatus): string {
	return `board.column.${status}`;
}
