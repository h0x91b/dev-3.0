import { getNativeTaskAgents, previewTaskHandoffHandler, spawnAgentInTask } from "./tmux-pty/agent-spawn";
import { spawnBugHuntersInTask } from "./tmux-pty/bug-hunters";
import { checkDevServer, getDevServerStatus, restartDevServer, runDevServer, stopDevServer } from "./tmux-pty/dev-servers";
import { restartTask, resumeTask, wakeTaskShell } from "./tmux-pty/resume";
import { dismissCloneFailures, dismissSetupFailure, rerunSetupScript } from "./tmux-pty/setup-rerun";
import { checkWorktreeState, destroyProjectTerminal, getPortAllocations, getProjectPtyUrl, getProjectTerminalState, getPtyUrl, isProjectTerminalRunning, getTaskPorts, getTerminalPreview, openFileBrowser, terminalPtyStats } from "./tmux-pty/terminal-attach";
import { openUserTerminal } from "./tmux-pty/dev3-terminal";
import { exitCopyModeAllPanes, killTmuxSession, listTmuxSessions, quoteTerminalSelection, setResourceMonitorBoost, tmuxAltClickMoveCursor, tmuxLayout, tmuxPanesInMode, tmuxSearchCancel, tmuxSearchStep, tmuxSearchUpdate, tmuxWindowNavigate } from "./tmux-pty/tmux-control";

export { resolveBugHunterCompareRef, buildBugHunterPrompt } from "./tmux-pty/bug-hunters";
export { killDevServerSession, runDevServer, stopDevServer, restartDevServer, getDevServerStatus } from "./tmux-pty/dev-servers";
export { agentOfLegacyPane, assertNoMovedAgentPane, savedAgentVerdict, assertResumeAccountUsable, resolveResumeTargets, restoreReopenedExtraPanes, sessionStateOrLostCodexPane, ResumeUnavailableError, taskTerminalAlive, taskTerminalInUse, resumeTaskSession, wakeTaskShell } from "./tmux-pty/resume";
export type { ResumeTaskOptions, ResumeTaskSessionOutcome } from "./tmux-pty/resume";
export { launchTaskPty, addVirtualShellPane, launchColumnAgent, cleanupTaskTmuxState, handlePaneExited, routePaneExited, routePaneKilled, forgetClosedAgentPanes } from "./tmux-pty/task-launch";
export { tmuxAction, tmuxPaneCount, tmuxKillPane, readPaneLayout, tmuxPaneNavigate } from "./tmux-pty/tmux-control";
export type { PaneLayoutInfo } from "./tmux-pty/tmux-control";

export const tmuxPtyHandlers = {
	terminalPtyStats,
	runDevServer,
	checkDevServer,
	stopDevServer,
	restartDevServer,
	getDevServerStatus,
	openFileBrowser,
	getTerminalPreview,
	checkWorktreeState,
	getPtyUrl,
	getProjectPtyUrl,
	destroyProjectTerminal,
	getProjectTerminalState,
	isProjectTerminalRunning,
	getTaskPorts,
	getPortAllocations,
	listTmuxSessions,
	setResourceMonitorBoost,
	killTmuxSession,
	tmuxLayout,
	tmuxWindowNavigate,
	tmuxAltClickMoveCursor,
	exitCopyModeAllPanes,
	quoteTerminalSelection,
	tmuxPanesInMode,
	tmuxSearchUpdate,
	tmuxSearchStep,
	tmuxSearchCancel,
	openUserTerminal: (params: { projectId: string; taskId: string }) => openUserTerminal(params),
	spawnAgentInTask,
	previewTaskHandoff: previewTaskHandoffHandler,
	getNativeTaskAgents,
	spawnBugHuntersInTask,
	resumeTask,
	restartTask,
	wakeTaskShell,
	rerunSetupScript,
	dismissSetupFailure,
	dismissCloneFailures,
};
