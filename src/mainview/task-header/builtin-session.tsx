import { useChatSelected } from "../task-panels/dock-store";
import { useState, type ComponentType } from "react";
import { ACTIVE_STATUSES, isCoordinatorTask, isTaskStoppedOnFailure, taskUsesWorktree } from "../../shared/types";
import { api } from "../rpc";
import { toast } from "../toast";
import { DEV3_AGENT_ID, hasDev3Terminal, isChatLed, isDev3Variant } from "../../shared/dev3-agent";
import { pendingMigration } from "../../shared/harness-chats";
import { useAgents } from "../hooks/useAgents";
import { focusHarnessChat, useDev3TaskTerminal, useWorkspaceChats } from "../harness/chat-selection";
import { useT } from "../i18n";
import { useIsSimplifyViewApplied } from "../hooks/useIsControlHidden";
import type { TranslationKey } from "../i18n";
import Tooltip from "../components/Tooltip";
import ScheduledMessagesChip from "../components/ScheduledMessagesChip";
import HeldMessagesChip from "../components/HeldMessagesChip";
import TaskPaneControls from "../components/task-info-panel/TaskPaneControls";
import { AddAgentIcon, FindBugsIcon, HibernateIcon, MigrateToDev3Icon, NewTerminalIcon, PlayIcon, SendLaterIcon } from "../components/TaskIcons";
import type { SlotItemProps } from "../plugins/SlotItems";
import type { TaskHeaderItem, TaskHeaderScope } from "./registry";
import { useTaskHeaderInternals, useTaskHeaderScope, useTaskHeaderSurface } from "./scope";
import { SHEET_ROW_CLASS } from "./sheet-row";

/**
 * The Session/Agent bar (bible §5.1, panel 3) as built-in items. The dialogs these items
 * open have one owner, the header (`useTaskSessionController`), because the panel's
 * restore control (chrome) opens them too. Hiding and moving them is the host's. ⚙ worktree settings, restore, help and
 * shortcuts stay host chrome.
 */

// --- gates -----------------------------------------------------------------------------

/** Every session control drives the task's live agent: an active task with a worktree. */
function hasLiveSession({ task }: TaskHeaderScope): boolean {
	return ACTIVE_STATUSES.includes(task.status) && !!task.worktreePath;
}

function canHuntBugs(scope: TaskHeaderScope): boolean {
	return hasLiveSession(scope) && taskUsesWorktree(scope.project, scope.task);
}

function canHibernate(scope: TaskHeaderScope): boolean {
	const { task } = scope;
	return hasLiveSession(scope) && !task.hibernated && !task.preparing && !task.shuttingDown;
}

function canResumeStopped(scope: TaskHeaderScope): boolean {
	const { task } = scope;
	return isTaskStoppedOnFailure(task) && !task.preparing && !task.shuttingDown;
}

/**
 * A terminal agent can join any running task; a dev3 task opens a tmux session for it, which the native
 * terminal backend (all of Windows) does not offer.
 */
function canAddAgent(scope: TaskHeaderScope): boolean {
	if (!isDev3Variant(scope.task)) return hasLiveSession(scope);
	return canHibernate(scope) && scope.task.terminalBackend !== "native";
}

/** A terminal task has its shell already; one a dev3 chat leads gets one on request. */
function canOpenTerminal(scope: TaskHeaderScope): boolean {
	return isChatLed(scope.task) && canHibernate(scope);
}

/** A dev3 task has panes only while a joined agent or the user's shell runs beside its chat. */
function hasPanes({ task }: TaskHeaderScope): boolean {
	return !isDev3Variant(task) || hasDev3Terminal(task);
}

/** A coordinator whose terminal agent is still primary can move to a dev3 chat in place (tmux only: chats live beside its panes). */
function canMigrateToDev3(scope: TaskHeaderScope): boolean {
	const { task } = scope;
	return canHibernate(scope) && isCoordinatorTask(task) && task.terminalBackend !== "native" && !task.primaryChatId;
}

/** The desktop session bar; the narrow summary bar carries no session controls. */
function useOnDesktopBar(): boolean {
	const surface = useTaskHeaderSurface();
	const { layout } = useTaskHeaderInternals();
	return surface === "bar" && !layout.narrow;
}

/** Simplified Mode applies on the sheet; personal hiding does not, the phone has no restore control. */
function useOnSheet(): boolean {
	const surface = useTaskHeaderSurface();
	const simplified = useIsSimplifyViewApplied();
	return surface === "sheet" && !simplified;
}

// --- items -----------------------------------------------------------------------------

const BAR_BUTTON_CLASS = "task-anim flex items-center gap-1 px-2 py-1 rounded-lg transition-colors text-fg-3 hover:text-fg hover:bg-elevated border border-edge";
const BAR_ICON_CLASS = "w-[1.05rem] h-[1.05rem]";
const BAR_LABEL_CLASS = "text-micro font-semibold whitespace-nowrap";

