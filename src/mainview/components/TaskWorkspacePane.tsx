import { useEffect, useRef, useState } from "react";
import type { Dispatch, DragEvent, MutableRefObject } from "react";
import { ACTIVE_STATUSES, type CodingAgent, type Project, type Task } from "../../shared/types";
import { harnessConversationKey } from "../../shared/harness-chats";
import { markDev3TerminalEnded, markTaskTerminalEnded, useDev3TaskTerminal, useWorkspaceChats } from "../harness/chat-selection";
import { useAgents } from "../hooks/useAgents";
import { DEV3_CONVERSATION_TAB, TaskTabs, agentTabId } from "./TaskTabs";
import { isDev3Variant } from "../../shared/dev3-agent";
import { getTaskOpenMode, taskClosedHomeRoute, type AppAction, type Route } from "../state";
import type { NavigationGuard } from "../navigation-guard";
import { api } from "../rpc";
import TaskTerminal from "./TaskTerminal";
import TaskCompletionStrip, { CompletionViewCoveredContext } from "./task-info-panel/TaskCompletionStrip";
import HarnessConversationView from "./HarnessConversationView";
import TaskPreparingView from "./TaskPreparingView";
import TaskDiffViewer from "./TaskDiffViewer";
import type { TaskInlineDiffRequest } from "./task-inline-diff";
import { useFileExplorerPrefs } from "../file-explorer-prefs";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import { useContainerWidth } from "../hooks/useContainerWidth";
import TaskDock from "../task-panels/TaskDock";
import { useTabShown } from "../task-panels/dock-layout";
import { closeTaskPanel, openTaskPanel } from "../task-panels/dock-store";
import { useTaskRunsWatch } from "../task-panels/task-runs";
import { SESSION_PANEL_ID } from "../task-panels/session-panel";
import { CONTEXT_PANEL_ID } from "../task-panels/context-panel";
import { setTopicsChat } from "../harness/decision-count";
import { TOPICS_PANEL_ID, useCoordinatorQuestions } from "../harness/topic-store";
import { coordinatorTopics } from "../harness/topics";
import { TerminalCompanion } from "../terminal-companion/TerminalCompanion";
import { useYaziLauncher } from "./task-info-panel/useYaziLauncher";
import { catchStrayFileDrag } from "../harness/stray-drop";

/** The agent a handoff reads, named only when every agent pane of the task runs the same one: a guess would mislead. */
function handoffSourceName(task: Task | undefined, agents: CodingAgent[]): string | null {
	const ids = new Set((task?.sessionState?.panes ?? []).map((pane) => pane.agentId).filter((id): id is string => !!id));
	if (ids.size !== 1) return null;
	const [id] = ids;
	return agents.find((agent) => agent.id === id)?.name ?? null;
}

// The conversation takes a drop and prevents first; the dock's drop goes to the composer too.
function catchDockFileDrop(e: DragEvent<HTMLDivElement>): void {
	if (!e.defaultPrevented) catchStrayFileDrag(e);
}

interface TaskWorkspacePaneProps {
	projectId: string;
	/** The space the task was opened from; leaving a deleted task returns to that space's board. */
	spaceId?: string | null;
	taskId: string;
	tasks: Task[];
	projects: Project[];
	navigate: (route: Route) => void;
	dispatch: Dispatch<AppAction>;
	inlineDiffRequest: TaskInlineDiffRequest | null;
	onCloseInlineDiff: () => void;
	navigationGuardRef?: MutableRefObject<NavigationGuard | null>;
	skipCopyModeReset?: boolean;
	/** Immersive fullscreen: §5 keeps that surface chrome-free, so it takes no
	 *  help zone. Every other mount site is an ordinary task screen. */
	immersive?: boolean;
}

