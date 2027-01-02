export {
	escapeForDoubleQuotes,
	shellQuote,
	buildEnvExports,
	portableReadKey,
	buildCmdScript,
	setPushMessage,
	getPushMessage,
	getPushMessageLocal,
	isActive,
	resolveBinaryPath,
	bundledTmuxCandidates,
	tmuxSearchPaths,
	notifyWatchedTaskStatusChange,
	notifyWatchedTaskEvent,
	notifyFromCliDesktop,
	_resetWatchedNotificationState,
	setAppForeground,
	isAppForeground,
	setActiveContext,
	getActiveContext,
	setTerminalFocus,
	setFocusMode,
	isTerminalFocusActive,
	isNotificationSuppressed,
	activeNotificationSuppression,
	queueTerminalFocusToast,
	queueTerminalFocusAttention,
	dropQueuedAttention,
	dropQueuedAttentionReason,
	dropQueuedQuestionsAttention,
	isProjectSilenced,
	setStreamerPrivacy,
	pushCliToast,
	pushUserProfileNotice,
	pushAgentMessage,
	pushAgentClosedTask,
	pushCliAttention,
	pushCliShowImage,
	pushCliShowArtifact,
} from "./rpc-handlers/shared";
export {
	startMergeDetectionPoller,
	stopMergeDetectionPoller,
	clearMergeNotification,
	_resetMergePollerState,
	startPRDetectionPoller,
	stopPRDetectionPoller,
	_resetPRPollerState,
	checkOpenPRsForPromotion,
	_setScheduleRandomForTest,
} from "./lifecycle/activities";
export {
	createScratchTask,
	createTask,
	deleteTask,
	handleBellAutoStatus,
	launchTaskWithAgentChoice,
	moveTask,
	moveTaskIf,
	noticeRefusedApproval,
	resetTaskToTodo,
	setTaskStartBranch,
} from "./rpc-handlers/task-lifecycle";
export { activateTask, runCleanupScript, emitTaskSound } from "./lifecycle/executor";
export { triggerColumnAgentIfNeeded } from "./lifecycle/service";
export { resolveOperationalProjectConfig } from "./rpc-handlers/settings-config";
export {
	launchTaskPty,
	launchColumnAgent,
	handlePaneExited,
	routePaneExited,
	routePaneKilled,
	addVirtualShellPane,
} from "./rpc-handlers/tmux-pty";

import { withCodeErrorLog } from "./handler-code-errors";
import { appHandlers } from "./rpc-handlers/app-handlers";
import { terminalPathHandlers } from "./rpc-handlers/terminal-paths";
import { fileExplorerHandlers } from "./rpc-handlers/file-explorer";
import { settingsConfigHandlers } from "./rpc-handlers/settings-config";
import { taskLifecycleHandlers } from "./rpc-handlers/task-lifecycle";
import { gitOperationHandlers } from "./rpc-handlers/git-operations";
import { tmuxPtyHandlers } from "./rpc-handlers/tmux-pty";
import { notesLabelsHandlers } from "./rpc-handlers/notes-labels";
import { reviewCommentHandlers } from "./rpc-handlers/review-comments";
import { remoteAccessHandlers } from "./rpc-handlers/remote-access";
import { scriptsHandlers } from "./rpc-handlers/scripts";
import { portTunnelHandlers } from "./rpc-handlers/port-tunnels";
import { taskConversationHandlers } from "./rpc-handlers/task-conversation-handlers";
import { conversationImportHandlers } from "./rpc-handlers/conversation-import-handlers";
import { productivityStatsHandlers } from "./rpc-handlers/productivity-stats";
import { libraryHandlers } from "./rpc-handlers/library";
import { agentUsageHandlers } from "./rpc-handlers/agent-usage";
import { automationsHandlers } from "./rpc-handlers/automations";
import { modelCatalogHandlers } from "./rpc-handlers/model-catalog";
import { pxpipeProxyHandlers } from "./rpc-handlers/pxpipe-proxy";
import { claudeModsHandlers } from "./rpc-handlers/claude-mods";
import { agentAccountHandlers } from "./rpc-handlers/agent-accounts";
import { prCommentsHandlers } from "./rpc-handlers/pr-comments";
import { artifactMessageHandlers } from "./rpc-handlers/artifact-messages";
import { liveArtifactHandlers } from "./rpc-handlers/live-artifacts";
import { taskPanesHandlers } from "./rpc-handlers/task-panes";
import { spacesHandlers } from "./rpc-handlers/spaces";
import { boardViewsHandlers } from "./rpc-handlers/board-views";
import { extensionsHandlers } from "./rpc-handlers/extensions";
import { epicsHandlers } from "./rpc-handlers/epics";
import { userProfileHandlers } from "./rpc-handlers/user-profile";
import { meshHandlers } from "./rpc-handlers/mesh";
import { secretHandlers } from "./rpc-handlers/secrets";
import { heldAgentMessageHandlers } from "./rpc-handlers/held-agent-messages";
import { harnessChatHandlers } from "./rpc-handlers/harness-chats";
import { harnessImageGenHandlers } from "./rpc-handlers/harness-image-gen";
import { harnessConversationHandlers } from "./rpc-handlers/harness-conversation";
import { coordinatorAutonomyHandlers } from "./rpc-handlers/coordinator-autonomy";
import { harnessSubagentRoleHandlers } from "./rpc-handlers/harness-subagent-roles";
import { harnessSubagentKindHandlers } from "./rpc-handlers/harness-subagent-kinds";
import { harnessAccountsHandlers } from "./rpc-handlers/harness-accounts";
import { harnessMcpHandlers } from "./rpc-handlers/harness-mcp";
import { agentLossHandlers } from "./rpc-handlers/agent-loss";
import { resumeStoppedHandlers } from "./rpc-handlers/resume-stopped";
import { messageOfferHandlers } from "./rpc-handlers/message-offers";
import { unsentTextHandlers } from "./rpc-handlers/unsent-text";
import { permissionRequestHandlers } from "./rpc-handlers/permission-requests";

export const handlers = withCodeErrorLog({
	...secretHandlers,
	...harnessConversationHandlers,
	...coordinatorAutonomyHandlers,
	...harnessSubagentRoleHandlers,
	...harnessSubagentKindHandlers,
	...harnessImageGenHandlers,
	...harnessChatHandlers,
	...harnessAccountsHandlers,
	...harnessMcpHandlers,
	...messageOfferHandlers,
	...agentLossHandlers,
	...resumeStoppedHandlers,
	...permissionRequestHandlers,
	...appHandlers,
	...terminalPathHandlers,
	...fileExplorerHandlers,
	...settingsConfigHandlers,
	...taskLifecycleHandlers,
	...gitOperationHandlers,
	...tmuxPtyHandlers,
	...notesLabelsHandlers,
	...reviewCommentHandlers,
	...remoteAccessHandlers,
	...scriptsHandlers,
	...portTunnelHandlers,
	...taskConversationHandlers,
	...conversationImportHandlers,
	...productivityStatsHandlers,
	...libraryHandlers,
	...agentUsageHandlers,
	...automationsHandlers,
	...modelCatalogHandlers,
	...pxpipeProxyHandlers,
	...claudeModsHandlers,
	...agentAccountHandlers,
	...prCommentsHandlers,
	...artifactMessageHandlers,
	...liveArtifactHandlers,
	...taskPanesHandlers,
	...spacesHandlers,
	...boardViewsHandlers,
	...extensionsHandlers,
	...epicsHandlers,
	...userProfileHandlers,
	...meshHandlers,
	...heldAgentMessageHandlers,
	...unsentTextHandlers,
});