function ChevronRightIcon() {
	return (
		<svg className="h-4 w-4 shrink-0 text-fg-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
			<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
		</svg>
	);
}

function ResumeStoppedItem() {
	const t = useT();
	const { task, project, dispatch } = useTaskHeaderScope();
	const { layout, closeSheet } = useTaskHeaderInternals();
	const onBar = useOnDesktopBar();
	const onSheet = useOnSheet();
	const [resuming, setResuming] = useState(false);

	async function handleResume() {
		if (resuming) return;
		setResuming(true);
		try {
			const res = await api.request.resumeStoppedTask({ projectId: project.id, taskId: task.id });
			if (res.task) dispatch({ type: "updateTask", task: res.task });
			if (!res.resumed) {
				toast.error(t("task.resumeStoppedFailed", { error: res.reason ?? "" }), { taskId: task.id });
			}
		} catch (err) {
			toast.error(t("task.resumeStoppedFailed", { error: String(err) }), { taskId: task.id });
		} finally {
			setResuming(false);
		}
	}

	if (onSheet) {
		return (
			<button
				type="button"
				data-testid="task-actions-resume-stopped"
				disabled={resuming}
				aria-busy={resuming}
				onClick={() => {
					closeSheet();
					void handleResume();
				}}
				className={`${SHEET_ROW_CLASS} disabled:opacity-50`}
			>
				<PlayIcon className="h-5 w-5 shrink-0 text-accent" />
				<span className="flex-1">
					<span className="block text-sm font-medium">{resuming ? t("task.resumingStopped") : t("task.resumeStopped")}</span>
					{task.turnFailure?.reason && <span className="block text-xs text-fg-2 truncate">{task.turnFailure.reason}</span>}
				</span>
			</button>
		);
	}
	if (!onBar) return null;
	return (
		<Tooltip content={task.turnFailure?.reason ?? t("task.resumeStopped")} detail={t("task.resumeStoppedDetail")}>
			<button
				type="button"
				data-testid="task-header-resume-stopped"
				onClick={() => void handleResume()}
				disabled={resuming}
				aria-busy={resuming}
				aria-label={t("task.resumeStopped")}
				className="task-anim flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-accent-fill hover:bg-accent-fill-hover text-white transition-[background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] disabled:cursor-wait disabled:opacity-60"
			>
				<PlayIcon className="w-3 h-3" />
				{!layout.compact && <span className={BAR_LABEL_CLASS}>{resuming ? t("task.resumingStopped") : t("task.resumeStopped")}</span>}
			</button>
		</Tooltip>
	);
}

function BugHuntersItem() {
	const t = useT();
	const { layout, session, closeSheet } = useTaskHeaderInternals();
	const onBar = useOnDesktopBar();
	const onSheet = useOnSheet();
	if (onSheet) {
		return (
			<button
				type="button"
				data-testid="task-actions-bug-hunters"
				onClick={() => {
					closeSheet();
					session.openBugHunters();
				}}
				className={SHEET_ROW_CLASS}
			>
				<FindBugsIcon className="h-5 w-5 shrink-0 text-danger" />
				<span className="flex-1 text-sm font-medium">{t("bugHunters.buttonLabel")}</span>
				<ChevronRightIcon />
			</button>
		);
	}
	if (!onBar) return null;
	return (
		<Tooltip content={t("bugHunters.buttonTooltip")} detail={t("ttip.infoPanel.bugHunters")}>
			<button onClick={session.openBugHunters} className={BAR_BUTTON_CLASS} aria-label={t("bugHunters.buttonTooltip")}>
				<FindBugsIcon className={BAR_ICON_CLASS} />
				{!layout.compact && <span className={BAR_LABEL_CLASS}>{t("bugHunters.buttonLabel")}</span>}
			</button>
		</Tooltip>
	);
}