function TaskWorkspacePane({
	projectId,
	spaceId = null,
	taskId,
	tasks,
	projects,
	navigate,
	dispatch,
	inlineDiffRequest,
	onCloseInlineDiff,
	navigationGuardRef,
	skipCopyModeReset = false,
	immersive = false,
}: TaskWorkspacePaneProps) {
	const task = tasks.find((item) => item.id === taskId);
	const project = projects.find((item) => item.id === projectId);
	const isNarrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const yazi = useYaziLauncher(task, project);
	const workspaceRef = useRef<HTMLDivElement>(null);
	const paneWidth = useContainerWidth(workspaceRef);
	const inlineDiffWasOpenRef = useRef(false);

	// The open task was deleted or moved away: leave its dead screen for the board. Asks the
	// server first, so a list briefly holding another project's tasks never bounces the user.
	const shownTaskRef = useRef<string | null>(null);
	useEffect(() => {
		if (task) {
			shownTaskRef.current = task.id;
			return;
		}
		if (shownTaskRef.current !== taskId) return;
		let cancelled = false;
		api.request.getTasks({ projectId }).then(
			(loaded) => {
				if (cancelled || loaded.some((item) => item.id === taskId)) return;
				shownTaskRef.current = null;
				navigate(spaceId ? { screen: "project", projectId, spaceId } : { screen: "project", projectId });
			},
			(err) => console.warn("Could not confirm the open task was deleted:", err),
		);
		return () => {
			cancelled = true;
		};
	}, [task, taskId, projectId, spaceId, navigate]);

	// A pane stuck in copy-mode at scroll position 0 is visually identical to a
	// live pane — silently swallows keystrokes until cleared. Reset on ordinary
	// terminal re-entry, but never as a side effect of the app-only fullscreen
	// remount because that would mutate user-owned tmux state.
	// A dev3 task has no terminal: its agent runs inside dev3.
	const standalone = isDev3Variant(task);
	const { chats, chat, primary: chatPrimary, terminal } = useWorkspaceChats(task);
	// Asleep, a task dev3 leads shows its chat, which wakes it; one a terminal agent leads shows the terminal's wake screen.
	const asleep = task?.hibernated === true;
	const tabbed = !!chats?.length && !!task && (!asleep || !!chatPrimary) && !task.preparing && !task.shuttingDown && ACTIVE_STATUSES.includes(task.status);
	const selected = tabbed ? chat : undefined;
	// Once a chat took over, the terminal is optional: its end never offers to close the task or revives its agent.
	const secondary = tabbed ? chatPrimary : undefined;
	// Asleep it mounts only when picked: a chat's Send wakes the task, and a wake screen left behind it would be stale.
	const terminalMounted = !secondary || (asleep ? !selected : terminal !== "ended");
	// Terminal agents that joined a dev3 task and the user's own shell get terminal tabs beside its conversation, which stays primary.
	const joined = useDev3TaskTerminal(standalone ? task : undefined);
	const explorer = useFileExplorerPrefs();
	const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null);
	const [activeWindowId, setActiveWindowId] = useState<string | null>(null);
	const [tabsShown, setTabsShown] = useState(false);
	const explorerEnabled = !immersive && !isNarrow && !!task?.worktreePath;
	// A dev3 task draws it beside its conversation only, not beside the preparing view or a joined terminal.
	const explorerPinned = explorerEnabled && explorer.mode === "pinned" && (!standalone || (!joined.selected && !task?.preparing));
	const conversationKey = harnessConversationKey(taskId, selected?.id);
	const harness = (standalone && !joined.selected) || !!selected;
	const agents = useAgents(selected?.handoff !== undefined);
	const terminalVisible = !inlineDiffRequest && (!standalone || joined.selected);
	useEffect(() => {
		if (!terminalVisible || skipCopyModeReset) return;
		api.request.exitCopyModeAllPanes({ taskId }).catch(() => {
			// best effort — session may not exist yet for brand-new tasks
		});
	}, [skipCopyModeReset, taskId, terminalVisible]);

	// A dev3 task opens with its Session and Context tabs in the dock, behind whatever the user had in front.
	useEffect(() => {
		if (!harness) return;
		openTaskPanel(conversationKey, SESSION_PANEL_ID, { activate: false });
		openTaskPanel(conversationKey, CONTEXT_PANEL_ID, { activate: false });
	}, [harness, conversationKey]);

	// A server's log comes to the front by itself, also when the agent started the server.
	useTaskRunsWatch(taskId, projectId, standalone && !!task?.worktreePath && !isNarrow && !immersive);

	// A coordinator's chat adds its Topics tab, which takes its questions off the dock above the composer.
	// A phone viewport, fullscreen and a hidden tab show none, so there they stay above the composer.
	useCoordinatorQuestions();
	const coordinator = coordinatorTopics(task, conversationKey);
	const topicsTabShown = useTabShown(conversationKey, TOPICS_PANEL_ID);
	const topics = coordinator && topicsTabShown && !isNarrow && !immersive;
	const topicsHidden = coordinator && !topicsTabShown && !isNarrow && !immersive;
	useEffect(() => {
		if (!harness) return;
		// Its tab is in front until the user picks another one here.
		if (coordinator) openTaskPanel(conversationKey, TOPICS_PANEL_ID, { activate: false, front: true });
		else closeTaskPanel(conversationKey, TOPICS_PANEL_ID);
	}, [harness, conversationKey, coordinator]);
	useEffect(() => setTopicsChat(conversationKey, topics), [conversationKey, topics]);

	// The diff is an in-place overlay, so closing it reveals the already-mounted
	// terminal instead of remounting it. Restore DOM focus explicitly; otherwise
	// keyboard shortcuts such as Cmd+V stay on <body> and never reach ghostty.
	useEffect(() => {
		if (inlineDiffRequest) {
			inlineDiffWasOpenRef.current = true;
			return;
		}
		if (!inlineDiffWasOpenRef.current) return;
		inlineDiffWasOpenRef.current = false;
		workspaceRef.current
			?.querySelector<HTMLElement>(harness ? '[data-testid="harness-composer-input"]' : '[data-terminal="true"]')
			?.focus({ preventScroll: true });
	}, [inlineDiffRequest, harness]);

	const panel = (id?: string) => {
		if ((!tabbed && !joined.shown) || !tabsShown) return {};
		const tab = agentTabId(taskId, id);
		return { role: "tabpanel", id: `${tab}-panel`, "aria-labelledby": tab };
	};

	const wake = async () => dispatch({ type: "updateTask", task: await api.request.wakeDev3Task({ projectId, taskId }) });

	const chatCompletion = task && project ? <TaskCompletionStrip task={task} project={project} variant="chat" /> : null;
	// Shown once, over what is on screen: a wake or error screen, a loading chat, the diff.
	const completionFallback = task && project ? <TaskCompletionStrip task={task} project={project} variant="fallback" /> : null;

	return (
		<div ref={workspaceRef} className="relative flex h-full w-full flex-col overflow-hidden" data-task-workspace={taskId} data-help-id={immersive ? undefined : "terminal.task"} data-tour-anchor={immersive ? undefined : "task.terminal"}>
			{(tabbed || joined.shown) && task && (
				// Hidden, not unmounted, behind the diff: the row remembers which windows have unread output.
				<div hidden={!!inlineDiffRequest} className="shrink-0">
					<TaskTabs
						key={task.id}
						task={task}
						chats={chats}
						chatId={standalone ? (joined.selected ? null : DEV3_CONVERSATION_TAB) : (selected?.id ?? null)}
						primary={secondary}
						ended={!!secondary && terminal === "ended"}
						onShown={setTabsShown}
						dispatch={dispatch}
						onToolbarSlot={setToolbarSlot}
						onActiveWindow={setActiveWindowId}
					/>
				</div>
			)}
			<div
				className={inlineDiffRequest ? "hidden" : "relative flex min-h-0 min-w-0 flex-1"}
				// A dev3 task has no worktree upload: a file that misses the conversation and lands on the dock must not
				// leave the app for the browser's own view of it (review 2693 N8).
				onDragOver={harness ? catchDockFileDrop : undefined}
				onDrop={harness ? catchDockFileDrop : undefined}
			>
				<CompletionViewCoveredContext.Provider value={!!inlineDiffRequest}>
				<div className="relative flex min-h-0 min-w-0 flex-1">
				{/* key={taskId} forces a fresh TaskTerminal instance per task.
				   Without it, the previous task's cached `ptyUrl` state is
				   still in scope when `taskId` changes, so TerminalView
				   first remounts with (old url + new taskId), repaints the
				   leaving task's content in the freshly re-created canvas,
				   then remounts again once the new url arrives — producing
				   the "clean of screen of the task we leave" flicker. */}
				{standalone && (
					<div {...panel(joined.shown ? DEV3_CONVERSATION_TAB : undefined)} inert={joined.selected} className={joined.selected ? "hidden" : "flex min-w-0 min-h-0 flex-1 flex-col"}>
						{/* Preparing (its setup script can run for minutes): progress and Cancel, like a terminal task's. */}
						{task?.preparing && project ? (
							<TaskPreparingView
								task={task}
								project={project}
								onCancelled={(updated) => {
									dispatch({ type: "updateTask", task: updated });
									navigate(taskClosedHomeRoute(projectId, getTaskOpenMode()));
								}}
							/>
						) : (
							// Same explorer as a terminal task's; no yazi, which needs a terminal. Insert path reaches the composer.
							<TerminalCompanion
								projectId={projectId}
								taskId={taskId}
								rootLabel={task?.branchName ?? task?.title ?? ""}
								enabled={explorerEnabled}
								rootSectionLabel={task?.branchName ?? undefined}
								onEditFolders={() => navigate({ screen: "project-settings", projectId, tab: "project" })}
							>
								<HarnessConversationView
									projectId={projectId}
									taskId={taskId}
									navigate={navigate}
									hibernated={asleep}
									review={task?.review}
									task={task}
									onWake={wake}
									shown={!joined.selected}
									completion={joined.selected ? null : chatCompletion}
									topics={topics}
									topicsHidden={topicsHidden}
								/>
							</TerminalCompanion>
						)}
					</div>
				)}
				{standalone && joined.shown && task && (
					<div {...panel()} inert={!joined.selected} className={joined.selected ? "flex min-w-0 min-h-0 flex-1 flex-col" : "hidden"}>
						<TaskTerminal
							key={taskId}
							projectId={projectId}
							taskId={taskId}
							tasks={tasks}
							projects={projects}
							navigate={navigate}
							dispatch={dispatch}
							hideInfoPanel
							background={!joined.selected}
							secondary
							workspaceTabs
							toolbarSlot={toolbarSlot}
							activeWindowId={activeWindowId}
							onEnded={() => markDev3TerminalEnded(task)}
						/>
					</div>
				)}
				{!standalone && (
					// One explorer for the terminal and its chat tabs: switching tabs never moves the tree.
					<TerminalCompanion
						projectId={projectId}
						taskId={taskId}
						rootLabel={task?.branchName ?? task?.title ?? ""}
						enabled={explorerEnabled}
						// yazi opens in the terminal, which a selected chat tab hides.
						onOpenYazi={task && terminalMounted && !selected ? yazi.launch : undefined}
						rootSectionLabel={task?.branchName ?? undefined}
						onEditFolders={() => navigate({ screen: "project-settings", projectId, tab: "project" })}
					>
						{terminalMounted && (
							<div {...panel()} inert={!!selected} className={selected ? "hidden" : "flex min-w-0 min-h-0 flex-1 flex-col"}>
								<TaskTerminal
									key={taskId}
									projectId={projectId}
									taskId={taskId}
									tasks={tasks}
									projects={projects}
									navigate={navigate}
									dispatch={dispatch}
									hideInfoPanel
									background={!!selected}
									secondary={!!secondary}
									workspaceTabs={tabbed}
									toolbarSlot={toolbarSlot}
									activeWindowId={activeWindowId}
									onEnded={secondary ? () => markTaskTerminalEnded(taskId, secondary.id) : undefined}
								/>
								{yazi.dialog}
							</div>
						)}
						{tabbed && chats.map((entry) => (
							<div key={entry.id} {...panel(entry.id)} className={entry === selected ? "flex min-w-0 min-h-0 flex-1 flex-col" : "hidden"}>
								{entry === selected && (
									<HarnessConversationView
										projectId={projectId}
										taskId={conversationKey}
										navigate={navigate}
										review={task.review}
										task={task}
										chat={entry}
										hibernated={asleep}
										onWake={wake}
										terminalAgents
										completion={chatCompletion}
										handoffSource={handoffSourceName(task, agents)}
										topics={topics}
										topicsHidden={topicsHidden}
									/>
								)}
							</div>
						))}
					</TerminalCompanion>
				)}
				{!inlineDiffRequest && completionFallback}
				</div>
				</CompletionViewCoveredContext.Provider>
				<TaskDock key={conversationKey} taskId={conversationKey} covered={!!inlineDiffRequest || immersive} canDock={!isNarrow} task={task} dev3={standalone || !!selected} paneWidth={paneWidth} explorerWidth={explorerPinned ? explorer.width : 0} />
			</div>

			{inlineDiffRequest && task && project && (
				<div className="absolute inset-0">
					<TaskDiffViewer
						task={task}
						project={project}
						request={inlineDiffRequest}
						onBack={onCloseInlineDiff}
						navigationGuardRef={navigationGuardRef}
					/>
					{completionFallback}
				</div>
			)}
		</div>
	);
}

export default TaskWorkspacePane;