function NewTerminalItem() {
	const t = useT();
	const { task } = useTaskHeaderScope();
	// A chat that took over leads only while Bobr is on.
	const { primary } = useWorkspaceChats(task);
	const { layout, session, closeSheet } = useTaskHeaderInternals();
	const onBar = useOnDesktopBar();
	const onSheet = useOnSheet();
	if (!isDev3Variant(task) && !primary) return null;
	if (onSheet) {
		return (
			<button
				type="button"
				data-testid="task-actions-new-terminal"
				disabled={session.openingTerminal}
				onClick={() => {
					closeSheet();
					void session.openTerminal();
				}}
				className={`${SHEET_ROW_CLASS} disabled:opacity-50`}
			>
				<NewTerminalIcon className="h-5 w-5 shrink-0 text-accent-emphasis" />
				<span className="flex-1">
					<span className="block text-sm font-medium">{t("userTerminal.new")}</span>
					<span className="block text-xs text-fg-2">{t("userTerminal.newHint")}</span>
				</span>
			</button>
		);
	}
	if (!onBar) return null;
	return (
		<Tooltip content={t("userTerminal.new")} detail={t("userTerminal.newHint")}>
			<button type="button" data-testid="task-new-terminal" disabled={session.openingTerminal} onClick={() => void session.openTerminal()} className={`${BAR_BUTTON_CLASS} disabled:opacity-50`} aria-label={t("userTerminal.new")}>
				<NewTerminalIcon className={BAR_ICON_CLASS} />
				{!layout.compact && <span className={BAR_LABEL_CLASS}>{t("harness.terminalTab")}</span>}
			</button>
		</Tooltip>
	);
}

function SpawnAgentItem() {
	const t = useT();
	const { task } = useTaskHeaderScope();
	const { layout, session, closeSheet } = useTaskHeaderInternals();
	const onBar = useOnDesktopBar();
	const onSheet = useOnSheet();
	if (onSheet) {
		return (
			<button
				type="button"
				data-testid="task-actions-spawn-agent"
				onClick={() => {
					closeSheet();
					session.openSpawnAgent();
				}}
				className={SHEET_ROW_CLASS}
			>
				<AddAgentIcon className="h-5 w-5 shrink-0 text-success" />
				<span className="flex-1 text-sm font-medium">{t("tmux.spawnExtraAgent")}</span>
				<ChevronRightIcon />
			</button>
		);
	}
	if (!onBar) return null;
	return (
		<Tooltip content={t("tmux.spawnExtraAgentDesc")} detail={t(isDev3Variant(task) ? "ttip.infoPanel.spawnAgentDev3" : "ttip.infoPanel.spawnAgent")}>
			<button onClick={session.openSpawnAgent} className={BAR_BUTTON_CLASS} aria-label={t("tmux.spawnExtraAgentDesc")}>
				<AddAgentIcon className={BAR_ICON_CLASS} />
				{!layout.compact && <span className={BAR_LABEL_CLASS}>{t("tmux.spawnExtraAgent")}</span>}
			</button>
		</Tooltip>
	);
}

/**
 * Accent-outlined and labelled even when the bar is compact: the one way into dev3 for a running coordinator has to be
 * found without opening anything. Shown only while Own harness offers dev3; a summary in flight reads as progress.
 */
function MigrateToDev3Item() {
	const t = useT();
	const { task } = useTaskHeaderScope();
	const { layout, session, closeSheet } = useTaskHeaderInternals();
	const onBar = useOnDesktopBar();
	const onSheet = useOnSheet();
	const offered = useAgents(onBar || onSheet).some((agent) => agent.id === DEV3_AGENT_ID);
	if (!offered || (!onBar && !onSheet)) return null;
	const migrating = pendingMigration(task);
	const label = t(migrating ? "harness.migrating" : "harness.migrate");
	// A second click while it summarizes shows that chat instead of starting another.
	const open = migrating ? () => focusHarnessChat(task.id, migrating.id) : session.openMigrateToDev3;
	if (onSheet) {
		return (
			<button
				type="button"
				data-testid="task-actions-migrate-dev3"
				onClick={() => {
					closeSheet();
					open();
				}}
				className={SHEET_ROW_CLASS}
			>
				<MigrateToDev3Icon className="h-5 w-5 shrink-0 text-accent-emphasis" />
				<span className="flex-1 text-sm font-medium">{label}</span>
				{!migrating && <ChevronRightIcon />}
			</button>
		);
	}
	return (
		<Tooltip content={label} detail={t(migrating ? "harness.migratingHint" : "harness.migrateHint")}>
			<button
				type="button"
				data-testid="task-migrate-dev3"
				onClick={open}
				aria-label={label}
				className={`task-anim flex items-center gap-1 px-2 py-1 rounded-lg border transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.96] text-accent-emphasis border-accent/40 hover:bg-accent/10`}
			>
				{migrating
					? <span className="w-[1.05rem] h-[1.05rem] rounded-full border-2 border-accent/30 border-t-accent motion-safe:animate-spin" aria-hidden="true" />
					: <MigrateToDev3Icon className={BAR_ICON_CLASS} />}
				{!layout.tight && <span className={BAR_LABEL_CLASS}>{label}</span>}
			</button>
		</Tooltip>
	);
}

/** Queues a message to the live agent; the compact "Later" label keeps the bar tight. */
function SendLaterItem() {
	const t = useT();
	const { layout, session } = useTaskHeaderInternals();
	if (!useOnDesktopBar()) return null;
	return (
		<Tooltip content={t("task.sendLater")} detail={t("task.sendLaterHint")}>
			<button onClick={session.openScheduleMessage} className={BAR_BUTTON_CLASS} aria-label={t("task.sendLater")}>
				<SendLaterIcon className={BAR_ICON_CLASS} />
				{!layout.compact && <span className={BAR_LABEL_CLASS}>{t("task.sendLaterShort")}</span>}
			</button>
		</Tooltip>
	);
}

/**
 * Parks the task: kills the agent, its tmux session and the dev server, keeps the worktree.
 * Amber, not danger: red means "destroys something you cannot get back". The skull is the
 * bar's one filled glyph on purpose, so it stops the eye before the tooltip explains.
 */
function HibernateItem() {
	const t = useT();
	const { layout, session, closeSheet } = useTaskHeaderInternals();
	const onBar = useOnDesktopBar();
	const onSheet = useOnSheet();
	if (onSheet) {
		return (
			<button
				type="button"
				data-testid="task-actions-hibernate"
				disabled={session.hibernating}
				onClick={() => {
					closeSheet();
					void session.hibernate();
				}}
				className={`${SHEET_ROW_CLASS} disabled:opacity-50`}
			>
				<HibernateIcon className="h-5 w-5 shrink-0 text-warning-strong" />
				<span className="flex-1 text-sm font-medium">{t("task.hibernate")}</span>
			</button>
		);
	}
	if (!onBar) return null;
	return (
		<Tooltip content={t("task.hibernate")} detail={t("task.hibernateHint")}>
			<button
				data-testid="task-hibernate-button"
				onClick={session.hibernate}
				disabled={session.hibernating}
				className="task-anim warning-paper flex items-center gap-1 px-2 py-1 rounded-lg transition-colors text-warning-strong hover:bg-warning/15 border border-warning/30 disabled:opacity-50"
				aria-label={t("task.hibernate")}
			>
				{session.hibernating ? (
					<span className="w-[1.05rem] h-[1.05rem] animate-spin rounded-full border-2 border-warning/30 border-t-warning" />
				) : (
					<HibernateIcon className={BAR_ICON_CLASS} />
				)}
				{!layout.compact && <span className={BAR_LABEL_CLASS}>{t("task.hibernateShort")}</span>}
			</button>
		</Tooltip>
	);
}

/** Messages held behind an agent prompt, then the pending scheduled ones; both open downward. */
function ScheduledMessagesItem() {
	const { task, project, dispatch } = useTaskHeaderScope();
	if (!useOnDesktopBar()) return null;
	return (
		<>
			<HeldMessagesChip taskId={task.id} placement="down" />
			<ScheduledMessagesChip task={task} project={project} dispatch={dispatch} placement="down" />
		</>
	);
}

function PaneControlsItem() {
	const { task } = useTaskHeaderScope();
	const { layout } = useTaskHeaderInternals();
	const chatSelected = useChatSelected(task.id);
	const beside = useDev3TaskTerminal(isDev3Variant(task) ? task : undefined);
	const terminalInFront = isDev3Variant(task) ? beside.selected : !chatSelected;
	if (!useOnDesktopBar() || !terminalInFront) return null;
	return (
		<>
			<div className="w-px h-6 self-center bg-edge flex-shrink-0 mx-1" aria-hidden="true" />
			<TaskPaneControls taskId={task.id} compact={layout.tight} />
		</>
	);
}

/** Most session controls drive a terminal agent, which a dev3 task has not; `dev3` marks the ones its inbox serves too. */
function item(id: string, component: ComponentType<SlotItemProps>, when?: TaskHeaderItem["when"], dev3 = false): TaskHeaderItem {
	const scoped: TaskHeaderItem["when"] = (scope) => (dev3 || !isDev3Variant(scope.task)) && (when ? when(scope) : true);
	return { id: `builtin:session.${id}`, region: "session", label: `taskHeaderItem.session.${id}` as TranslationKey, component, when: scoped };
}

/** The session bar, left to right; the narrow sheet's session section reads the same order. */
export const SESSION_ITEMS: readonly TaskHeaderItem[] = [
	item("resume-stopped", ResumeStoppedItem, canResumeStopped, true),
	item("migrate", MigrateToDev3Item, canMigrateToDev3),
	item("bug-hunters", BugHuntersItem, canHuntBugs),
	item("new-terminal", NewTerminalItem, canOpenTerminal, true),
	item("spawn-agent", SpawnAgentItem, canAddAgent, true),
	item("send-later", SendLaterItem, hasLiveSession, true),
	item("hibernate", HibernateItem, canHibernate, true),
	item("scheduled-messages", ScheduledMessagesItem, hasLiveSession, true),
	item("pane-controls", PaneControlsItem, hasPanes, true),
];
