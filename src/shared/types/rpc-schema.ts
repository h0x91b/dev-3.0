import type { ChatExtension } from "../chat-extension";
import type { HarnessAwayEntry, HarnessAwayFacts } from "../harness-away";
import type { HarnessImageGenView } from "../image-gen";
import type { AttentionWords } from "../attention-reasons";
import type { MeshUserAction, MeshView } from "../mesh";
import type { AnswerLevelEdit, KnowledgeLevel, UserProfile, UserProfileEdit, UserProfileNotice } from "../user-profile";
import type { AgentClosedTaskPayload } from "../agent-closed-task";
import type { AgentLossNotice } from "../agent-loss";
import type { AutoHibernateSuggestion } from "../auto-hibernate";
import type { InterfaceOnboardingRequest, InterfaceOnboardingResponse } from "../interface-onboarding";
import type { RPCSchema } from "electrobun/bun";
import type { ButtonReplyResult } from "../extension-reply";
import type { HarnessMcpOverview, HarnessMcpPick, HarnessMcpServerInput, HarnessMcpServerView, HarnessMcpTestResult } from "../harness-mcp";
import type { PageMemoryCounters } from "../page-memory";
import type { RestartChat, RestartCommands, QuitWork, RestartWaitState } from "../restart-wait";
import type { ImportConversationsResult, ImportableConversationView } from "../conversation-import-model";
import type { SpawnAgentResult, TaskHandoffOptions } from "../conversation-handoff-model";
import type { TaskConversationView } from "../task-conversation-model";
import type { AgentRateLimitsReport } from "../rate-limits";
import type { LibraryReport } from "../library";
import type { Dev3RunKind, Dev3RunLog, Dev3RunLogCursor, Dev3RunView } from "../dev3-task-runs";
import type { AutoAccountPreview } from "../account-routing";
import type { AccountLoginState, AgentAccount, AgentAccountKind, AgentAccountsState, ClaudePickLaunches, ClaudeSlotModels, PinnedClaudeLogin, ProjectClaudeLogin } from "../agent-accounts";
import type { TerminalBackendIdentity } from "../terminal-backend-identity";
import type { SelectionQuoteResult } from "../selection-quote";
import type { TaskPaneState, TaskPaneAction, TmuxCloseWindowResult } from "../task-panes";
import type { MainAgentOutcome } from "../main-agent";
import type { DeepLinkNav } from "../deep-link";
import type { TaskPrRefPreview, TaskPrRefResolution } from "../task-refs";
import type { GitHubRefPreview } from "../github-refs";
import type { ReviewComment, ReviewReplyAuthor, SentReviewComment } from "../review";
import type { LiveChange } from "../live-artifact";
import type { TelemetryProfile } from "../telemetry-profile";
import type { AttentionEvent } from "../attention-report";
import type { AgentPromptDelivery, SentAgentMessage } from "../agent-prompt-delivery";
import type { SecretRequest } from "../secret-request";
import type { AgentMessageLogPage } from "../agent-message-log";
import type { NotificationLogPage } from "../notification-log";
import type { LogRetentionUsage } from "../log-retention";
import type { TaskPeekSnapshot } from "../task-peek";
import type { TaskSoundStatus } from "../task-sound-statuses";
import type { ChangelogEntry, UpdateChangelog, UpdatePopoverPreview } from "./changelog";
import type { TaskResetConsent, TaskResetResult, TaskStatus, WorktreeAccessState } from "./task-status";
import type { CoordinatorAutonomyView, DecisionKind } from "../coordinator-autonomy";
import type { TaskPriority } from "./task-priority";
import type { AwsProfileList } from "../aws-profiles";
import type { BedrockAccount } from "../bedrock-accounts";
import type { AwsSignInState, AwsSignInTarget } from "../aws-sign-in";
import type { HarnessAccountsState, HarnessSignInMethod, HarnessSignInState } from "../harness-accounts";
import type { HarnessContextLimitsSetting, HarnessContextLimitsState } from "../harness-context-limits";
import type { HarnessContextManifest } from "../harness-context";
import type { HarnessContextChange, HarnessContextChoicesState } from "../harness-context-choices";
import type { HarnessHistorySearchParams, HarnessHistorySearchResult } from "../harness-history-search";
import type { HarnessContextBudgets } from "../harness-context-budget";
import type { HarnessSubagentRole, RouteProblem, SubagentRoleSelection, SubagentRoleScope, SubagentRoleView, SubagentSetupAnswer, SubagentSetupItem, SubagentSetupProblem } from "../harness-subagent-roles";
import type { HarnessComposerState, HarnessContextBudgetChange, HarnessContextBudgetSaved, HarnessConversation, HarnessBackgroundWork, HarnessCommandOutput,
	HarnessConversationEvent, HarnessDelivery, HarnessModelOption, HarnessModelRef, HarnessPendingSource, HarnessPromptImage, HarnessQuestionPick, HarnessQueuedMessage, HarnessSettledQuestion, HarnessSteerRecall, HarnessSteerResult, HarnessSubagentTranscript, HarnessThinkingLevel, HarnessSteerInterruptOutcome, HarnessToolAbortOutcome, HarnessUsage } from "../harness-conversation";
import type { FinishedTopicsCursor, HarnessDiscussion, HarnessDiscussionAnchor } from "../harness-discussions";
import type { HarnessHistoryPage, HarnessUserMessagePlace, HistoryAnchor } from "../harness-history";
import type { FirstJobStart, FirstStart, PickedFolder } from "../first-start";
import type { TaskCompletionOwner, TaskType } from "./task-type";
import type { Task } from "./task";
import type { TaskLineageIndex } from "./task-origin";
import type { ColumnAgentConfig, ColumnAgentFailureReason, ColumnAgentIdentity } from "./column-agents";
import type { AgentModelAvailability, CodingAgent } from "./coding-agents";
import type { AgentLiveModels } from "../agent-live-models";
import type { ExternalApp, FilePreviewResult, GlobalSettings, NativeTerminalAvailability, ResolvedTerminalPath, TaskTerminalBackendInfo, TipState } from "./global-settings";
import type { ModelCatalogView, ModelSidecarStatus, PxpipeProxyStatus } from "./model-routing";
import type { ClaudeModStatus } from "./claude-mods";
import type { FinishedTaskDetail } from "../finished-task-cards";
import type { AddProjectFailure, AutoConfigureResult, BoardCopyFailureReason, BoardCopyOffer, ConfigSourceEntry, Dev3RepoConfig, GitHubCliStatus, FirstVersionPlanResult, GitInitOffer, Project, ProjectSettingsUpdate, PrResolveFailureReason, ShellAvailability, ShellPromptPreview } from "./project";
import type { CustomColumn, Label } from "./labels-columns";
import type { Space, SpacesFile } from "./spaces";
import type { BoardFilterState } from "../board-filter-state";
import type { BoardRef, BoardViewState, NamedViewChange, NamedViewChangeResult } from "../board-view-state";
import type { ExtensionInspection, ExtensionSource, ExtensionsOverview, InstalledExtension } from "../extensions";
import type { ExtensionFailureRecord, ExtensionFailureReport, ExtensionFailuresSnapshot } from "../extension-failures";
import type { Epic, EpicMember, EpicsFile } from "./epics";
import type { AgentCancellationRequest, AgentCompletionRequest, AgentLaunchChoice, AgentLaunchRequest, LaunchAfterUntil, LaunchVariant, PendingMergeOffer, TaskDialogSubject } from "./agent-launch";
import type { ScheduledMessageTarget } from "./scheduled-messages";
import type { ChatMediaRequest } from "../reply-media";
import type { LiveArtifact, SharedArtifact, SharedImage, SharedMediaDeleteSummary } from "./shared-media";
import type { ScriptPlacement, ScriptRunner, ScriptSource, WorktreeScripts } from "./package-scripts";
import type { NativeTaskAgent, TaskSessionState } from "./task-lifecycle";
import type { UnsentEntry, UnsentSave, UnsentSaved, UnsentSend } from "../unsent-text";
import type { Automation, AutomationDraft } from "./automations";
import type { NoteSource } from "./task-notes";
import type { BranchStatus, MergeRoute, TaskDiffMode, TaskDiffResponse, TaskRebaseOutcome, UnsavedWork } from "./git-status";
import type { PRCheckInfo, PRCIStatus, PRInfo, PRMergeState, PRReviewDecision, PRReviewState, RefreshTaskPrStatusResult, ReviewedPullRequest, TaskPRCommentsPayload } from "./pull-requests";
import type { ExposedPort, PortInfo, ResourceUsage, SystemLoadSnapshot, SystemMemorySnapshot, WorktreeDiskUsage, WorktreeOrphanGroup } from "./system-resources";
import type { ProjectPtyAttach, ProjectTerminalState, PtyThroughputStats, TmuxLayout, TmuxSessionInfo, TmuxWindowEntry } from "./tmux";
import type { DevServerStatus, DevServerSummary } from "./dev-server";
import type { RemoteAccessStatus, RemoteNetInterface } from "./remote";
import type { AgentCheckResult, AgentSkillInfo, HarnessReadinessReport, HarnessSkillList, LaunchLocationIssue, RequirementCheckResult, RosettaWarningInfo, RuntimeVersions, TmuxRestartImpact, TmuxServerNotice } from "./environment";
import type { ExplorerListing, FolderListing, ProjectFolder } from "./file-explorer";
import type { AgentUsageReport, ProductivityStats } from "./usage-stats";
import type { ClaudeFolderNotice, ClaudeFolderSwitchImpact } from "../claude-folder-notice";
import type { MessageOfferView } from "../message-offers";
import type { CoordinatorJob } from "../coordinator-jobs";
import type { TaskApproval } from "../task-approvals";
import type { WaitingCard, WaitingCardKind } from "../waiting-cards";
import type { PermissionCardView, PermissionDecision } from "../permission-requests";
import type { KindSaved, SubagentKindInput, SubagentKindList, SubagentKindProposal } from "../harness-subagent-kinds";


/** Renderer translation keys a host-raised toast may carry; the English `message` stays its fallback. */
export type CliToastMessageKey =
	| "kanban.launchAccountRemoved"
	| "kanban.launchLimitStarted"
	| "kanban.launchLimitCarriedOut"
	| "kanban.completionApprovalOutdated"
	| "kanban.claudeFolderLoginExposed"
	| "kanban.claudeFolderGitError"
	| "kanban.launchAwsProfileMissing"
	| "kanban.awsProfilesChangedFromCli"
	| "kanban.handoffHeldBehindPrompt"
	| "kanban.heldMessageBackInDraft"
	| "kanban.cleanupFailed"
	| "kanban.cleanupFailedDeleted"
	| "kanban.cleanupTimedOut"
	| "kanban.cleanupTimedOutDeleted"
	| "kanban.cleanupSessionGone"
	| "kanban.cleanupSessionGoneDeleted"
	| "kanban.cleanupNoStatus"
	| "kanban.cleanupNoStatusDeleted"
	| "kanban.cleanupCouldNotStart"
	| "kanban.cleanupCouldNotStartDeleted"
	| "kanban.openCodeSetupWatchExpired"
	| "spawnAgent.sourceNotClosed"
	| "terminal.restoreDone"
	| "terminal.restorePartial";

export type RendererLogLevel = "debug" | "info" | "warn" | "error";

// ---- CLI socket protocol ----

export interface CliRequest {
	id: string;
	method: string;
	params: Record<string, unknown>;
	/**
	 * Endpoint token, sent only over the Windows loopback-TCP transport (a
	 * loopback port has none of a socket file's access control). Absent on every
	 * Unix-socket request, which keeps that wire format unchanged. See
	 * `src/shared/cli-endpoint.ts`.
	 */
	token?: string;
}

/** A teardown that left the task folder behind after git dropped its link. */
export const CLI_FAILURE_WORKTREE_HALF_REMOVED = "worktree-half-removed";
/** The agent asked to complete work the user has not reacted to yet. */
export const CLI_FAILURE_COMPLETION_TOO_EARLY = "completion-too-early";

export type CliFailureReason = typeof CLI_FAILURE_WORKTREE_HALF_REMOVED | typeof CLI_FAILURE_COMPLETION_TOO_EARLY;

export interface CliResponse {
	id: string;
	ok: boolean;
	data?: unknown;
	error?: string;
	/** Machine-readable cause of a failure, for the few the CLI gives their own exit code. */
	reason?: CliFailureReason;
}

// ---- RPC schema ----

/** agents.json could not be read: its presets were restored from the last-known-good
 *  copy, or (no usable copy) built-in defaults are being served. `backupFile` is the
 *  basename of the copy of the unreadable bytes, next to agents.json. */
export interface AgentsStoreNotice {
	kind: "recovered" | "unreadable";
	backupFile: string | null;
}

export type AppRPCSchema = {
	bun: RPCSchema<{
		requests: {
			listSecretRequests: { params: {}; response: SecretRequest[] };
			respondToSecretRequest: { params: { requestId: string; secret?: string }; response: boolean };
			getProjects: {
				params: void;
				response: Project[];
			};
			reorderProjects: {
				params: { projectIds: string[] };
				response: Project[];
			};
			getSpaces: {
				params: Record<string, never>;
				response: SpacesFile;
			};
			createSpace: {
				params: { name: string; projectIds: string[] };
				response: Space;
			};
			renameSpace: {
				params: { spaceId: string; name: string };
				response: Space;
			};
			deleteSpace: {
				params: { spaceId: string };
				response: void;
			};
			setProjectSpaces: {
				params: { projectId: string; spaceIds: string[] };
				response: { file: SpacesFile; autoDeleted: Space[] };
			};
			setSpaceSensitive: {
				params: { spaceId: string; sensitive: boolean };
				response: Space;
			};
			reorderSpaces: {
				params: { order: string[] };
				response: SpacesFile;
			};
			reorderMixedOrder: {
				params: { ids: string[] };
				response: SpacesFile;
			};
			setDigitSlots: {
				params: { slots: (string | null)[] };
				response: SpacesFile;
			};
			reorderSpaceProjects: {
				params: { spaceId: string; projectIds: string[] };
				response: Space;
			};
			/** Board-view selection, layouts and named presets of one project or space board (`board-views.json`, `board-saved-views.json`). */
			getBoardViewState: {
				params: { board: BoardRef };
				response: BoardViewState;
			};
			setBoardViewState: {
				params: { board: BoardRef; state: BoardViewState };
				response: BoardViewState;
			};
			/** One named saved view edit, applied to `board-saved-views.json` under its lock. */
			changeNamedBoardView: {
				params: { board: BoardRef; change: NamedViewChange };
				response: NamedViewChangeResult;
			};
			/** Persisted Active | All visibility of one board (`board-filters.json`). */
			getBoardFilterState: {
				params: { board: BoardRef };
				response: BoardFilterState;
			};
			setBoardFilterState: {
				params: { board: BoardRef; state: BoardFilterState };
				response: BoardFilterState;
			};
			/** Board-view extensions (`~/.dev3.0/extensions/`), the kill switch and built-in toggles. */
			listExtensions: {
				params: void;
				response: ExtensionsOverview;
			};
			/** Reads and validates a picked or dropped extension without running it. Desktop only. */
			inspectExtension: {
				params: ExtensionSource;
				response: ExtensionInspection;
			};
			/**
			 * Copies the extension in and records trust; `consent` is required unless it is already trusted. `codeHash` is
			 * the inspection's: a source that changed since is refused. Desktop only.
			 */
			installExtension: {
				params: ExtensionSource & { consent: boolean; codeHash: string };
				response: InstalledExtension;
			};
			/** `codeHash` is the row's, as the consent dialog showed it: a folder that changed since is refused. */
			trustExtension: {
				params: { id: string; codeHash: string };
				response: InstalledExtension;
			};
			setExtensionEnabled: {
				params: { id: string; enabled: boolean };
				response: void;
			};
			setBuiltinBoardViewEnabled: {
				params: { viewId: string; enabled: boolean };
				response: void;
			};
			/** MCP servers of dev3 agent chats (`shared/harness-mcp.ts`); never a secret value, only names and masks. */
			listHarnessMcpServers: {
				params: void;
				response: HarnessMcpOverview;
			};
			/** Adds (no `previousName`) or edits a server; it stays off until approved. Desktop only. */
			saveHarnessMcpServer: {
				params: { server: HarnessMcpServerInput; previousName?: string };
				response: HarnessMcpServerView;
			};
			/** The consent for every chat, bound to the definition the click was made on. Desktop only. */
			approveHarnessMcpServer: {
				params: HarnessMcpPick;
				response: HarnessMcpServerView;
			};
			disableHarnessMcpServer: {
				params: { name: string };
				response: void;
			};
			removeHarnessMcpServer: {
				params: { name: string };
				response: void;
			};
			/** Connects one approved server once and lists its tools. Desktop only. */
			testHarnessMcpServer: {
				params: { name: string };
				response: HarnessMcpTestResult;
			};
			/** The kill switch. A remote session may only turn it off. */
			setExtensionsEnabled: {
				params: { enabled: boolean };
				response: void;
			};
			uninstallExtension: {
				params: { id: string };
				response: void;
			};
			/** The bundle of an active extension, for the renderer's loader. */
			getExtensionSource: {
				params: { id: string };
				response: string;
			};
			/** Each extension's current failure and recent history since the app started (in memory). */
			getExtensionFailures: {
				params: void;
				response: ExtensionFailuresSnapshot;
			};
			/** A renderer reports a failure of an extension it runs; bun validates, bounds and broadcasts it. */
			reportExtensionFailure: {
				params: ExtensionFailureReport;
				response: void;
			};
			/** A renderer has the extension's plugin running, which ends its current failure; `waiting` when it has not started yet. */
			reportExtensionLoaded: {
				params: { id: string; codeHash?: string; waiting?: boolean };
				response: void;
			};
			/** A renderer drew one of the extension's items without a crash; sent once per item and load. */
			reportExtensionRendered: {
				params: { id: string; codeHash?: string; itemId: string };
				response: void;
			};
			getUserProfile: {
				params: Record<string, never>;
				response: UserProfile;
			};
			/** The person's own change on the profile page. Never reachable from the CLI. */
			/** The user's change under an answer of this chat, or its Undo: the profile first, then the chat's agent hears of it. */
			setAnswerLevel: {
				params: { projectId: string; taskId: string; edit: AnswerLevelEdit; written?: KnowledgeLevel };
				response: UserProfile;
			};
			/** Null while the closed beta is locked. */
			getMesh: {
				params: Record<string, never>;
				response: MeshView | null;
			};
			meshAct: {
				params: { action: MeshUserAction; value?: string; deviceId?: string };
				response: { result: string | null };
			};
			meshPing: {
				params: { deviceId: string };
				response: { latencyMs: number | null };
			};
			editUserProfile: {
				params: { edit: UserProfileEdit };
				response: UserProfile;
			};
			getEpics: {
				params: Record<string, never>;
				response: EpicsFile;
			};
			/** Every task in any epic, across all projects. */
			getEpicMembers: {
				params: Record<string, never>;
				response: EpicMember[];
			};
			createEpic: {
				params: { name: string; color?: string };
				response: Epic;
			};
			/** Rename, recolour, archive or unarchive. There is deliberately no delete. */
			updateEpic: {
				params: { epicId: string; name?: string; color?: string; archived?: boolean };
				response: Epic;
			};
			/** Set or clear one task's epic; never propagates to its children. */
			setTaskEpic: {
				params: { projectId: string; taskId: string; epicId: string | null };
				response: Task;
			};
			listDirectory: {
				params: { path?: string | null; includeFiles?: boolean; showHidden?: boolean; markExtensions?: boolean };
				response: FolderListing;
			};
			/** One level of the file explorer tree, gated to the task worktree or project checkout. */
			listExplorerDirectory: {
				params: { projectId: string; taskId?: string | null; relPath?: string; insideIgnored?: boolean; folder?: string | null };
				response: ExplorerListing;
			};
			/** Folders shown beside the project in the file explorer and on the dashboard. `fresh` skips the short backend cache. */
			getProjectFolders: {
				params: { projectId: string; withBranch?: boolean; fresh?: boolean };
				response: ProjectFolder[];
			};
			listAgentSkills: {
				params: { projectPath?: string | null };
				response: AgentSkillInfo[];
			};
			createCustomColumn: {
				params: { projectId: string; name: string; color?: string };
				response: CustomColumn;
			};
			updateCustomColumn: {
				params: { projectId: string; columnId: string; name?: string; color?: string; llmInstruction?: string; agentConfig?: ColumnAgentConfig | null };
				response: CustomColumn;
			};
			renameBuiltinColumn: {
				params: { projectId: string; status: TaskStatus; name: string | null };
				response: Project;
			};
			deleteCustomColumn: {
				params: { projectId: string; columnId: string };
				response: void;
			};
			moveTaskToCustomColumn: {
				params: { taskId: string; projectId: string; customColumnId: string | null };
				response: Task;
			};
			reorderColumns: {
				params: { projectId: string; columnOrder: string[] };
				response: Project;
			};
			reorderLabels: {
				params: { projectId: string; labelOrder: string[] };
				response: Project;
			};
			addProject: {
				/** `name` is optional: the backend derives it from the path, which is the
				 *  only side that knows how to spell a path on its own platform. */
				/** `autoConfigure` writes detected settings to `.dev3/config.local.json`; `autoConfigured` reports the outcome.
				 *  `gitWorkflow: false` adds the folder with the git workflow off, git repository or not. */
				params: { path: string; name?: string; autoConfigure?: boolean; gitWorkflow?: boolean; boardCopy?: boolean };
				response: { ok: true; project: Project; autoConfigured?: AutoConfigureResult; boardCopyOffer?: BoardCopyOffer; storageKeptHome?: true; claudeFolder?: ClaudeFolderNotice } | AddProjectFailure;
			};
			cloneAndAddProject: {
				params: { url: string; baseDir: string; repoName?: string; progressId?: string; autoConfigure?: boolean; boardCopy?: boolean };
				response: { ok: true; project: Project; autoConfigured?: AutoConfigureResult; boardCopyOffer?: BoardCopyOffer; storageKeptHome?: true; claudeFolder?: ClaudeFolderNotice } | { ok: false; error: string };
			};
			createDirectory: {
				params: { parentPath: string; name: string };
				response: { ok: true; path: string } | { ok: false; error: string };
			};
			initAndAddProject: {
				/** `initNonEmpty`: the user confirmed initializing a folder that already has files.
				 *  `firstVersionPlanId`: the first commit also holds the files of that plan. */
				params: { path: string; name?: string; initNonEmpty?: boolean; firstVersionPlanId?: string; autoConfigure?: boolean; boardCopy?: boolean };
				response: { ok: true; project: Project; gitInit?: GitInitOffer; autoConfigured?: AutoConfigureResult; boardCopyOffer?: BoardCopyOffer; storageKeptHome?: true; claudeFolder?: ClaudeFolderNotice } | AddProjectFailure;
			};
			planFirstVersion: {
				params: { path: string };
				response: FirstVersionPlanResult;
			};
			/**
			 * Restore an EMPTY board from the copy in its project folder (`.dev3/board/`).
			 * Refuses a board with tasks, a missing or unreadable copy, and a copy in a
			 * format this version does not read. Turns the copy on.
			 */
			restoreBoardCopy: {
				params: { projectId: string };
				response:
					| { ok: true; restored: number; missing: number }
					| { ok: false; reason: "no-copy" | "invalid" | "unsupported-version" | "board-not-empty"; version?: string };
			};
			/** What a folder picked at the first start is; nothing is added or written. */
			inspectPickedFolder: {
				params: { path: string };
				response: PickedFolder;
			};
			/** Writes three sample files into a new folder in the home folder, or finds the one made before. */
			makeSampleFolder: {
				params: { name: string; texts: string[] };
				response: PickedFolder;
			};
			/** Adds the folder and gives the words to its coordinator. `work`: a ready example that names a job, so dev3 starts it itself. */
			startFirstJob: {
				params: { path: string; ask: string; coordinatorTitle: string; work: boolean };
				response: FirstJobStart;
			};
			/** Create (or re-open) the throwaway sandbox repo dev3 owns, under `~/.dev3.0/sandbox`. */
			createSandboxProject: {
				params: void;
				response: { ok: true; project: Project } | { ok: false; error: string };
			};
			/** Create a virtual "Operations" board (no git repo). Stored in virtual-projects.json. */
			addVirtualProject: {
				params: { name: string };
				response: { ok: true; project: Project } | { ok: false; error: string };
			};
			removeProject: {
				params: { projectId: string };
				response: void;
			};
			detectClonePaths: {
				params: { projectId: string };
				response: string[];
			};
			/** Resolve a task's effective project settings — the same worktree+main
			 *  `.dev3/` cascade a dev-server start or a setup run uses. */
			getResolvedProject: {
				params: { projectId: string; taskId: string };
				response: Project;
			};
			/** Load raw contents of .dev3/config.json and .dev3/config.local.json + app-level config. */
			getProjectConfigs: {
				params: { projectId: string; worktreePath?: string };
				response: { repo: Dev3RepoConfig; local: Dev3RepoConfig };
			};
			/** Check which .dev3/ config files exist in the project root. */
			getProjectConfigFiles: {
				params: { projectId: string };
				response: { hasRepoConfig: boolean; hasLocalConfig: boolean };
			};
			/**
			 * Resolve a "My template" folder (blank = the default one). With `seed`, a
			 * missing or empty folder is filled with a copy of the dev3 template; a
			 * folder that already holds files is never touched.
			 */
			prepareCustomArtifactTemplate: {
				params: { path?: string; seed?: boolean };
				response: { path: string; exists: boolean; seeded: boolean };
			};
			/** Update project settings in projects.json (scripts, clone paths, AI Review, etc.). */
			updateProjectSettings: {
				params: { projectId: string } & ProjectSettingsUpdate;
				response: Project;
			};
			/** Save to .dev3/config.json. When autoCommit is true, commits the change in the worktree. */
			saveRepoConfig: {
				params: { projectId: string; worktreePath?: string; autoCommit?: boolean } & Dev3RepoConfig;
				response: void;
			};
			/** Save to .dev3/config.local.json. */
			saveLocalConfig: {
				params: { projectId: string; worktreePath?: string } & Dev3RepoConfig;
				response: void;
			};
			/** Per-field source provenance (repo or local). */
			getRepoConfigSources: {
				params: { projectId: string; worktreePath?: string };
				response: ConfigSourceEntry[];
			};
			getGlobalSettings: {
				params: void;
				response: GlobalSettings;
			};
			getWindowsGit: {
				params: Record<string, never>;
				response: { source: "system" | "builtin" | null; path: string | null } | null;
			};
			getGitHubCliStatus: {
				params: void;
				response: GitHubCliStatus;
			};
			/** Which shells this machine has, and which one dev3 actually runs. */
			getShellAvailability: {
				params: void;
				response: ShellAvailability;
			};
			/** Render a zsh prompt style against a demo repo; also how custom code is validated. */
			previewShellPrompt: {
				params: { source: string; columns?: number };
				response: ShellPromptPreview;
			};
			saveGlobalSettings: {
				params: GlobalSettings;
				response: void;
			};
			/**
			 * On-disk bytes per day of the message and notification logs, all projects summed.
			 * With `retentionDays`, also what that retention would delete.
			 */
			getLogRetentionUsage: {
				params: { retentionDays?: number };
				response: LogRetentionUsage;
			};
			/**
			 * The one writer of `logRetentionDays`; a shorter value prunes every log at once.
			 * Rejects with LOG_RETENTION_CHANGED_MESSAGE when the stored value is not `expectedCurrent`.
			 */
			setLogRetention: {
				params: { value: number | "forever"; expectedCurrent: number | "forever" };
				response: GlobalSettings;
			};
			/** Toggle an (agentId, configId) pair in the global favorites list —
			 *  add it (with LFU-then-LRU eviction once MAX_FAVORITES is reached) or
			 *  remove it if already present. Returns the updated settings so the
			 *  renderer can sync its in-memory copy. */
			toggleFavoriteAgent: {
				params: { agentId: string; configId: string; harnessThinkingLevel?: HarnessThinkingLevel | null; account?: string | null };
				response: GlobalSettings;
			};
			/** Report live state of the local pxpipe token-saving proxy (npx
			 *  availability, port 47821 owner, whether our managed instance runs). */
			pxpipeProxyStatus: {
				params: void;
				response: PxpipeProxyStatus;
			};
			/** Spawn the local pxpipe proxy (`npx -y pxpipe-proxy`) if not already
			 *  running. Returns the fresh status. Throws on npx-missing / port
			 *  held by a foreign process. */
			pxpipeProxyStart: {
				params: void;
				response: PxpipeProxyStatus;
			};
			/** Stop our managed pxpipe proxy (kills the pid tree, frees the port). */
			pxpipeProxyStop: {
				params: void;
				response: PxpipeProxyStatus;
			};
			/** Whether a Claude Code mod (`CLAUDE_MODS`) is installed and enabled. */
			claudeModStatus: {
				params: { modId: string };
				response: ClaudeModStatus;
			};
			/** On installs the latest version (refreshing its marketplace first);
			 *  off uninstalls it. Throws with the `claude plugin` error on failure. */
			claudeModSetEnabled: {
				params: { modId: string; enabled: boolean };
				response: ClaudeModStatus;
			};
			/** The model catalog as the renderer may see it (no credential values). */
			modelCatalogGet: {
				params: void;
				response: ModelCatalogView;
			};
			/** Replace the catalog's providers and models. A key travels only in
			 *  `providerKeys` (provider id → new key; omitted = keep, empty = drop).
			 *  Restarts the sidecar, because its config is read once at startup. */
			modelCatalogSave: {
				params: { catalog: ModelCatalogView; providerKeys?: Record<string, string> };
				response: ModelCatalogView;
			};
			/** One provider's stored key in plain text, for the settings field's reveal
			 *  control. Asked for per provider and only on an explicit click: a
			 *  credential crosses to the renderer when the user looks at it, never
			 *  because a screen happened to load. */
			modelCatalogRevealKey: {
				params: { providerId: string };
				response: { key: string };
			};
			/** Live state of the model-catalog proxy sidecar. */
			modelSidecarStatus: {
				params: void;
				response: ModelSidecarStatus;
			};
			/** Start the sidecar on demand (no-op when it is already up). */
			modelSidecarStart: {
				params: void;
				response: ModelSidecarStatus;
			};
			/** Stop the sidecar; running agent sessions lose their route. */
			modelSidecarStop: {
				params: void;
				response: ModelSidecarStatus;
			};
			/** Model ids the sidecar can actually serve, for the model-id combobox.
			 *  Throws when the sidecar cannot be reached — an empty list must never
			 *  be mistaken for "this provider has no models". */
			modelCatalogListModels: {
				params: { providerKey?: string };
				response: { models: string[] };
			};
			/** Symlink the bundled dev3 CLI to ~/.dev3.0/bin/dev3 (for dev/debug), and
			 *  arm a sibling `dev3-self` aimed at THIS instance (`selfInstance` is the
			 *  baked-in `--instance` value). `bin/dev3` stays instance-neutral so agent
			 *  hooks keep resolving as they do today. */
			installDev3Cli: {
				params: void;
				response: { installedFrom: string; selfShimPath: string; selfInstance: string };
			};
			getAgents: {
				params: void;
				response: CodingAgent[];
			};
			/** The pending agents.json storage notice, for a renderer that mounted after it was pushed. */
			getAgentsStoreNotice: {
				params: void;
				response: AgentsStoreNotice | null;
			};
			saveAgents: {
				params: { agents: CodingAgent[] };
				response: void;
			};
			/** Offer an AWS profile found on this computer on a Bedrock agent; answers the entry's name. */
			addAgentAwsProfile: {
				params: { agentId: string; profile: import("./model-routing").BedrockProfile };
				response: { name: string };
			};
			/** Which of an agent's preset models the signed-in account cannot select,
			 *  by probing the CLI's model-list command (Codex/Cursor today). Best-effort:
			 *  returns `{ status: "unknown" }` when it cannot tell, so the picker never
			 *  hides a model on a failed probe. `accountId` selects the account to probe
			 *  (matching the launch's account resolution); omitted uses the active one.
			 *  Cached briefly; `refresh` re-probes. */
			getAgentAvailableModels: {
				params: { agentId: string; accountId?: string | null; refresh?: boolean };
				response: AgentModelAvailability;
			};
			/** Models the agent CLI reports for the selected account (omp today),
			 *  newest first — the providers that account signed in to, not every
			 *  provider with an API key in the environment. `unknown` when the CLI
			 *  cannot be asked; the picker then shows only its presets. Cached briefly. */
			getAgentLiveModels: {
				params: { agentId: string; accountId?: string | null; refresh?: boolean };
				response: AgentLiveModels;
			};
			getTasks: {
				/** Both transports of the UI ask for `card` unless a caller says otherwise; absent, as an extension asks, means `whole`. `taskIds` narrows the answer to those tasks. */
				params: { projectId: string; finishedTasks?: FinishedTaskDetail; taskIds?: string[] };
				response: Task[];
			};
			/** One whole task, or null once it is gone: what a `cardOnly` task lacks. */
			getTaskDetails: {
				params: { projectId: string; taskId: string };
				response: Task | null;
			};
			/** Description of every finished task by id, for a text search over a board of `cardOnly` tasks. */
			getFinishedTaskDescriptions: {
				params: { projectId: string };
				response: Record<string, string>;
			};
			getAllProjectTasks: {
				params: void;
				/** `tasks` is the ACTIVE set only. `todoCount` is the work sitting on
				 *  the board that this list therefore never shows, so a caller can say
				 *  what it is hiding instead of implying the project holds nothing else. */
				response: { projectId: string; tasks: Task[]; todoCount: number }[];
			};
			/** Every parent→child edge on every board, for the lineage markers and `children:`. */
			getTaskLineage: {
				params: void;
				response: TaskLineageIndex;
			};
			getProductivityStats: {
				params: void;
				response: ProductivityStats;
			};
			/** Every artifact and shown media record across all projects and task statuses (the Library screen). */
			getLibrary: {
				params: void;
				response: LibraryReport;
			};
			getAgentUsage: {
				/** `since` (ISO) skips transcripts last written before that local day. */
				params: { since?: string } | void;
				response: AgentUsageReport;
			};
			getAgentRateLimits: {
				params: void;
				response: AgentRateLimitsReport;
			};
			/**
			 * Latest system-memory snapshot, or null before the first poll completes.
			 * Used for the header widget's first render and by the launch-time banner;
			 * live updates arrive on the `systemMemoryUpdated` push.
			 */
			getSystemMemory: {
				params: void;
				response: SystemMemorySnapshot | null;
			};
			/**
			 * Leftover processes inside worktrees of tasks with no live session.
			 * On demand only (breakdown open / startup) — it costs an `lsof` over the
			 * whole process table, which is why it is not part of the memory poll.
			 */
			scanWorktreeOrphans: {
				params: void;
				response: WorktreeOrphanGroup[];
			};
			/** Latest CPU/disk snapshot, or null before the first poll; live updates ride `systemLoadUpdated`. */
			getSystemLoad: {
				params: void;
				response: SystemLoadSnapshot | null;
			};
			/** Per-task worktree sizes, largest first. On demand only — it walks every worktree. */
			scanWorktreeDiskUsage: {
				params: void;
				response: WorktreeDiskUsage[];
			};
			/** Kill exactly the PIDs the user confirmed. Returns how many actually died. */
			killWorktreeOrphans: {
				params: { pids: number[] };
				response: { killed: number; leftovers: number };
			};
			/** Agent account switcher (multi-account per agent CLI, hot-swap without re-login). */
			listAgentAccounts: {
				params: void;
				response: AgentAccountsState;
			};
			/** The Claude login a project pins via `CLAUDE_CONFIG_DIR` in its env. */
			getProjectClaudeLogin: {
				params: { projectId: string; purpose: "launch" | "usage" };
				response: ProjectClaudeLogin;
			};
			/** Where each launch-picker row (no pick, each account) runs a Claude session. */
			getClaudePickLaunches: {
				params: { projectId: string; taskId?: string; resume?: boolean };
				response: ClaudePickLaunches;
			};
			/** Every login some project pins via `CLAUDE_CONFIG_DIR`, one per directory. */
			listPinnedClaudeLogins: {
				params: void;
				response: PinnedClaudeLogin[];
			};
			/** Active tasks whose Claude folder the per-project folder switch, set to `enabled`, would change. */
			claudeFolderSwitchImpact: {
				params: { enabled: boolean };
				response: ClaudeFolderSwitchImpact;
			};
			importAgentAccount: {
				params: { kind: AgentAccountKind };
				response: AgentAccount;
			};
			addAgentApiProfile: {
				params: { kind: AgentAccountKind; label?: string; baseUrl?: string; apiKey?: string; model?: string; slotModels?: ClaudeSlotModels; envText?: string };
				response: AgentAccount;
			};
			/** Editable snapshot of an API profile, including the (user's own) API key value for the masked form field. */
			getAgentApiProfileDraft: {
				params: { kind: AgentAccountKind; accountId: string };
				response: { label: string; baseUrl: string; apiKey: string; model: string; slotModels: ClaudeSlotModels; envText: string; hasApiKey: boolean };
			};
			/** Extra env vars of an account as KEY=value lines. Values travel only here, on demand. */
			getAgentAccountEnv: {
				params: { kind: AgentAccountKind; accountId: string };
				response: { envText: string };
			};
			/** Replace the account's extra env vars; empty text clears them. Refused for a Claude API profile. */
			setAgentAccountEnv: {
				params: { kind: AgentAccountKind; accountId: string; envText: string };
				response: void;
			};
			updateAgentApiProfile: {
				params: { kind: AgentAccountKind; accountId: string; label?: string; baseUrl?: string; apiKey?: string; model?: string; slotModels?: ClaudeSlotModels; envText?: string };
				response: AgentAccount;
			};
			/** Start or join the in-app sign-in terminal for a managed account (one per CLI). `created`: this call made the record, it did not join one.
			 *  `accountId` (agy only): sign an existing account in again instead of staging a new one. */
			startAccountLogin: {
				params: { kind: AgentAccountKind; remoteViewer: boolean; accountId?: string };
				response: AccountLoginState & { created: boolean };
			};
			/** Run the login command of a sign-in that is still "ready"; nothing starts before this call. */
			beginAccountLogin: {
				params: { loginId: string };
				response: AccountLoginState;
			};
			getAccountLogin: {
				params: { kind: AgentAccountKind };
				response: AccountLoginState | null;
			};
			restartAccountLogin: {
				params: { loginId: string; remoteViewer: boolean };
				response: AccountLoginState;
			};
			getAccountLoginPtyUrl: {
				params: { sessionKey: string };
				response: string;
			};
			/** Cancel a sign-in in progress or dismiss a finished one; stops only its own process. */
			closeAccountLogin: {
				params: { loginId: string };
				response: void;
			};
			/** Keep a Claude sign-in's folder as an account without signing in; the state carries the new account and the manual login command. */
			addClaudeAccountWithoutLogin: {
				params: { loginId: string };
				response: AccountLoginState;
			};
			/** `accountId: "auto"` makes the usage-balanced router the default (claude/codex/agy). */
			setActiveAgentAccount: {
				params: { kind: AgentAccountKind; accountId: string | null };
				response: void;
			};
			/** Keep one login (`accountId: null` = the system login) out of Auto in every project. */
			setAutoAccountExcluded: {
				params: { kind: AgentAccountKind; accountId: string | null; excluded: boolean };
				response: void;
			};
			/** What Auto would pick for a launch right now; null for a harness Auto cannot route. */
			previewAutoAccount: {
				params: { kind: AgentAccountKind; projectId?: string | null; model?: string | null };
				response: AutoAccountPreview | null;
			};
			removeAgentAccount: {
				params: { kind: AgentAccountKind; accountId: string };
				response: void;
			};
			renameAgentAccount: {
				params: { kind: AgentAccountKind; accountId: string; label: string };
				response: void;
			};
			/**
			 * One task's own agent conversation, newest session first and one page of
			 * turns at a time. Reads the live transcript while the worktree exists and
			 * dev3's archived dump afterwards; an empty `sessions` list means nothing
			 * readable was found, never that the task was silent.
			 */
			readTaskConversation: {
				params: {
					projectId: string;
					taskId: string;
					sessionKey?: string | null;
					/** Page backwards: the turns immediately before this turn index. */
					before?: number | null;
					limit?: number;
				};
				response: TaskConversationView;
			};
			/**
			 * Claude Code and Codex conversations that ran in this project's directory
			 * and belong to no dev3 task. Read-only: nothing is created and a decline
			 * is not recorded, so the same list comes back next time.
			 */
			scanImportableConversations: {
				params: { projectId: string };
				response: { conversations: ImportableConversationView[] };
			};
			/** Turn the selected conversations into ordinary tasks. Idempotent per session id. */
			importConversations: {
				params: { projectId: string; sessionIds: string[] };
				response: ImportConversationsResult;
			};
			/**
			 * Records that dev3 has now asked this project's owner about importing,
			 * once. Spends the single unprompted offer — every later import is asked
			 * for from Project Settings, the Project menu or the palette.
			 */
			markConversationImportOffered: {
				params: { projectId: string };
				response: { project: Project };
			};
			createTask: {
				/**
				 * Optional board title. Set when the description leads with a built-in
				 * prompt preamble, so the card is named after the user's own text
				 * instead of the first 80 characters of the preamble. Distinct from
				 * `renameTask`'s customTitle: this does NOT mark the title user-edited,
				 * so an agent may still rename it.
				 */
				params: { projectId: string; intentId?: string; createAndRun?: boolean; description: string; title?: string; status?: TaskStatus; existingBranch?: string; scratch?: boolean; draft?: boolean; opsWorkDir?: string; opsWorktree?: boolean; priority?: TaskPriority; taskType?: TaskType; epicId?: string; ownWorktree?: boolean };
				response: Task;
			};
			/** Stored PR a review task reviews; looks it up once for tasks created before it was stored. */
			resolveReviewedPr: {
				params: { projectId: string; taskId: string };
				response: ReviewedPullRequest | null;
			};
			hibernateTask: {
				// GUI-only, one gesture, no confirmation: kills the agent, the tmux
				// session and the dev server, keeps the worktree. `freedRssBytes` is the
				// last resource-monitor reading before the kill (up to one poll old),
				// so the toast can quote roughly how much memory came back.
				params: { taskId: string; projectId: string };
				response: { task: Task; freedRssBytes: number | null };
			};
			/** Effective terminal backend for one task, plus the live-session gate. */
			getTaskTerminalBackend: {
				params: { taskId: string; projectId: string };
				response: TaskTerminalBackendInfo;
			};
			/**
			 * Per-task override for the NEXT launch. Refused (throws) while either
			 * backend still owns a live session — dev3 never migrates live terminal
			 * state, and a refusal writes nothing on either side.
			 */
			setTaskTerminalBackend: {
				params: { taskId: string; projectId: string; backend: TerminalBackendIdentity };
				response: Task;
			};
			/** Non-throwing probe of this build's native terminal host. */
			getNativeTerminalAvailability: {
				params: void;
				response: NativeTerminalAvailability;
			};
			/**
			 * Machine-local backend for NEW tasks, from its own versioned sidecar
			 * (never settings.json — an older side-by-side build would delete an
			 * unknown key there). Null means no preference ⇒ platform default.
			 */
			getNewTaskTerminalBackend: {
				params: void;
				response: { backend: TerminalBackendIdentity | null };
			};
			setNewTaskTerminalBackend: {
				params: { backend: TerminalBackendIdentity };
				response: { backend: TerminalBackendIdentity };
			};
			setTaskPriority: {
				// Writes the priority to this task only (never its variant siblings);
				// returns the task when it changed, so open surfaces re-render live.
				params: { taskId: string; projectId: string; priority: TaskPriority };
				response: Task[];
			};
			setTaskHidden: {
				params: { taskId: string; projectId: string; hidden: boolean };
				response: Task[];
			};
			/** The user's own subagents, for every project. */
			getHarnessSubagentKinds: { params: void; response: SubagentKindList };
			/** With `edit`, over the copy the user started from: a newer one is not overwritten. */
			saveHarnessSubagentKind: { params: { input: SubagentKindInput; edit?: { id: string; revision: number } }; response: KindSaved };
			removeHarnessSubagentKind: { params: { id: string }; response: { ok: true } | { ok: false; reason: "damaged" } };
			/** Subagents the agent of this chat wrote, waiting for the user. */
			getHarnessSubagentKindProposals: { params: { projectId: string; taskId: string }; response: SubagentKindProposal[] };
			/** The user's answer; `add` saves the stored card. Null: another window answered it. Never offered on the CLI socket. */
			answerHarnessSubagentKindProposal: {
				params: { projectId: string; taskId: string; proposalId: string; answer: { kind: "add" } | { kind: "edited"; input: SubagentKindInput } | { kind: "drop" } };
				response: KindSaved | { ok: true; kind: null } | null;
			};
			/** An inline task button as its card shows it; `taskId` names the conversation that made it. */
			getMessageOffer: {
				params: { taskId: string; projectId: string; offerId: string };
				response: MessageOfferView;
			};
			/** The user's click on it: sends the stored message once, as the user. Never offered on the CLI socket. */
			sendMessageOffer: {
				params: { taskId: string; projectId: string; offerId: string };
				response: MessageOfferView;
			};
			/** The user takes back a click that waits for a restart. Never offered on the CLI socket. */
			cancelMessageOffer: {
				params: { taskId: string; projectId: string; offerId: string };
				response: MessageOfferView;
			};
			/** The user put an unsent message out of the lists of what waits; its card still sends it. */
			putAwayMessageOffer: {
				params: { taskId: string; projectId: string; offerId: string };
				response: void;
			};
			/** The jobs the user gave this coordinator, oldest first; null: not a coordinator's chat. */
			getCoordinatorJobs: {
				params: { taskId: string; projectId: string };
				response: CoordinatorJob[] | null;
			};
			/** Its result is on the user's screen: it no longer calls them. */
			seeCoordinatorJob: {
				/** `unsent`: its chat holds words of theirs, so it stays open. */
				params: { taskId: string; projectId: string; unsent: boolean };
				response: void;
			};
			startCoordinatorJob: {
				params: { taskId: string; projectId: string };
				response: void;
			};
			/** Permission questions of the dev3 Agent tasks below this coordinator, oldest first; null: not a coordinator's chat. */
			getTaskApprovals: {
				params: { taskId: string; projectId: string };
				response: TaskApproval[] | null;
			};
			/** The cards of one kind in this chat that wait for the user's click, most urgent first. */
			getWaitingCards: {
				params: { taskId: string; projectId: string; kind: WaitingCardKind };
				response: WaitingCard[];
			};
			/** Other tasks' permission requests as a card shows them; `taskId` names the conversation that made the card. */
			getPermissionCard: {
				params: { taskId: string; projectId: string; cardId: string };
				response: PermissionCardView;
			};
			/** The user's click: answers the waiting hook of this request, or nothing. Never offered on the CLI socket. */
			answerPermission: {
				params: { taskId: string; projectId: string; cardId: string; itemId: string; decision: PermissionDecision };
				response: PermissionCardView;
			};
			/** The user opens the terminal instead: a menu hidden there meanwhile comes back. */
			releasePermission: {
				params: { taskId: string; projectId: string; cardId: string; itemId: string };
				response: PermissionCardView;
			};
			/** Shows the task's next request in the place of a settled one. */
			showNextPermission: {
				params: { taskId: string; projectId: string; cardId: string; itemId: string };
				response: PermissionCardView;
			};
			/** A harness task's text-only transcript, its running turn and the composer's account and model. */
			getHarnessConversation: {
				/** `limit`: at most that many of the newest messages, or from message `from` on when it is still near them. */
				params: { taskId: string; projectId: string; limit?: number; from?: string };
				response: HarnessConversation;
			};
			/** Stored messages next to one of them, older or newer, of the conversation `sessionId` names. */
			getHarnessHistoryPage: {
				params: { taskId: string; projectId: string; sessionId: string; anchor: HistoryAnchor; limit: number };
				response: HarnessHistoryPage;
			};
			/** The nearest message with the human's own words before or after a stored one, however far it is. */
			findHarnessUserMessage: {
				params: { taskId: string; projectId: string; sessionId: string; anchor: { before: string } | { after: string } };
				response: HarnessUserMessagePlace;
			};
			/** An ended turn's whole reply as Markdown, by its last message: the view may hold only its end. */
			getHarnessReplyMarkdown: {
				params: { taskId: string; projectId: string; sessionId: string; entryId: string };
				response: string | null;
			};
			/** What the conversation's newest turn put in the model's context (the Context tab); null before the first turn. */
			/** What the user changed in this chat's context, and what its newest message went out with. */
			getHarnessContextChoices: {
				params: { projectId: string; taskId: string };
				response: HarnessContextChoicesState;
			};
			changeHarnessContext: {
				params: { projectId: string; taskId: string; change: HarnessContextChange };
				response: HarnessContextChoicesState;
			};
			/** Dismiss on an extension's fault: the notice goes, a paused extension stays paused. */
			hideHarnessExtensionFault: {
				params: { projectId: string; taskId: string; extensionId: string };
				response: void;
			};
			/** Try again on an extension's fault: it starts clean in this chat, from the next message on. */
			clearHarnessExtensionFaults: {
				params: { projectId: string; taskId: string; extensionId: string };
				response: void;
			};
			/** The consent for one chat: the server loads there from its next message on. Desktop only. */
			loadHarnessMcpServer: {
				params: { projectId: string; taskId: string; server: HarnessMcpPick };
				response: { name: string };
			};
			getHarnessContext: {
				params: { taskId: string; projectId: string };
				response: HarnessContextManifest | null;
			};
			/** dev3 harness accounts (Settings → Accounts), apart from every terminal agent's. Refused while the own harness is off. */
			listHarnessAccounts: {
				params: Record<string, never>;
				response: HarnessAccountsState;
			};
			renameHarnessAccount: {
				params: { accountId: string; label: string };
				response: HarnessAccountsState;
			};
			setDefaultHarnessAccount: {
				params: { accountId: string };
				response: HarnessAccountsState;
			};
			/** One account's context limits (H10c) and the reserveTokens its own pi settings set, which win. */
			getHarnessContextLimits: {
				params: { accountId: string };
				response: HarnessContextLimitsState;
			};
			/** Stores the limits cleaned; tasks read them as their next turn starts. */
			setHarnessContextLimits: {
				params: { accountId: string; setting: HarnessContextLimitsSetting };
				response: HarnessContextLimitsState;
			};
			/** Starts using the ChatGPT sign-in Codex has on this computer. False: it can no longer be offered. */
			borrowCodexSignIn: {
				params: void;
				response: { borrowed: boolean };
			};
			removeHarnessAccount: {
				params: { accountId: string };
				response: HarnessAccountsState;
			};
			signOutHarnessProvider: {
				params: { accountId: string; providerId: string };
				response: HarnessAccountsState;
			};
			/** Opens a sign-in session on an account, or on a new one (`null`) registered only once a sign-in succeeds. */
			openHarnessSignIn: {
				params: { accountId: string | null };
				response: HarnessSignInState;
			};
			getHarnessSignIn: {
				params: { sessionId: string };
				response: HarnessSignInState | null;
			};
			startHarnessSignIn: {
				params: { sessionId: string; providerId: string; method: HarnessSignInMethod };
				response: HarnessSignInState;
			};
			/** The answer goes to the sign-in as is and is never stored; `null` declines the prompt. `env`: an AWS profile prompt's region and file. */
			answerHarnessSignIn: {
				params: { sessionId: string; promptId: string; value: string | null; env?: Record<string, string> };
				response: void;
			};
			/** Profile names and regions for a Bedrock sign-in or launch: the default `~/.aws` files, or `configFile` alone. Never a key. */
			listAwsProfiles: {
				params: { configFile?: string | null };
				response: AwsProfileList;
			};
			/** The accounts that name an AWS profile, for terminal agents too: answered with dev3 Agent off. */
			listBedrockAccounts: {
				params: {};
				response: BedrockAccount[];
			};
			addBedrockAccount: {
				params: { awsProfile: string; env?: Record<string, string>; name?: string };
				response: BedrockAccount;
			};
			removeBedrockAccount: {
				params: { accountId: string };
				response: void;
			};
			cancelHarnessSignIn: {
				params: { sessionId: string };
				response: void;
			};
			resetHarnessSignIn: {
				params: { sessionId: string };
				response: HarnessSignInState;
			};
			closeHarnessSignIn: {
				params: { sessionId: string };
				response: void;
			};
			/** The models a dev3 harness account can run, listed by its own harness worker. */
			listHarnessModels: {
				params: { accountId: string };
				response: HarnessModelOption[];
			};
			/** Why a coordinator could not start on dev3 Agent with this mode and model now; null when it can, or while that is not known. */
			getCoordinatorDev3Block: {
				params: { configId: string; accountId?: string };
				response: import("../coordinator-launch").CoordinatorDev3Block | null;
			};
			/** What Auto would choose for a dev3 model right now, and what each subscription's own replies said of its limits. */
			previewHarnessAutoAccount: {
				params: import("../harness-usage").HarnessAutoRequest;
				response: import("../harness-usage").HarnessAutoPreview;
			};
			/** The model for the variant's next turns (null: the account's default); stored in `Task.configId`. */
			setHarnessModel: {
				params: { taskId: string; projectId: string; model: HarnessModelRef | null };
				response: HarnessComposerState;
			};
			setHarnessMode: {
				params: { taskId: string; projectId: string; mode: import("../dev3-agent").Dev3Mode };
				response: HarnessComposerState;
			};
			/** The effort for the variant's next turns (null: the account's default); stored in `Task.harnessThinkingLevel`. */
			setHarnessThinkingLevel: {
				params: { taskId: string; projectId: string; level: HarnessThinkingLevel | null };
				response: HarnessComposerState;
			};
			/**
			 * Saves the user's own token limits, for every dev3 chat and for this one, over the ones the window showed
			 * (`expected`). The next turn runs on them.
			 */
			setHarnessContextBudget: {
				params: { taskId: string; projectId: string; expected: HarnessContextBudgets; next: HarnessContextBudgets };
				response: HarnessContextBudgetSaved;
			};
			/** The user's answer to `HarnessComposerState.payment`: yes stores that a key may pay for this chat and sends what waits. */
			answerHarnessPayment: {
				params: { projectId: string; taskId: string; accountId: string; provider: string | null; useKey: boolean };
				response: HarnessComposerState;
			};
			/** What the user lets a coordinator settle itself, for all boards and the boards with their own. */
			getCoordinatorAutonomy: { params: void; response: CoordinatorAutonomyView };
			/** Only the interface calls it. `projectId` null: all boards; `kinds` null: that board follows all boards again. */
			setCoordinatorAutonomy: {
				params: { projectId: string | null; kinds: DecisionKind[] | null };
				response: CoordinatorAutonomyView;
			};
			/** Who does each subagent role: for every chat, and with a chat named, that chat's own choices too. */
			getHarnessSubagentRoles: {
				params: { projectId?: string; taskId?: string };
				response: SubagentRoleView;
			};
			setHarnessSubagentInstructions: {
				params: { role: HarnessSubagentRole; text: string };
				response: void;
			};
			/** One role's choice for every chat or one chat; `pick: null` clears it. Subagents already started keep theirs. */
			setHarnessSubagentRole: {
				params: { projectId?: string; taskId?: string; scope: SubagentRoleScope; role: HarnessSubagentRole; pick: SubagentRoleSelection | null };
				response: { settings: SubagentRoleView } | { problem: RouteProblem };
			};
			/** The one account every subagent on one provider's models keeps to (`providerFamily`), in every chat; "auto" for the roomiest subscription. */
			setHarnessSubagentAccount: {
				params: { projectId?: string; taskId?: string; provider: string; accountId: string };
				response: { settings: SubagentRoleView } | { problem: RouteProblem };
			};
			/** Subagents that follow a chat on this key ask again before it pays for them. */
			forgetHarnessChatKey: {
				params: { provider: string; accountId: string };
				response: { settings: SubagentRoleView };
			};
			/** The choices the chat's subagents wait for. */
			getHarnessSubagentSetup: {
				params: { projectId: string; taskId: string };
				response: SubagentSetupItem[];
			};
			/** Answers them; with a problem in one, nothing is saved. */
			answerHarnessSubagentSetup: {
				params: { projectId: string; taskId: string; answers: SubagentSetupAnswer[]; scope: SubagentRoleScope };
				response: { problems: Record<string, SubagentSetupProblem> };
			};
			/**
			 * The account, model and effort for the conversation's next turns, stored together: a running turn and its retries
			 * keep the route they started on. `model` must be one the account lists; null runs its default.
			 */
			setHarnessAccount: {
				params: { taskId: string; projectId: string; accountId: string; model: HarnessModelRef | null; level: HarnessThinkingLevel | null };
				response: HarnessComposerState;
			};
			/** Wakes a hibernated task whose main agent is dev3; what waited in its inbox is sent to its agent. */
			wakeDev3Task: {
				params: { taskId: string; projectId: string };
				response: Task;
			};
			restartDev3Task: {
				params: { taskId: string; projectId: string };
				response: Task;
			};
			/** Resolves once the turn holds the task's lock; its progress arrives as `harnessConversationEvent`. */
			sendHarnessMessage: {
				/**
				 * `wake`: the user's own Send in a sleeping chat wakes the task first; without it a hibernated task refuses.
				 * `later`: sent with Tab, so it waits for the end of a turn the view did not know of; Enter steers that turn.
				 * `composed`: dev3 wrote the text and the user only sent it.
				 */
				params: { taskId: string; projectId: string; text: string; images?: HarnessPromptImage[]; pastes?: string[]; wake?: true; later?: true; composed?: true; sendId?: string; draft?: UnsentSend };
				/** `queued`: a turn already runs, or a restart is under way: the message steers that turn or waits in the queue. */
				response: { runId: string } | { queued: string };
			};
			/**
			 * The composer's Enter while a turn may run: steered into the running turn at its next step, sent when none
			 * runs, queued when the turn cannot take it now. Progress arrives as `harnessConversationEvent`.
			 */
			steerHarnessMessage: {
				params: { taskId: string; projectId: string; text: string; images?: HarnessPromptImage[]; pastes?: string[]; sendId?: string; draft?: UnsentSend };
				response: HarnessSteerResult;
			};
			/** The composer's Tab while a turn runs: the message waits in the queue and goes after the run; idle, it goes now. */
			queueHarnessMessage: {
				params: { taskId: string; projectId: string; text: string; images?: HarnessPromptImage[]; pastes?: string[]; sendId?: string; draft?: UnsentSend };
				response: { id: string };
			};
			/**
			 * The user pressed a button that the extension of conversation item `itemId` drew in this chat: its `text` goes to
			 * the agent as an extension's words, never as the user's. The host checks the extension, the chat and the limits.
			 */
			sendHarnessButtonReply: {
				params: { taskId: string; projectId: string; itemId: string; text: string; sendId?: string };
				response: ButtonReplyResult;
			};
			/** Every message box with unsent text on disk; attachments are named, not included. */
			listUnsentText: {
				params: Record<string, never>;
				response: { entries: UnsentEntry[] };
			};
			/** Saves one box's text, or clears it (`value: null`). A value another page changed meanwhile is never overwritten. */
			saveUnsentText: {
				params: UnsentSave;
				response: UnsentSaved;
			};
			/** Keeps a picture or a long paste for the box `key` names; the box's value refers to it by the id. */
			putUnsentAttachment: {
				params: { key: string; data: string };
				response: { id: string };
			};
			readUnsentAttachment: {
				params: { key: string; id: string };
				response: { data: string | null };
			};
			/** What became of the send, steer, queue, edit, compact, answer or topic reply the view named `sendId`, once its own answer was lost. */
			getHarnessDelivery: {
				params: { taskId: string; projectId: string; sendId: string };
				response: HarnessDelivery;
			};
			/** The user's own queued message, whole, to edit in place; null once it went or for another agent's message. */
			getQueuedHarnessMessage: {
				params: { taskId: string; projectId: string; id: string };
				response: HarnessQueuedMessage | null;
			};
			/** Takes the user's own queued message out and returns it; throws once it went. `keep`: back into the composer, so the host hands it back until it is released, like a recalled steer. */
			takeQueuedHarnessMessage: {
				params: { taskId: string; projectId: string; id: string; keep?: true };
				response: HarnessQueuedMessage;
			};
			/** Takes the user's pending steer back for editing, only while the agent can never see it; idempotent per steer. */
			recallHarnessSteer: {
				params: { taskId: string; projectId: string; id: string };
				response: HarnessSteerRecall;
			};
			/** Messages taken back that no view has released yet: a view that lost the answer, or a restarted dev3's, takes them from here. */
			listRecalledHarnessSteers: {
				params: { taskId: string; projectId: string };
				response: { id: string; message: HarnessQueuedMessage }[];
			};
			/** The box that holds that message is on disk now: the host stops handing it back. */
			releaseRecalledHarnessSteer: {
				params: { taskId: string; projectId: string; id: string };
				response: { released: true };
			};
			/** Rewrites the typed text of the user's own queued message; its pastes and images stay. */
			updateQueuedHarnessMessage: {
				params: { taskId: string; projectId: string; id: string; text: string };
				response: { updated: true };
			};
			/** The queue's order: the ids named go first, in that order. */
			reorderHarnessQueue: {
				params: { taskId: string; projectId: string; ids: string[] };
				response: { ok: true };
			};
			/** Whether the queue goes as one turn (default) or one turn per message. */
			setHarnessQueueTogether: {
				params: { taskId: string; projectId: string; together: boolean };
				response: { ok: true };
			};
			/** Send now: steers the user's queued messages (or just `id`) into the running turn; idle, sends the queue, a held one included. `steered`: the ids the running turn took. */
			flushHarnessQueue: {
				params: { taskId: string; projectId: string; id?: string };
				response: { steered: string[] };
			};
			/**
			 * Answers the open `ask_user` question `questionId`: its option `option`, taken from the host's record, or the
			 * user's own `text` (both for a picture and a remark on it), or `picks`, one per item of a decision sheet, or `earlier`: the one its coordinator never handed over, with `text` beside it. The agent reads it at once, at its next step, or in a turn it starts. False when that
			 * question no longer waits: never a second answer.
			 */
			answerHarnessQuestion: {
				params: { taskId: string; projectId: string; questionId: string; option?: number; text?: string; earlier?: true; picks?: HarnessQuestionPick[]; sendId?: string; draft?: UnsentSend };
				response: { answered: boolean };
			};
			/** Closes the open `ask_user` question `questionId` without answering it. False when it no longer waits. */
			dismissHarnessQuestion: {
				params: { taskId: string; projectId: string; questionId: string };
				response: { dismissed: boolean };
			};
			/** All of "While you were away", newest first, and what dev3 counted; `facts` is absent when there is nothing to count. */
			getHarnessAway: {
				params: { taskId: string; projectId: string };
				response: { entries: HarnessAwayEntry[]; facts?: HarnessAwayFacts };
			};
			/** The user saw these entries, on any device. An id dev3 does not know is skipped. */
			seeHarnessAway: {
				params: { taskId: string; projectId: string; ids: string[] };
				response: { ok: true };
			};
			/** The stored message an entry came from, for the chat to scroll to; null when it left the conversation. */
			locateHarnessAway: {
				params: { taskId: string; projectId: string; id: string };
				response: { entryId: string | null };
			};
			/** Sends `text` as the user's message, asking the agent to undo its decision. False when that was asked before. */
			undoHarnessDecision: {
				params: { taskId: string; projectId: string; decisionId: string; text: string };
				response: { asked: boolean };
			};
			/**
			 * Opens a discussion on text the user selected in a stored reply. `messageId` is the view's id for the message:
			 * the same one twice opens it once. The agent answers in the thread, never in the main conversation.
			 */
			discussHarnessReply: {
				params: { taskId: string; projectId: string; anchor: HarnessDiscussionAnchor; text: string; messageId: string; draft?: UnsentSend };
				response: { discussionId: string };
			};
			/** The user's follow-up in a discussion; it opens a resolved one again. */
			replyHarnessDiscussion: {
				params: { taskId: string; projectId: string; discussionId: string; text: string; messageId: string; sendId?: string; draft?: UnsentSend };
				response: { ok: true };
			};
			/** Resolves a discussion, or opens it again. It stops no turn: a late answer still arrives in it. */
			resolveHarnessDiscussion: {
				params: { taskId: string; projectId: string; discussionId: string; resolved: boolean };
				response: { ok: true };
			};
			/** The user has seen the thread up to the message sent at `to`; `merges`: how many topics it had absorbed then. */
			readHarnessDiscussion: {
				params: { taskId: string; projectId: string; discussionId: string; to: string; merges: number };
				response: { ok: true };
			};
			/** Resolves a discussion and removes it for good: it leaves every view now, and the agent's context at the next compaction. */
			removeHarnessDiscussion: {
				params: { taskId: string; projectId: string; discussionId: string };
				response: { ok: true };
			};
			/** One page of a coordinator's finished topics, newest first, each with its settled questions; `next` is null on the last. */
			readFinishedHarnessTopics: {
				params: { taskId: string; projectId: string; after?: FinishedTopicsCursor };
				response: { topics: HarnessDiscussion[]; settled: HarnessSettledQuestion[]; next: FinishedTopicsCursor | null };
			};
			/** The stored message a discussion began at, for the chat to scroll to; null when it left the conversation. */
			locateHarnessDiscussion: {
				params: { taskId: string; projectId: string; discussionId: string };
				response: { entryId: string | null };
			};
			/** Asks again with the discussion message `messageId`, whose turn ended without an answer. */
			retryHarnessDiscussion: {
				params: { taskId: string; projectId: string; discussionId: string; messageId: string };
				response: { ok: true };
			};
			/** Runs or declines the batch the agent parked (H4b-2a), named by when it parked and its hashes; false when it no longer waits. */
			decideHarnessApproval: {
				params: { taskId: string; projectId: string; parkedAt: string; argsHashes: string[]; run: boolean };
				response: { decided: boolean };
			};
			/** Picture `index` of question `questionId`, as the user was shown it: dev3 keeps its own copy. Null when gone. */
			readHarnessQuestionPicture: {
				params: { taskId: string; projectId: string; questionId: string; index: number };
				response: { dataUrl: string | null; /** dev3 took its file to free disk space, after the task closed. */ removed?: true };
			};
			/** An image a harness reply names, read from the task's worktree only (symlinks resolved); null otherwise. */
			readHarnessImage: {
				params: { taskId: string; projectId: string; src: string };
				/** `version` names these bytes, for `keepHarnessMedia`. */
				response: { dataUrl: string | null; version?: string };
			};
			/**
			 * What a chat shows, put in the task's Media as the user sees it: its own pictures, worktree files, and a web file the user
			 * loaded and then expanded, which dev3 downloads now. A null id: gone, changed since, or not downloadable.
			 */
			keepHarnessMedia: {
				params: { taskId: string; projectId: string; items: ChatMediaRequest[] };
				response: { task: Task; ids: (string | null)[] };
			};
			/** Image generation as Settings shows it; null while dev3 Agent is off. */
			getHarnessImageGen: { params: Record<string, never>; response: HarnessImageGenView | null };
			/** The user's own change; the host refuses an account that cannot generate. */
			setHarnessImageGen: { params: { enabled: boolean; accountId: string | null }; response: HarnessImageGenView };
			/** A generated original from dev3's media library, by id; null when gone. */
			readHarnessGeneratedImage: { params: { imageId: string }; response: { dataUrl: string | null } };
			/** A Range-capable stream of a video or audio file a harness reply names, from the task's worktree only (symlinks resolved); null otherwise. */
			getHarnessMediaUrl: {
				params: { taskId: string; projectId: string; src: string };
				response: { url: string; path: string; version?: string } | null;
			};
			/** A 3D model a reply names in the task's worktree; null for anything else. Its bytes are read only from the stored copy. */
			findHarnessModel: {
				params: { taskId: string; projectId: string; src: string };
				response: { version: string } | null;
			};
			/** What a reply's `<extension path>` names, for its install card. Reads only; a remote session gets null. */
			checkHarnessExtension: {
				params: { taskId: string; projectId: string; path: string };
				response: ChatExtension | null;
			};
			/** One image the user attached to message `entryId`, by its place among that message's images; null when gone. */
			readHarnessMessageImage: {
				params: { taskId: string; projectId: string; entryId: string; index: number };
				response: { dataUrl: string | null; /** dev3 took its file to free disk space, after the task closed. */ removed?: true };
			};
			/** The text the user pasted as chip `index` on message `entryId` (A2); null when gone. */
			readHarnessPastedText: {
				params: { taskId: string; projectId: string; entryId: string; index: number };
				response: { text: string | null };
			};
			/** An image (data URL) or pasted text on a message the session has not stored yet; null when gone. */
			readHarnessPendingAttachment: {
				params: { taskId: string; projectId: string; source: HarnessPendingSource; kind: "image" | "pasted"; index: number };
				response: { value: string | null };
			};
			/** Replaces the newest user message `entryId` with `text` (H8 item 8): the session branches, files stay as they are. */
			editHarnessMessage: {
				params: { taskId: string; projectId: string; entryId: string; text: string; images?: HarnessPromptImage[]; pastes?: string[]; sendId?: string; draft?: UnsentSend };
				response: { runId: string };
			};
			/** The composer's `/compact [instructions]`: a turn that summarizes the conversation for the model; refused while a question or approval waits. */
			compactHarnessConversation: {
				params: { taskId: string; projectId: string; instructions: string; sendId?: string; draft?: UnsentSend };
				response: { runId: string };
			};
			/** Text search over the chat's whole saved history (its current session, active branch), a page of hits at a time. */
			searchHarnessHistory: {
				params: HarnessHistorySearchParams;
				response: HarnessHistorySearchResult;
			};
			/** The view closed its search: whatever it still looks for is dropped. */
			cancelHarnessHistorySearch: {
				params: { taskId: string; projectId: string; view: string };
				response: void;
			};
			/** The composer's `/usage`: token and cost totals from the task's session file. */
			getHarnessUsage: {
				params: { taskId: string; projectId: string };
				response: HarnessUsage;
			};
			/** One subagent's own transcript (H9), by the `subagentId` its events carry; null when the conversation has none such. */
			getHarnessSubagentTranscript: {
				/** `entryId`: the stored result's own entry, which a stored card passes so an old repeated id reads its own child. */
				params: { taskId: string; projectId: string; subagentId: string; entryId?: string };
				response: HarnessSubagentTranscript | null;
			};
			/** The skills this task's next turn loads, offered after `/skill:` in the composer. */
			listHarnessSkills: {
				params: { taskId: string; projectId: string };
				response: HarnessSkillList;
			};
			/** `model`: the same Bedrock model in another region, after AWS refused the one it ran in. */
			retryHarnessTurn: {
				params: { taskId: string; projectId: string; runId: string; model?: HarnessModelRef };
				response: { retried: boolean };
			};
			/** The AWS sign-in for the specified failed reply or subagent; null when none runs. */
			getAwsSignIn: {
				params: AwsSignInTarget;
				response: AwsSignInState | null;
			};
			/** `onHost`: the page opens on the computer dev3 runs on; otherwise a link and a code for any device. */
			startAwsSignIn: {
				params: AwsSignInTarget & { onHost: boolean };
				response: AwsSignInState | null;
			};
			cancelAwsSignIn: {
				params: AwsSignInTarget;
				response: null;
			};
			/** The user's Stop trying on a reply dev3 would retry later. False once a try began. */
			stopHarnessRetry: {
				params: { taskId: string; projectId: string; runId: string };
				response: { stopped: boolean };
			};
			/** False when no matching turn of this task runs in this dev3. */
			abortHarnessTurn: {
				params: { taskId: string; projectId: string; runId?: string };
				response: { aborted: boolean };
			};
			/** The composer's Escape with a steer pending: stops the run's current step so the same run takes the steers now. */
			interruptHarnessForSteer: {
				params: { taskId: string; projectId: string; runId: string; steerIds: string[] };
				response: { outcome: HarnessSteerInterruptOutcome };
			};
			/** Aborts one running call of that turn, or of its subagent `subagentId`; the rest goes on. */
			abortHarnessToolCall: {
				params: { taskId: string; projectId: string; runId: string; toolCallId: string; subagentId?: string };
				response: { outcome: HarnessToolAbortOutcome };
			};
			/** Stops one subagent of this chat, or every one; how many it reached (0 when they had ended). */
			stopHarnessSubagent: {
				params: { taskId: string; projectId: string; subagentId?: string };
				response: { stopped: number };
			};
			/** Stops one background command of this chat, or every one; how many it reached (0 when they had ended). */
			stopHarnessCommand: {
				params: { taskId: string; projectId: string; commandId?: string };
				response: { stopped: number };
			};
			/** By conversation key: what each chat waits for with no turn running; then `harnessBackgroundWork` pushes keep it current. */
			getHarnessBackgroundWork: {
				params: Record<string, never>;
				response: Record<string, HarnessBackgroundWork>;
			};
			/** The end of a running background command's output so far, and how long it has been silent. */
			getHarnessCommandOutput: {
				params: { taskId: string; projectId: string; commandId: string };
				response: HarnessCommandOutput;
			};
			/** Asks the chat's agent to finish what a failed subagent left; false when it was asked already. */
			restartHarnessSubagent: {
				params: { taskId: string; projectId: string; subagentId: string };
				response: { restarted: boolean };
			};
			moveTask: {
				// `clientPlayedSound`: the initiating renderer owns this move's sound — it
				// played the completion/cancel chime optimistically, or the user moved
				// the card into Your Review / Has Questions themselves, which has
				// nothing to announce. The backend must NOT
				// also push `taskSound` (that push still reaches a window and every
				// attached remote browser, so the chime would play a second time on
				// the same machine). Unset for CLI / branch-merge / agent
				// approval, where no renderer played locally and the push is the sound.
				// `approvedAttachedRepo`: the attached repo the user's unsaved-work dialog checked; a close removes
				// a git worktree in the task's own folder only when it is still this one.
				// `soundBatchId`: moves the user made with one click (the merged-branch list) share one chime.
				params: { taskId: string; projectId: string; newStatus: TaskStatus; force?: boolean; clientPlayedSound?: boolean; soundBatchId?: string; approvedAttachedRepo?: string | null };
				response: Task;
			};
			// View → Debug probe: fires the same `taskSound` push a real CLI /
			// merge-driven completion fires, with no task involved. `pushed` is false
			// when the completion-sound setting is off (the real push is gated too).
			debugEmitTaskSound: {
				params: { status: "completed" | "cancelled" };
				response: { pushed: boolean };
			};
			/**
			 * The one door to a destructive To Do reset from the UI, called only after
			 * the user confirmed it. `consent` is what the dialog showed; a task that
			 * moved on to another run since is refused with nothing deleted.
			 */
			resetTaskToTodo: {
				params: { taskId: string; projectId: string; consent: TaskResetConsent };
				response: TaskResetResult;
			};
			cancelTaskPreparation: {
				params: { taskId: string; projectId: string };
				response: Task;
			};
			/** A dev3 task's headless setup script output, redacted: its last lines, while preparation shows it running. */
			getSetupScriptOutput: {
				params: { taskId: string; projectId: string };
				response: { tail: string };
			};
			deleteTask: {
				params: { taskId: string; projectId: string };
				response: void;
			};
			moveTaskToProject: {
				// Relocate a To Do task to another project (true move, same id). The
				// backend re-derives project-scoped fields; the response is the moved
				// task as it now lives in the target project.
				params: { taskId: string; fromProjectId: string; toProjectId: string };
				response: Task;
			};
			editTask: {
				// One optional-field update for a To Do task: whatever is present is
				// written, everything else is left alone. Saving a draft is a single
				// call (and therefore a single persisted write) rather than a create
				// followed by best-effort title/label follow-ups.
				// `draft: false` promotes a draft into an ordinary task and requires a
				// non-empty description; there is no way back to `draft: true`.
				params: {
					taskId: string;
					projectId: string;
					description?: string;
					title?: string;
					customTitle?: string | null;
					priority?: TaskPriority;
					labelIds?: string[];
					existingBranch?: string | null;
					draft?: boolean;
					taskType?: TaskType | null;
					ownWorktree?: boolean;
					/** Operations only: the folder choice, resolved like createTask; null clears it. */
					opsWorkDir?: string | null;
					opsWorktree?: boolean;
				};
				response: Task;
			};
			renameTask: {
				params: { taskId: string; projectId: string; customTitle: string | null };
				response: Task;
			};
			setUserOverview: {
				params: { taskId: string; projectId: string; userOverview: string };
				response: Task;
			};
			clearUserOverview: {
				params: { taskId: string; projectId: string };
				response: Task;
			};
			spawnVariants: {
				params: {
					taskId: string;
					projectId: string;
					targetStatus: TaskStatus;
					variants: LaunchVariant[];
				};
				response: Task[];
			};
			addAttempts: {
				params: {
					taskId: string;
					projectId: string;
					variants: LaunchVariant[];
				};
				response: Task[];
			};
			prepareMergeCompletionPrompt: {
				params: { taskId: string; projectId: string; fingerprint?: string | null; force?: boolean };
				response: { shouldPrompt: boolean; fingerprint: string | null; shouldNotify?: boolean };
			};
			dismissMergeCompletionPrompt: {
				params: { taskId: string; projectId: string; fingerprint: string | null };
				response: Task;
			};
			/** Unanswered merge offers, replayed on connect like `listPendingCompletionRequests`. */
			listPendingMergeOffers: {
				params: Record<string, never>;
				response: PendingMergeOffer[];
			};
			getPtyUrl: {
				params: { taskId: string; resume?: boolean };
				// `hibernated` marks a recovery offer the user must accept explicitly:
				// a hibernated task is never auto-restored just by opening it.
				response:
					| { url: string }
					| { recoverable: true; sessionState: TaskSessionState; hibernated?: true }
					// A chat is primary and the terminal session is gone: nothing was restored or launched.
					| { ended: true };
			};
			getPanePtyUrl: {
				params: { taskId: string; paneId: string };
				/** `gone` when the pane's host is no longer attachable, so every viewer
				 *  converges on the exited state instead of a dead socket. */
				response: { url: string } | { gone: true };
			};
			resumeTask: {
				/** `accountId` resumes every Claude pane on that account (null: system login); ignored with `restart`. */
				params: { taskId: string; restart?: boolean; accountId?: string | null };
				response: string;
			};
			restartTask: {
				params: { taskId: string };
				response: string;
			};
			/** Wake a hibernated task into a plain shell: no agent starts, and its saved panes stay for a later resume. */
			wakeTaskShell: {
				params: { taskId: string };
				response: string;
			};
			/**
			 * Re-run the project's `setupScript` in its own auxiliary pane, leaving the
			 * agent and every other pane untouched. Clears the previous setup verdict and
			 * arms a fresh watch, so a second failure raises the notice again.
			 */
			rerunSetupScript: {
				params: { taskId: string };
				response: void;
			};
			/** Drop a setup-failure verdict the user has acknowledged. */
			dismissSetupFailure: {
				params: { taskId: string };
				response: void;
			};
			/** Drop the clone-path failure list the user has acknowledged. */
			dismissCloneFailures: {
				params: { taskId: string };
				response: void;
			};
			/** The user's own shell beside dev3 Agent: opens the task's terminal, or one more window of it (tmux only). */
			openUserTerminal: {
				params: { projectId: string; taskId: string };
				response: Task;
			};
			getProjectPtyUrl: {
				params: { projectId: string };
				response: ProjectPtyAttach;
			};
			/** Ends the Repo terminal's tmux session and resolves once tmux no longer lists it. */
			destroyProjectTerminal: {
				params: { projectId: string };
				response: void;
			};
			/** Whether the Repo terminal still runs, and which panes run something other than a shell. */
			getProjectTerminalState: {
				params: { projectId: string };
				response: ProjectTerminalState;
			};
			/** Whether the Repo terminal's tmux session exists; the header dot's cheap read. */
			isProjectTerminalRunning: {
				params: { projectId: string };
				response: boolean;
			};
			/** Spawn a fresh scratch op in the built-in Operations board, launched with the default agent. */
			openQuickShell: {
				params: {};
				response: Task;
			};
			// `opId` is a renderer-minted correlation id, additive and optional. It is
			// what makes "the handler was never entered" provable: the renderer traces
			// the id when it sends, the handler traces it when it runs, so a request
			// that died in the bridge shows up as an id with only one side (seq 1407).
			// `env` is caller-supplied extra environment for the devScript. It loses
			// to the lifecycle DEV3_* vars and the assigned ports, and dev3-owned
			// names are dropped outright (see `sanitizeDevServerEnv`). Omitting it on
			// a start clears whatever the previous run was given.
			// `args` are appended to the script, each shell-quoted; omitting them on a
			// start clears the previous run's. Not allowed together with `all`.
			// `server` names ONE declared dev server; absent means the default
			// (`devScript`), or the only declared server when there is no default.
			// `all` fans the action out over every declared server instead.
			// `focus`: the user asked for the pane from the UI, so focus moves to it.
			runDevServer: {
				params: { taskId: string; projectId: string; opId?: string; env?: Record<string, string>; args?: string[]; server?: string; all?: boolean; focus?: boolean };
				response: DevServerStatus;
			};
			checkDevServer: {
				params: { taskId: string; projectId: string; opId?: string; server?: string };
				response: { running: boolean };
			};
			stopDevServer: {
				params: { taskId: string; projectId: string; opId?: string; server?: string; all?: boolean };
				response: DevServerStatus;
			};
			// Omitting `env` REUSES the extra env of the run being restarted, which is
			// what keeps the UI's Restart button on the same configuration. `args`
			// behaves the same way: omitted reuses, `[]` clears.
			restartDevServer: {
				params: { taskId: string; projectId: string; env?: Record<string, string>; args?: string[]; server?: string; all?: boolean; focus?: boolean };
				response: DevServerStatus;
			};
			getDevServerStatus: {
				params: { taskId: string; projectId: string };
				response: DevServerStatus;
			};
			parseRunnableScripts: {
				params: { taskId: string; projectId: string };
				response: WorktreeScripts;
			};
			runScript: {
				params: {
					taskId: string;
					projectId: string;
					scriptName: string;
					placement: ScriptPlacement;
					source: ScriptSource;
					runner?: ScriptRunner;
				};
				response: { ok: true };
			};
			listDev3Runs: {
				params: { taskId: string; projectId: string };
				response: Dev3RunView[];
			};
			readDev3RunLog: {
				params: { taskId: string; projectId: string; kind: Dev3RunKind; name: string; after: Dev3RunLogCursor | null; flood?: boolean };
				response: Dev3RunLog;
			};
			stopDev3Script: {
				params: { taskId: string; projectId: string; name: string };
				response: { stopped: boolean };
			};
			openFileBrowser: {
				params: { taskId: string; projectId: string };
				response: { notInstalled: true; installCommand: string; linuxHint?: boolean } | void;
			};
			getBranchStatus: {
				params: { taskId: string; projectId: string; compareRef?: string; refresh?: boolean };
				response: BranchStatus;
			};
			getUnsavedWork: {
				// `expectedAttachedRepo`: the attached repo the caller is about to approve for removal; a task
				// attached to anything else is an error, so the check and the approval name the same repo.
				// `terminalOnly`: git is not at stake, only what still runs in the user's terminal.
				params: { taskId: string; projectId: string; expectedAttachedRepo?: string | null; terminalOnly?: boolean };
				response: UnsavedWork;
			};
			refreshTaskPrStatus: {
				params: { taskId: string; projectId: string; force?: boolean };
				response: RefreshTaskPrStatusResult;
			};
			getTaskDiff: {
				params: { taskId: string; projectId: string; mode: TaskDiffMode; compareRef?: string; compareLabel?: string; count?: number };
				response: TaskDiffResponse;
			};
			/**
			 * Read-only comment payload for the task's PR (review threads + top-level
			 * conversation), fetched via gh GraphQL and cached in-memory per task.
			 * `force` bypasses the cache (manual refresh). `null` = task has no PR.
			 */
			getTaskPrComments: {
				params: { taskId: string; projectId: string; force?: boolean };
				response: TaskPRCommentsPayload | null;
			};
			rebaseTask: {
				params: { taskId: string; projectId: string; compareRef?: string };
				response: TaskRebaseOutcome;
			};
			resolveTaskRebase: {
				params: { taskId: string; projectId: string; action: "continue" | "abort"; pausedRebase: string };
				response: TaskRebaseOutcome;
			};
			rebaseTaskViaAgent: {
				params: { taskId: string; projectId: string; compareRef?: string };
				response: { delivery: AgentPromptDelivery };
			};
			commitTaskViaAgent: {
				params: { taskId: string; projectId: string };
				response: { delivery: AgentPromptDelivery };
			};
			inspectOpsFolder: {
				params: { path: string };
				response: { repoRoot: string | null; defaultBranch: string | null };
			};
			setTaskAttachedRepo: {
				params: { taskId: string; projectId: string; path: string | null };
				response: Task;
			};
			mergeTask: {
				params: { taskId: string; projectId: string; expectRoute?: MergeRoute; compareRef?: string };
				response: void;
			};
			pushTask: {
				params: { taskId: string; projectId: string };
				response: void;
			};
			createPullRequest: {
				params: { taskId: string; projectId: string; autoMerge?: boolean };
				response: { delivery: AgentPromptDelivery };
			};
			openPullRequest: {
				params: { taskId: string; projectId: string };
				response: void;
			};
			getTerminalPreview: {
				params: { taskId: string };
				response: string | null;
			};
			/**
			 * `unreadable` is a permission error (lost Full Disk Access), not a gone
			 * worktree — the renderer must never offer destructive recovery for it.
			 */
			checkWorktreeState: {
				params: { path: string; requireGit?: boolean };
				response: WorktreeAccessState;
			};
			checkForUpdate: {
				params: void;
				response: { updateAvailable: boolean; version: string; error?: string };
			};
			downloadUpdate: {
				params: void;
				response: { ok: boolean; error?: string };
			};
			applyUpdate: {
				/**
				 * `automatic`: the countdown ran out, nobody clicked. `discardDrafts`: the user agreed to lose the unsent drafts.
				 * `cutCommands`: Restart Now, with the ids of the background commands the user saw named; any other is waited for.
				 */
				params: { automatic?: boolean; discardDrafts?: boolean; cutCommands?: string[] } | void;
				/**
				 * `restarting: false` means the update is INSTALLED but this process is not
				 * going to be replaced — a headless server with nothing out there to relaunch
				 * it. The button has to stop spinning and say so, or it reads "Restarting…"
				 * forever for an update that already succeeded.
				 * `waiting`: dev3 Agent work holds the restart off; it runs on its own once
				 * that many conversations are through (`restartWaitChanged` follows it). `drafts`: with no work
				 * left, unsent chat input in that many windows holds it; the renderer asks before discarding it.
				 */
				response: { restarting: boolean; message?: string; waiting?: number; commands?: number; drafts?: number };
			};
			getUpdateRestartContext: {
				params: void;
				/** `workingTasks`: terminal agents, which a restart does not wait for. `chats`: the dev3 Agent chats it would. */
				response: { headless: boolean; remoteActive: boolean; workingTasks: number; chats?: RestartChat[] };
			};
			/** Whether an app restart waits for dev3 Agent work, as `restartWaitChanged` pushes it. */
			getRestartWait: {
				params: void;
				response: RestartWaitState;
			};
			/** The background commands that end with dev3; names and times, so asked for and never pushed. */
			getRestartCommands: {
				params: void;
				response: RestartCommands;
			};
			/** The user agreed to lose the unsent drafts there are now; later input still holds the restart. */
			discardDraftsAndRestart: {
				/** `clientId`: this page's heartbeat id, so only its own click counts as part of the agreement. */
				params: { clientId?: string } | void;
				response: { agreed: boolean };
			};
			/** Drops a restart that still waits; false once it runs. */
			cancelPendingRestart: {
				params: void;
				response: { cancelled: boolean };
			};
			saveLastRoute: {
				params: { route: string };
				response: void;
			};
			getLastRoute: {
				params: void;
				response: { route: string | null };
			};
			getAppVersion: {
				params: void;
				response: { version: string; channel: string; buildChannel: string };
			};
			/** Bun, Electrobun and tmux versions this server runs, for the About dialog. */
			getRuntimeVersions: {
				params: void;
				response: RuntimeVersions;
			};
			/** Coarse, bucketed install facts for analytics — never names, paths or titles. */
			getTelemetryProfile: {
				params: { desktopClientId?: string };
				response: { profile: TelemetryProfile; identity: { clientId: string; firstRun: boolean } } | null;
			};
			takeWorkEvents: {
				params: void;
				response: import("../telemetry-agent").WorkEvent[];
			};
			/** The finished days of the attention counters, bucketed; each is handed out once. */
			takeAttentionEvents: {
				params: void;
				response: AttentionEvent[];
			};
			checkSystemRequirements: {
				params: void;
				response: RequirementCheckResult[];
			};
			getRosettaWarning: {
				params: void;
				response: RosettaWarningInfo;
			};
			/** macOS: the running bundle sits where it cannot update itself (DMG, translocation). */
			getLaunchLocationIssue: {
				params: void;
				response: LaunchLocationIssue;
			};
			/** Copy the bundle into Applications, then quit and relaunch from there; `ok: true` arrives just before the quit. */
			moveAppToApplications: {
				params: void;
				response: { ok: true; destination: string; waiting?: number; drafts?: number } | { ok: false; error: string };
			};
			/** macOS: the live tmux server can lose (or has lost) folder access for task terminals. */
			getTmuxServerNotice: {
				params: void;
				response: TmuxServerNotice;
			};
			/** What a `restartTmuxServer` would end right now; null when the server cannot be read. */
			getTmuxRestartImpact: {
				params: void;
				response: TmuxRestartImpact | null;
			};
			/** Kill the default tmux server, then resume in the background the `restoring` tasks whose agent ran on it. */
			restartTmuxServer: {
				params: void;
				response: { ok: true; restoring: number };
			};
			/** Many agents ended at once and nobody dealt with it yet; also pushed as `agentLossNotice`. */
			getAgentLossNotice: {
				params: void;
				response: AgentLossNotice | null;
			};
			/** Resume every agent of the notice in the background, a few at a time; 0 when it is gone or already resuming. */
			resumeLostAgents: {
				params: { id: string };
				response: { resuming: number };
			};
			dismissAgentLossNotice: {
				params: { id: string };
				response: void;
			};
			/** Resume one stopped task: retries a failed Bobr turn or sends "resume" to a terminal agent. */
			resumeStoppedTask: {
				params: { projectId: string; taskId: string };
				response: { resumed: boolean; task?: Task; reason?: string };
			};
			/** Resume every bulk-resumable stopped task across the given projects (or all projects when omitted). */
			resumeStoppedTasks: {
				params: { projectIds?: string[] };
				response: { resumed: number; failed: Array<{ taskId: string; projectId: string; seq: number; reason: string }> };
			};
			checkGhAvailable: {
				params: void;
				/** `needed` is false, and `gh` is not asked at all, while no project lives on GitHub. */
				response: { available: boolean; notInstalled: boolean; needed: boolean };
			};
			setCustomBinaryPath: {
				params: { requirementId: string; path: string };
				response: { ok: boolean };
			};
			checkAgentAvailability: {
				params: void;
				response: AgentCheckResult[];
			};
			/** Installed AND holding credentials — what the first-run sandbox is gated on. */
			getFirstStart: {
				params: void;
				response: FirstStart;
			};
			setFirstStartSkipped: {
				params: { skipped: boolean };
				response: void;
			};
			checkHarnessReadiness: {
				params: void;
				response: HarnessReadinessReport;
			};
			setAgentBinaryPath: {
				params: { agentId: string; path: string };
				response: void;
			};
			/** Forget the custom executable stored for an agent. */
			clearAgentBinaryPath: {
				params: { agentId: string };
				response: void;
			};
			getChangelogs: {
				params: void;
				response: ChangelogEntry[];
			};
			previewUpdatePopover: {
				params: void;
				response: UpdatePopoverPreview;
			};
			quitApp: {
				/**
				 * `wait`: background commands end and chats pause first (the restart gate), which `restartWaitChanged` follows.
				 * `cutCommands`: Quit Now, with the commands the user saw named; `unnamed`: another runs, so dev3 did not quit.
				 */
				params: { wait?: boolean; cutCommands?: string[] } | void;
				response: { waiting: number; drafts: number; unnamed?: boolean } | void;
			};
			/** What works right now, for the quit dialog. */
			getQuitWork: {
				params: void;
				response: QuitWork;
			};
			requestQuit: {
				params: void;
				response: void;
			};
			consumePendingQuitDialog: {
				params: void;
				response: boolean;
			};
			/** The quit dialog is on screen; without this the gate quits after a bounded wait. */
			ackQuitDialog: {
				params: void;
				response: void;
			};
			/**
			 * Read-and-clear a deep link (`dev3://…`) that arrived while the app sat
			 * window-less in the dock. The reopened renderer pulls it on mount and
			 * navigates — same pull-on-mount pattern as consumePendingQuitDialog.
			 */
			consumePendingDeepLinkNav: {
				params: void;
				response: DeepLinkNav | null;
			};
			/**
			 * Resolve a `dev3://…` URL the renderer found itself (a link clicked in
			 * terminal output) into the same navigation an inbound OS deep link
			 * produces. Null when the URL is malformed or its target is gone.
			 */
			resolveDeepLinkNav: {
				params: { url: string };
				response: DeepLinkNav | null;
			};
			/** Resolve a `<seq:N>` / `<pr:N>` reference; a bare one uses `contextProjectId`, `taskId` names a variant. */
			resolveTaskPrRef: {
				params: { ref: string; contextProjectId?: string; taskId?: string };
				response: TaskPrRefResolution | null;
			};
			/** Hover preview of a reference; `fresh` re-reads a PR from GitHub. */
			previewTaskPrRef: {
				params: { ref: string; contextProjectId?: string; fresh?: boolean };
				response: TaskPrRefPreview | null;
			};
			/** Hover preview of an `owner/repo#N` mention, read through gh. */
			previewGitHubRef: {
				params: { ref: string; contextProjectId?: string };
				response: GitHubRefPreview | null;
			};
			openNewWindow: {
				params: void;
				response: void;
			};
			hideApp: {
				params: void;
				response: void;
			};
			getTaskPorts: {
				params: { taskId: string };
				response: PortInfo[];
			};
			getPortAllocations: {
				params: { taskId: string };
				response: number[];
			};
			listTmuxSessions: {
				params: void;
				response: TmuxSessionInfo[];
			};
			/**
			 * Ask the resource monitor for its fast tick while a surface shows CPU/RSS
			 * live (the tmux sessions popover). Lapses on its own, so a watcher that
			 * disappears — a closed browser tab in remote mode — cannot pin it on.
			 */
			setResourceMonitorBoost: {
				params: { active: boolean };
				response: void;
			};
			/** PTY read-vs-sent counters for the Debug → Terminal Performance overlay. */
			terminalPtyStats: {
				params: void;
				response: { sessions: Record<string, PtyThroughputStats> };
			};
			killTmuxSession: {
				params: { sessionName: string };
				response: void;
			};
			createLabel: {
				params: { projectId: string; name: string; color?: string };
				response: Label;
			};
			updateLabel: {
				params: { projectId: string; labelId: string; name?: string; color?: string };
				response: Label;
			};
			deleteLabel: {
				params: { projectId: string; labelId: string };
				response: void;
			};
			setTaskLabels: {
				params: { taskId: string; projectId: string; labelIds: string[] };
				response: Task;
			};
			markTaskSharedItemsRead: {
				params: { taskId: string; projectId: string; kind: "images" | "artifacts"; itemIds: string[] };
				response: Task;
			};
			/** Pins (keeps) or unpins one shared item: a pinned item is never removed by automatic cleanup. */
			setSharedMediaPinned: {
				params: { taskId: string; projectId: string; mediaId: string; pinned: boolean };
				response: Task;
			};
			/** A 3D model's preview, a small PNG drawn by the first viewer that opened it. */
			saveModelPreview: {
				params: { taskId: string; projectId: string; mediaId: string; base64: string };
				response: void;
			};
			/** Read-only: what deleting these clips would remove and free. `skipRefused` reports refused clips instead of throwing. */
			previewSharedMediaDelete: {
				params: { taskId: string; projectId: string; mediaIds: string[]; skipRefused?: boolean };
				response: SharedMediaDeleteSummary;
			};
			/** Deletes stored show-media clip files, tombstoning their records. */
			deleteSharedMedia: {
				params: { taskId: string; projectId: string; mediaIds: string[]; skipRefused?: boolean };
				response: { task: Task; summary: SharedMediaDeleteSummary };
			};
			toggleTaskWatch: {
				params: { taskId: string; projectId: string; watched: boolean };
				response: Task;
			};
			setTaskManualCompletion: {
				params: { taskId: string; projectId: string; manualCompletion: boolean };
				response: Task;
			};
			/** The user picks who completes the task; `agent` opts it in to `task move --status completed --force`. */
			setTaskCompletionOwner: {
				params: { taskId: string; projectId: string; owner: TaskCompletionOwner };
				response: Task;
			};
			/**
			 * Toggle "keep alive" (auto-revive) on a task ({@link Task.keepAlive}). When
			 * on, the bun watchdog relaunches + resumes the task's agent if its
			 * conversation dies. Off clears the state.
			 */
			setTaskKeepAlive: {
				params: { taskId: string; projectId: string; enabled: boolean };
				response: Task;
			};
			/**
			 * Own or disown the code a task is about ({@link Task.foreignCode}). Clearing
			 * it lets that branch's `.dev3` config and agent trust apply again — the
			 * user's call, taken with a warning, and it takes effect on the next launch.
			 */
			setTaskForeignCode: {
				params: { taskId: string; projectId: string; foreignCode: boolean };
				response: Task;
			};
			/**
			 * Re-point a To Do task that has not started at another start ref, or at none
			 * (`null`: start from the base branch). Clears the preparation error.
			 */
			setTaskStartBranch: {
				params: { taskId: string; projectId: string; branch: string | null };
				response: Task;
			};
			/** The project's last explicit AWS profile pick; null when it never made one. */
			getRememberedBedrockProfile: {
				params: { projectId: string };
				response: { profile: string | null } | null;
			};
			/** Persist a deferred launch on a todo task ("Start in…"). */
			scheduleTaskLaunch: {
				params: {
					taskId: string;
					projectId: string;
					/** ISO timestamp; must be in the future. */
					at: string;
					targetStatus: TaskStatus;
					variants: LaunchVariant[];
				};
				response: Task;
			};
			/** Clear a pending deferred launch without firing it. */
			cancelScheduledLaunch: {
				params: { taskId: string; projectId: string };
				response: Task;
			};
			/** Fire a pending deferred launch immediately (badge → "Start now"). */
			startScheduledLaunchNow: {
				params: { taskId: string; projectId: string };
				response: Task[];
			};
			/** Arm a "start after" condition on a todo task from the launch modal. */
			setTaskLaunchAfter: {
				params: {
					taskId: string;
					projectId: string;
					prerequisiteTaskId: string;
					until: LaunchAfterUntil;
					variant: LaunchVariant | null;
				};
				response: Task;
			};
			/** Remove a "start after" condition without starting the task. */
			clearTaskLaunchAfter: {
				params: { taskId: string; projectId: string };
				response: Task;
			};
			/** Let an agent-armed condition start without the approval dialog (chip → "Start without asking"). */
			setTaskLaunchAfterPreApproved: {
				/** `armedAt` of the condition the user saw: a condition re-armed since is refused. */
				params: { taskId: string; projectId: string; armedAt: string; preApproved: boolean };
				response: Task;
			};
			/** Start a waiting task now with its condition's agent (chip → "Start now"). */
			startTaskLaunchAfterNow: {
				params: { taskId: string; projectId: string };
				response: void;
			};
			/** Queue a scheduled message ("Send later") on a task with a live agent. */
			scheduleMessage: {
				params: {
					taskId: string;
					projectId: string;
					/** ISO timestamp; must be in the future. */
					at: string;
					text: string;
					target: ScheduledMessageTarget;
				};
				response: Task;
			};
			/** Remove one pending scheduled message without delivering it. */
			cancelScheduledMessage: {
				params: { taskId: string; projectId: string; messageId: string };
				response: Task;
			};
			/** Per task, how many `dev3 message`s wait behind an open agent prompt (#2342). */
			getHeldAgentMessageCounts: {
				params: Record<string, never>;
				response: Record<string, number>;
			};
			/** The user sees no prompt: deliver the task's prompt-held messages now. */
			sendHeldAgentMessagesNow: {
				params: { taskId: string };
				response: { released: number };
			};
			/** Deliver a pending scheduled message immediately and remove it. */
			sendScheduledMessageNow: {
				params: { taskId: string; projectId: string; messageId: string };
				response: Task;
			};
			/** Save the task's message draft; blank `text` clears it. */
			saveMessageDraft: {
				/** `expectedUpdatedAt`: the draft version the caller read; a mismatch never re-arms, and `strict` refuses. */
				params: { taskId: string; projectId: string; text: string; sendOnStop?: boolean; expectedUpdatedAt?: string | null; strict?: boolean };
				response: Task;
			};
			/** Send the saved message draft to the live agent now and clear it. */
			sendMessageDraft: {
				params: { taskId: string; projectId: string };
				response: Task;
			};
			/**
			 * Type `text` + Enter into the task's live agent pane right now, without
			 * queueing (the diff viewer's per-thread "send to agent"). Throws when the
			 * task has no live agent session. A terminal agent gets a payload over
			 * {@link AGENT_MESSAGE_SPILL_THRESHOLD_BYTES} as a file path — `spilledPath` then
			 * names the file for the toast; a dev3 conversation always gets the text itself.
			 */
			sendAgentMessageNow: {
				/** `conversation`: the dev3 Agent chat it is for (`harnessConversationKey`), while the task still has it; else the main agent. */
				/** `composed`: dev3 wrote the text and the user only sent it. */
				params: { taskId: string; projectId: string; text: string; conversation?: string; composed?: true };
				response: SentAgentMessage;
			};
			/**
			 * An artifact message: text a human submitted from inside an artifact,
			 * typed into that task's live agent pane wrapped in the
			 * `<dev3-artifact-message>` envelope. The viewer knows only the task, so
			 * the host finds its project itself. Throws when the task has no live
			 * agent session or its status is terminal.
			 */
			sendArtifactMessageToAgent: {
				params: { taskId: string; text: string; artifactTitle: string; version: number; versionCount: number };
				response: SentAgentMessage;
			};
			/** Review comments (`Task.review`): one RPC per mutation so an agent resolving through the CLI never races a whole-array write. */
			addReviewComment: {
				params: { taskId: string; projectId: string; comment: ReviewComment };
				response: Task;
			};
			updateReviewComment: {
				params: { taskId: string; projectId: string; commentId: string; body: string };
				response: Task;
			};
			setReviewCommentStill: {
				params: { taskId: string; projectId: string; commentId: string; still: string };
				response: Task;
			};
			deleteReviewComment: {
				params: { taskId: string; projectId: string; commentId: string };
				response: Task;
			};
			markReviewCommentsSent: {
				params: { taskId: string; projectId: string; sent: SentReviewComment[] };
				response: Task;
			};
			resolveReviewComment: {
				params: { taskId: string; projectId: string; commentId: string; by: ReviewReplyAuthor; reply?: string };
				response: Task;
			};
			reopenReviewComment: {
				params: { taskId: string; projectId: string; commentId: string };
				response: Task;
			};
			replyReviewComment: {
				params: { taskId: string; projectId: string; commentId: string; body: string; author: ReviewReplyAuthor };
				response: Task;
			};
			/** Drop every review comment of the task — the confirmed "Reset review". */
			clearTaskReview: {
				params: { taskId: string; projectId: string };
				response: Task;
			};
			/** One-shot import of a review a browser still holds in localStorage from before comments lived on the task. */
			importReviewComments: {
				params: { taskId: string; projectId: string; comments: ReviewComment[] };
				response: Task;
			};
			addTaskNote: {
				params: { taskId: string; projectId: string; content: string; source?: NoteSource };
				response: Task;
			};
			updateTaskNote: {
				params: { taskId: string; projectId: string; noteId: string; content: string };
				response: Task;
			};
			deleteTaskNote: {
				params: { taskId: string; projectId: string; noteId: string };
				response: Task;
			};
			/** Read the project's append-only message log, newest first. */
			readAgentMessageLog: {
				params: { projectId: string; limit?: number };
				response: AgentMessageLogPage;
			};
			/**
			 * Read the global `dev3 notify` archive, newest first.
			 *
			 * Deliberately not per project: a notification can be sent with no task and
			 * therefore no project, so splitting the stream by project would make
			 * "every notification, in order" unanswerable. `projectIds` narrows it, and
			 * a row with no project is always kept.
			 */
			readNotificationLog: {
				params: { limit?: number; projectIds?: string[] };
				response: NotificationLogPage;
			};
			taskPaneState: {
				params: { taskId: string };
				response: TaskPaneState;
			};
			/**
			 * Read-only terminal snapshot for ONE task, the same observation `dev3 peek`
			 * makes. `projectId` scopes the lookup so a cross-project surface can never
			 * resolve a seq-alike from the wrong board.
			 */
			peekTaskTerminal: {
				params: { taskId: string; projectId: string; pane?: string; lines?: number };
				response: TaskPeekSnapshot;
			};
			taskPaneAction: {
				params: { taskId: string; action: TaskPaneAction };
				response: TaskPaneState;
			};
			/** Make another live agent pane the task's main agent (tmux only). */
			setMainAgentPane: {
				params: { taskId: string; paneId: string };
				response: MainAgentOutcome;
			};
			tmuxNewWindow: {
				params: { taskId: string };
				response: void;
			};
			tmuxCloseWindow: {
				params: { taskId: string; windowId?: string; force?: boolean };
				response: TmuxCloseWindowResult;
			};
			tmuxRenameWindow: {
				params: { taskId: string; windowId: string; name: string };
				response: { renamed: boolean };
			};
			tmuxLayout: {
				params: { taskId: string };
				response: TmuxLayout;
			};
			tmuxWindowNavigate: {
				params: { taskId: string; step?: "next" | "prev"; windowId?: string };
				response: { windows: TmuxWindowEntry[] };
			};
			tmuxAltClickMoveCursor: {
				params: { taskId: string; col: number; row: number };
				response: { moved: boolean };
			};
			exitCopyModeAllPanes: {
				params: { taskId: string; typedKey?: boolean };
				response: { panesExited: number; panesKept: number };
			};
			quoteTerminalSelection: {
				params: { taskId: string; text: string };
				response: SelectionQuoteResult;
			};
			tmuxPanesInMode: {
				params: { taskId: string };
				response: { inMode: boolean };
			};
			tmuxSearchUpdate: {
				params: { taskId: string; query: string; paneId?: string };
				response: { paneId: string | null; matches: number };
			};
			tmuxSearchStep: {
				params: { taskId: string; paneId: string; direction: "older" | "newer" };
				response: { matches: number };
			};
			tmuxSearchCancel: {
				params: { taskId: string; paneId: string };
				response: void;
			};
			copyTerminalSelection: {
				params: { taskId: string; text: string; mouseTracking: boolean };
				response: { ok: boolean; tool: string | null };
			};
			addHarnessChat: {
				params: { taskId: string; projectId: string; configId: string | null; accountId?: string | null; thinkingLevel?: HarnessThinkingLevel | null; handoff: boolean; handoffFromPaneId?: string; prompt?: string; migrate?: boolean; asMain?: boolean; closeSource?: boolean };
				response: { chatId: string; existing?: boolean };
			};
			setPrimaryChat: {
				params: { taskId: string; projectId: string; chatId: string | null };
				response: Task;
			};
			stopFormerPrimary: {
				params: { taskId: string; projectId: string; paneId: string };
				response: void;
			};
			spawnAgentInTask: {
				params: {
					prompt?: string;
					taskId: string;
					projectId: string;
					agentId: string | null;
					configId: string | null;
					accountId?: string | null;
					bedrockProfile?: string | null;
					handoff?: boolean;
					/** With `handoff`: retell this agent pane's own conversation. tmux only. */
					handoffFromPaneId?: string;
					/** The new agent becomes the task's main agent. tmux only. */
					asMain?: boolean;
					/** With `handoff`: close the agent it came from after its current turn. tmux only. */
					closeSource?: boolean;
					/** The user asked for this pane from the UI: focus moves to it. Absent → background. */
					focus?: boolean;
				};
				response: SpawnAgentResult;
			};
			/** What a handoff from this task would retell (the newest conversation, and each live agent's own), or null when nothing has. */
			previewTaskHandoff: {
				params: { taskId: string; projectId: string };
				response: TaskHandoffOptions | null;
			};
			/** Extra agents of a native task (not in sessionState.panes), with their launch account. */
			getNativeTaskAgents: {
				params: { taskId: string; projectId: string };
				response: NativeTaskAgent[];
			};
			spawnBugHuntersInTask: {
				params: { taskId: string; projectId: string; agentId: string | null; configId: string | null; count: number; accountId?: string | null; bedrockProfile?: string | null };
				response: { spawned: number };
			};
			pasteClipboardImage: {
				params: { projectId: string };
				response: { path: string } | null;
			};
			readImageBase64: {
				params: { path: string };
				response: { dataUrl: string } | null;
			};
			/** A streamable URL for a stored `dev3 show-media` clip (video or audio): `url` for the desktop webview, `path` for the remote browser's own origin. */
			getSharedMediaUrl: {
				params: { path: string };
				response: { url: string; path: string } | null;
			};
			readArtifactContent: {
				params: { artifact: SharedArtifact };
				response: {
					html: string;
					assets: Array<{ name: string; mime: string; dataUrl: string }>;
					/** What the download button saves: one standalone HTML, or the ZIP when attachments need it. */
					downloadKind: "html" | "zip";
				};
			};
			readArtifactDownload: {
				params: { artifact: SharedArtifact };
				response: { fileName: string; mime: "application/zip" | "text/html"; base64: string };
			};
			openArtifactInBrowser: {
				params: { artifact: SharedArtifact };
				response: void;
			};
			/** Live Artifact page operation from the viewer's frame, run as the user (`dev3.live.*`). Failures come back as a value so the frame can branch on `reason`. */
			liveArtifactOp: {
				params: { taskId: string; projectId?: string; op: string; args: Record<string, unknown> };
				response: { ok: true; result: unknown } | { ok: false; reason: string; error: string };
			};
			/** The live page's loopback browser URL; starts the live server on first use. */
			liveArtifactUrl: {
				params: { taskId: string; projectId?: string };
				response: { url: string };
			};
			openLiveArtifactInBrowser: {
				params: { taskId: string; projectId?: string };
				response: void;
			};
			/** Make live: an existing artifact version becomes the task's live page (replacing any previous one). */
			adoptLiveArtifact: {
				params: { taskId: string; projectId?: string; artifactId: string; version?: number };
				response: LiveArtifact;
			};
			/** Remote mode: a sandboxed tab link over the artifact's stored folder (served by the remote server). */
			createArtifactLink: {
				params: { artifact: SharedArtifact };
				response: { viewUrl: string };
			};
			openImageFile: {
				params: { path: string };
				response: void;
			};
			/** Desktop only: select the file in Finder / Explorer / the file manager. */
			revealImageFile: {
				params: { path: string };
				response: void;
			};
			/** Desktop only: put PNG bytes on the host clipboard. */
			copyImageToClipboard: {
				params: { pngBase64: string };
				response: void;
			};
			openFolder: {
				params: { path: string };
				response: void;
			};
			openInApp: {
				/** `appId` must name a default or user-configured app; anything else is refused. */
				params: { appId: string; path: string };
				response: void;
			};
			/**
			 * Resolve path candidates detected in terminal output against the
			 * task's worktree (or the project directory for the project
			 * terminal). Only candidates that exist on disk resolve; the rest
			 * map to null so the renderer never linkifies dead paths.
			 */
			resolveTerminalPaths: {
				params: { taskId?: string; projectId?: string; paths: string[] };
				response: { resolved: Record<string, ResolvedTerminalPath | null> };
			};
			/** Open a terminal-linked path in the OS default app or reveal it in the file manager. */
			openTerminalPath: {
				params: { path: string; mode: "system" | "reveal" };
				response: void;
			};
			/** Read file content for the in-app terminal path preview modal. */
			readFilePreview: {
				params: { path: string };
				response: FilePreviewResult;
			};
			/** Mint a capability URL (served by the remote server) that opens a previewed file in a browser tab, or downloads it. */
			createFileLink: {
				params: { path: string; download?: boolean };
				response: { url: string };
			};
			/** A Range-capable stream of a previewed audio/video file: `url` on the desktop's loopback server, `path` on the remote origin. */
			getFileMediaUrl: {
				params: { path: string };
				response: { url: string; path: string };
			};
			/** Whether the server runs under WSL and can open files on that Windows desktop. */
			getWindowsHostOpen: {
				params: void;
				response: { available: boolean };
			};
			/** Open a previewed file with its Windows default app (WSL hosts only). */
			openFileOnWindowsHost: {
				params: { path: string };
				response: void;
			};
			/**
			 * Open a specific macOS System Settings pane. On non-darwin platforms
			 * this is a no-op and returns `{ ok: false }`. Used by the stuck-
			 * preparation modal to deep-link to Full Disk Access.
			 */
			openSystemSettings: {
				params: { pane: "fullDiskAccess" };
				response: { ok: boolean };
			};
			/**
			 * Resolved threshold (ms) for the stuck-preparation popover.
			 * Defaults to {@link STUCK_PREPARATION_THRESHOLD_MS} and can be
			 * overridden by setting `DEV3_STUCK_PREP_THRESHOLD_SEC` when launching
			 * the app. Read once by the renderer on startup.
			 */
			getStuckPreparationThresholdMs: {
				params: void;
				response: { ms: number };
			};
			/** Whether macOS lets this dev3 process read protected files. False also when it cannot tell. */
			hasFullDiskAccess: {
				params: void;
				response: { granted: boolean };
			};
			getAvailableApps: {
				params: void;
				response: ExternalApp[];
			};
			logRendererError: {
				params: { description: string; source: "error" | "unhandledrejection" };
				response: void;
			};
			/**
			 * Scoped renderer→backend diagnostic sink. The renderer's console does not
			 * reach ~/.dev3.0/logs, so a renderer-side symptom is otherwise invisible in
			 * the only record that survives a restart. `tag` namespaces each caller
			 * (e.g. "terminal-copy", "dev-server", "rpc-watchdog"). Deliberately NOT a
			 * general console bridge: every call site is a named investigation, and each
			 * one is expected to be removed when its investigation closes.
			 */
			logRendererDiagnostic: {
				params: {
					level: RendererLogLevel;
					tag: string;
					message: string;
					extra?: Record<string, string | number | boolean | null>;
				};
				response: void;
			};
			interfaceOnboarding: {
				params: InterfaceOnboardingRequest;
				response: InterfaceOnboardingResponse;
			};
			/**
			 * Whether the Option key is physically down on the host (macOS only; false
			 * elsewhere). Agent dialogs wait while it is, since the page can miss a hold.
			 */
			isOptionKeyDown: {
				params: Record<string, never>;
				response: boolean;
			};
			/**
			 * Liveness beat from a renderer, every ~2s. A wedged renderer cannot report
			 * on itself — every timer and error handler in it is dead too — so the
			 * backend judges the silence instead. See bun/renderer-watchdog.ts.
			 */
			rendererHeartbeat: {
				params: {
					clientId: string;
					sinceLastBeatMs: number;
					visible: boolean;
					/** The gap spans a hidden stretch, where throttling explains it. */
					hiddenSinceLastBeat: boolean;
					terminals: number;
					frameErrorPanes: number;
					/** A desktop window; a remote tab's silence is also what a dead link looks like. */
					desktop?: boolean;
					/** An artifact viewer is mounted. Coarse presence — never the document or its task. */
					artifactOpen?: boolean;
					/** Age of the last artifact open/close in this page load; null = none. */
					artifactIdleMs?: number | null;
					viewport?: { width: number; height: number; dpr: number };
					focused?: boolean;
					animationFrameAgeMs?: number | null;
					/** Since this page last saw keyboard/pointer input — remote users never touch the host's HID. */
					inputIdleMs?: number;
					/** Since input inside an artifact iframe, which the artifact's script could forge. */
					artifactInputIdleMs?: number;
					/** Since the last key or click, 0 while a key is held, null when untouched: a pending restart waits on it. */
					typingIdleMs?: number | null;
					/** This page holds typed text that is not on disk (never the text itself): a pending restart waits on it. */
					unsavedInput?: boolean;
					/** On screen, so focus time is credited per window instead of to the last route reported. */
					projectId?: string | null;
					taskId?: string | null;
					/** Agent requests this page queued but holds off screen while its user is busy; holds their auto-approval. */
					heldRequestIds?: string[];
				};
				response: void;
			};
			/**
			 * The window is going away on purpose (closed, reloaded, navigated). Without
			 * it the backend reads an ordinary close as the freeze it watches for.
			 */
			rendererHeartbeatStop: {
				params: { clientId: string };
				response: void;
			};
			/** A desktop page's memory counters for the host's local page-memory log. */
			reportPageMemoryCounters: {
				params: { clientId: string; counters: PageMemoryCounters };
				response: void;
			};
			/**
			 * One-shot: was the artifact popup turned on for the user because the
			 * previous session stopped responding with an artifact open? Reading it
			 * clears it, so the notice is shown once and never again.
			 */
			consumeArtifactFreezeNotice: {
				params: Record<string, never>;
				response: { freezeAt: number } | null;
			};
			/** One-shot: other dev3 builds found running on the same data at launch (macOS). */
			consumeRunningPeerNotice: {
				params: Record<string, never>;
				response: Array<{ pid: number; reason: "other-install" | "other-build" | "older-build"; version?: string }>;
			};
			listBranches: {
				params: { projectId: string };
				response: Array<{ name: string; isRemote: boolean }>;
			};
			fetchBranches: {
				params: { projectId: string; forkRef?: string };
				response: Array<{ name: string; isRemote: boolean }>;
			};
			resolvePrUrl: {
				params: { projectId: string; url: string };
				response: {
					ok: boolean;
					branch: string | null;
					number: number | null;
					title: string | null;
					isFork: boolean;
					error: string | null;
					/** Why it failed, for a message the user can act on. Absent on success. */
					reason?: PrResolveFailureReason;
					/** `owner/repo` the link points at, when it is a URL. */
					prRepo?: string | null;
					/** `owner/repo` of this project's GitHub remote, when it has one. */
					projectRepo?: string | null;
				};
			};
			getTaskStartBranch: {
				params: { projectId: string };
				response: { branch: string | null; isBaseBranch: boolean; isDirty: boolean };
			};
			getProjectCurrentBranch: {
				params: { projectId: string };
				response: { branch: string | null; isBaseBranch: boolean; isDirty: boolean; behindOrigin: number };
			};
			pullProjectMain: {
				params: { projectId: string };
				response: { ok: boolean; branch: string | null; output: string; error: string };
			};
			getTipState: {
				params: void;
				response: TipState;
			};
			updateTipState: {
				params: Partial<TipState>;
				response: TipState;
			};
			resetTipState: {
				params: void;
				response: TipState;
			};
			getProjectPRs: {
				params: { projectId: string };
				response: PRInfo[];
			};
			setTmuxTheme: {
				params: { theme: "dark" | "light"; preference?: "dark" | "light" | "beige" | "system"; beigeTone?: { depth: number; warmth: number } };
				response: void;
			};
			/**
			 * PostHog feature-flag values, pushed by the Electrobun renderer every
			 * FEATURE_FLAG_REFRESH_MS. The bun process never queries PostHog itself
			 * and holds the last pushed value — see src/bun/feature-flags.ts.
			 */
			setFeatureFlags: {
				params: { flags: Record<string, boolean> };
				response: void;
			};
			/** Every declared flag with the value bun currently gates code on. */
			getFeatureFlags: {
				params: void;
				response: Record<string, boolean>;
			};
			/**
			 * The install-wide PostHog distinct id. `seed` is the calling renderer's
			 * own posthog-js id. Adopted when bun has none stored yet, or when the
			 * caller is `authoritative` — the desktop renderer, whose posthog-js
			 * identity outlives every attached browser and is the one flags are
			 * really evaluated against.
			 */
			resolveAnalyticsDistinctId: {
				params: { seed?: string; authoritative?: boolean };
				response: { distinctId: string };
			};
			/**
			 * Pushed by the renderer whenever the current route changes; the bun
			 * side uses it to rebuild the native menu so context-aware items
			 * (task / project / terminal) render disabled when irrelevant.
			 */
			updateMenuContext: {
				params: { hasTask: boolean; hasProject: boolean; hasTerminal: boolean };
				response: void;
			};
			checkCaffeinateAvailable: {
				params: void;
				response: { available: boolean };
			};
			/**
			 * Does the canary update feed carry a build for THIS machine? Derived from the
			 * publisher's own platform list, never from a runtime probe: a missing key in the
			 * release bucket answers 403, so a client could not tell "no build here" from "no
			 * permission". Asked of the host because browser-side platform sniffing would
			 * answer for the wrong machine.
			 */
			checkCanaryChannelAvailable: {
				params: void;
				response: { available: boolean };
			};
			/**
			 * Can THIS host's PRs carry a working `dev3://` back-link? True on macOS only —
			 * Windows and Linux register no handler for the scheme, so the link would be
			 * dead for whoever clicks it. Asked of the host because browser-side platform
			 * sniffing would answer for the machine holding the browser, not the one
			 * opening the PR.
			 */
			checkPrOriginTaskLinkSupported: {
				params: void;
				response: { supported: boolean };
			};
			/**
			 * Whether this machine can record freeze diagnostics at all (macOS only)
			 * and whether the collector is running right now. Asked of the host because
			 * a remote browser answers for its own machine, not the one that freezes.
			 */
			getFreezeDiagnosticsStatus: {
				params: void;
				response: { supported: boolean; running: boolean; directory: string };
			};
			/** Harness tasks on disk, shown or not; Settings quotes the count while Own harness is off. */
			getHarnessTaskCount: {
				params: void;
				response: { count: number };
			};
			getPreventSleepState: {
				params: void;
				response: { enabled: boolean; available: boolean; forcedByRemote: boolean };
			};
			setPreventSleep: {
				params: { enabled: boolean };
				response: { enabled: boolean };
			};
			uploadFileBase64: {
				params: { projectId: string; base64: string; filename?: string; mimeType?: string };
				response: { path: string } | null;
			};
			/** Host paths of files dropped into the webview, in order; null where none was proven. Always null off macOS. */
			resolveDroppedFilePath: {
				params: { name: string; size: number; lastModified: number };
				response: string | null;
			};
			uploadImageBase64: {
				params: { projectId: string; base64: string; filename?: string; mimeType?: string };
				response: { path: string } | null;
			};
			getRemoteAccessQR: {
				params: { tunnel?: boolean; host?: string };
				response: { qrDataUrl: string; accessUrl: string; tunnelState: string; tunnelBinaryInstalled: boolean; tunnelProvider: "cloudflare" | "custom" | "misconfigured"; tunnelFailureReason: string | null; interfaces: RemoteNetInterface[]; selectedHost: string; staticCodeActive: boolean; signInLink: string | null; serverStatus: RemoteAccessStatus };
			};
			getRemoteAccessStatus: {
				params: void;
				response: RemoteAccessStatus;
			};
			retryRemoteAccess: {
				params: void;
				response: RemoteAccessStatus;
			};
			startTunnel: {
				params: void;
				response: { url: string | null; state: string };
			};
			stopTunnel: {
				params: void;
				response: void;
			};
			exposePort: {
				params: { taskId: string; port: number };
				response: ExposedPort;
			};
			exposePortsShared: {
				params: { taskId: string; ports: number[] };
				response: ExposedPort;
			};
			unexposePort: {
				params: { taskId: string; port: number };
				response: void;
			};
			unexposeShared: {
				params: { taskId: string };
				response: void;
			};
			listExposedPorts: {
				params: { taskId?: string };
				response: ExposedPort[];
			};
			getSshForwardCommand: {
				params: { ports: number[] };
				response: { command: string; hostGuess: string | null };
			};
			/**
			 * Renderer reports its window focus state so the backend can tell whether
			 * the app is in the foreground. Used to suppress notification click-to-open
			 * arming while the user is already looking at the app.
			 */
			setWindowForeground: {
				params: { focused: boolean };
				response: void;
			};
			/**
			 * Renderer reports the route context (task / project name, or the
			 * streamer-mode placeholder) so the native window title names what the
			 * window shows — the only way to tell several windows apart. Handled per
			 * window in `window-manager`; a no-op for remote browser clients, which
			 * already own their own tab title.
			 */
			setWindowTitleContext: {
				params: { context: string | null };
				response: void;
			};
			/**
			 * Renderer tells the backend when terminal immersive fullscreen owns the
			 * screen so agent notifications can queue until the user exits.
			 */
			setTerminalFocus: {
				params: { active: boolean };
				response: void;
			};
			/**
			 * Renderer reports which project board / task it is currently viewing.
			 * Background git pollers use this to poll the active board at full
			 * cadence while throttling every off-screen project heavily.
			 */
			setActiveContext: {
				params: { projectId: string | null; taskId: string | null };
				response: void;
			};
			/** The app window's language, as the phrases a system notification needs; null for the host's own English. */
			setAttentionWords: { params: { words: AttentionWords | null }; response: void };
			getAutoHibernateSuggestion: { params: {}; response: AutoHibernateSuggestion | null };
			presentAutoHibernateSuggestion: { params: { id: string }; response: void };
			respondAutoHibernateSuggestion: {
				params: { id: string; action: "hibernate" | "snooze" | "hold"; taskIds: string[] };
				response: void;
			};
			/**
			 * Renderer reports its streamer-mode state together with the projects
			 * marked `sensitive`, so the backend can drop OS-level notifications the
			 * renderer cannot intercept. Streamer mode is per-client display state
			 * (localStorage), so the renderer is its only authority; with no client
			 * connected there is no screen to leak on and nothing is silenced.
			 */
			setStreamerPrivacy: {
				params: { streamerMode: boolean; sensitiveProjectIds: string[] };
				response: void;
			};
			/**
			 * Renderer answers an `agentCompletionRequested` dialog. Approval makes
			 * the blocked CLI request execute the move to `completed`; decline just
			 * releases it with a refusal.
			 */
			respondToAgentCompletionRequest: {
				// `attachedRepo`: the repo the dialog's unsaved-work check covered. Only that one may be removed; none means none.
				params: { requestId: string; approved: boolean; attachedRepo?: string | null };
				response: void;
			};
			/**
			 * Completion dialogs that are still waiting for an answer. A renderer
			 * asks on connect, because `agentCompletionRequested` is a one-shot push:
			 * a window that reloads before answering would otherwise never see the
			 * dialog again, and the blocked agent's retry joins the same request
			 * rather than triggering a new push.
			 */
			listPendingCompletionRequests: {
				params: Record<string, never>;
				response: AgentCompletionRequest[];
			};
			/**
			 * Renderer answers an `agentCancellationRequested` dialog. Approval makes
			 * the blocked CLI request execute the move to `cancelled` — which throws
			 * the worktree and everything uncommitted in it away; decline just
			 * releases it with a refusal.
			 */
			respondToAgentCancellationRequest: {
				// `attachedRepo`: the repo the dialog's unsaved-work check covered. Only that one may be removed; none means none.
				params: { requestId: string; approved: boolean; attachedRepo?: string | null };
				response: void;
			};
			/**
			 * Cancellation dialogs still waiting for an answer, replayed for the same
			 * reason as `listPendingCompletionRequests`: the push is one-shot and an
			 * agent's retry joins the pending request instead of re-pushing it.
			 */
			listPendingCancellationRequests: {
				params: Record<string, never>;
				response: AgentCancellationRequest[];
			};
			/**
			 * Renderer answers an `agentResetRequested` dialog. Approval resets the
			 * task to To Do (agent stopped, worktree and dev3 branch deleted).
			 */
			respondToAgentResetRequest: {
				// `attachedRepo`: the repo the dialog's unsaved-work check covered. Only that one may be removed; none means none.
				params: { requestId: string; approved: boolean; attachedRepo?: string | null };
				response: void;
			};
			listPendingResetRequests: {
				params: Record<string, never>;
				response: AgentCancellationRequest[];
			};
			/**
			 * Renderer answers an `agentLaunchRequested` dialog. Approval hands back
			 * the variants + priority the user composed, and the blocked CLI request
			 * launches the task with them; decline releases it with a refusal.
			 */
			getPendingAgentLaunchRequests: { params: {}; response: AgentLaunchRequest[] };
			respondToAgentLaunchRequest: {
				params: {
					requestId: string;
					approved: boolean;
					launch?: AgentLaunchChoice;
				};
				response: void;
			};
			/**
			 * Mirror the dialog's current variants/priority pick into the pending
			 * request, so an auto-approval that fires while nobody is watching still
			 * launches with what the user last selected rather than the defaults.
			 */
			updateAgentLaunchChoice: {
				params: {
					requestId: string;
					launch: AgentLaunchChoice;
				};
				response: void;
			};
			/**
			 * Report that this dialog has reached the screen, restarting its
			 * countdown from now. Dialogs queue rather than stack, so a request that
			 * waited behind another must still get the whole delay in front of a
			 * human. Answers with the deadline to draw, which is the same one the
			 * bun-side timer will fire on.
			 */
			markAgentRequestShown: {
				params: { requestId: string };
				response: { autoApproveAt: number | null };
			};
			/**
			 * The user took the dialog over — stop the countdown for good. Called on
			 * the first real interaction (pointer, key, or an edited pick), never on
			 * mount or on a programmatic update, so an unattended dialog still
			 * launches on its own and an attended one waits for an explicit answer.
			 */
			holdAgentLaunchAutoApprove: {
				params: { requestId: string };
				response: void;
			};
			/**
			 * Cheap liveness probe for the desktop RPC bridge watchdog. The renderer
			 * pings this on wake/focus with a short timeout; a missed ping means the
			 * Electrobun localhost socket has jammed and the bridge needs recovery.
			 */
			ping: {
				params: void;
				response: { ok: true; t: number };
			};
			listAutomations: {
				params: { projectId: string };
				response: Automation[];
			};
			/** What a run with this agent choice would start on now, and what would keep it from starting. */
			checkAutomationLaunch: {
				params: { choice: import("./automations").AutomationAgentChoice; projectId: string };
				response: import("./automations").AutomationLaunchCheck;
			};
			createAutomation: {
				params: { projectId: string } & AutomationDraft;
				response: Automation;
			};
			updateAutomation: {
				params: { projectId: string; automationId: string } & Partial<AutomationDraft>;
				response: Automation;
			};
			deleteAutomation: {
				params: { projectId: string; automationId: string };
				response: void;
			};
			/** Fire an automation immediately (does not consume/advance the schedule). */
			runAutomationNow: {
				params: { projectId: string; automationId: string };
				response: { taskId: string };
			};
		};
		messages: {
			harnessConversationEvent: HarnessConversationEvent;
			/** `taskId` is the conversation key; null: it waits for nothing, or a turn runs. */
			harnessBackgroundWork: { taskId: string; work: HarnessBackgroundWork | null };
			messageOfferChanged: { taskId: string; projectId: string; offerId: string };
			permissionCardChanged: { taskId: string; projectId: string; cardId: string };
			harnessSignInChanged: HarnessSignInState;
			harnessAccountsChanged: Record<string, never>;
			/** An AWS sign-in moved on: a card that shows one reads it again. */
			awsSignInChanged: Record<string, never>;
			/** A dev3 account's own limits were read, or it was turned away over them. */
			harnessUsageChanged: { accountId: string };
			/** Token limits of dev3 chats were saved: open chats follow at once. */
			harnessContextBudgetChanged: HarnessContextBudgetChange;
			/** Who does a subagent role changed, for one chat or (null) for all. */
			harnessSubagentRolesChanged: { taskId: string | null };
			harnessSubagentKindsChanged: Record<string, never>;
			harnessSubagentKindProposalsChanged: { projectId: string; taskId: string; proposals: SubagentKindProposal[] };
			harnessSubagentSetupChanged: { taskId: string; items: SubagentSetupItem[] };
			workEventsAvailable: Record<string, never>;
			taskUpdated: { projectId: string; task: Task };
			/** A task left `projectId`: deleted, or moved to another project (which also sends `taskUpdated`). */
			taskRemoved: { projectId: string; taskId: string };
			projectUpdated: { project: Project };
			/** A board-copy write failed; sent once per failure streak, cleared by the next write that succeeds. */
			boardCopyFailed: { projectId: string; projectName: string; reason: BoardCopyFailureReason };
			/** A project registered outside the renderer (`dev3 projects add|clone`). */
			projectAdded: { project: Project };
			spacesUpdated: { file: SpacesFile };
			/** An extension failed, started cleanly after a failure, or was removed: its record, null once gone. */
			extensionFailuresChanged: { extensionId: string; record: ExtensionFailureRecord | null };
			/** `dev3 extension dev` only: the page loads again, with the extension's new version. */
			reloadWindow: Record<string, never>;
			epicsUpdated: { file: EpicsFile };
			userProfileUpdated: { profile: UserProfile };
			meshUpdated: { mesh: MeshView };
			/** An agent changed a knowledge level: one notification per change. */
			userProfileNotice: UserProfileNotice;
			taskSound: { status: TaskSoundStatus; taskId: string };
			ptyDied: { taskId: string };
			/** A saved session was resumed — possibly from the CLI, so a recovery screen still on display must re-read. */
			taskTerminalResumed: { taskId: string; projectId: string };
			projectPtyDied: { projectId: string };
			/** An in-app account sign-in changed phase; `state: null` = it was closed. */
			accountLoginChanged: { kind: AgentAccountKind; state: AccountLoginState | null };
			gitOpCompleted: { taskId: string; projectId: string; operation: string; ok: boolean };
			/**
			 * A downloaded update waits for a restart. Every push re-shows the prompt,
			 * a repeat of a postponed version included, except `silent`: a newer build
			 * that replaced an already-ready one between reminders, which only swaps
			 * the version.
			 */
			updateAvailable: { version: string; changelog?: UpdateChangelog; silent?: boolean };
			/** `branchName` is what landed: the task's branch, or a review task's reviewed PR (`#N title`). */
			branchMerged: { taskId: string; projectId: string; taskTitle: string; branchName: string; fingerprint: string | null; subject: TaskDialogSubject; shouldPrompt?: boolean; shouldNotify?: boolean };
			manualCompletionChanged: { taskId: string; projectId: string; manualCompletion: boolean; selfCompletion?: boolean; taskSeq?: number; taskTitle?: string; projectName?: string };
			/**
			 * A branch-merged completion prompt was resolved by declining it
			 * (`dismissMergeCompletionPrompt`). Lets other connected clients — a
			 * second window, or a remote browser served by the same app — close
			 * their still-open "Branch Merged" dialog. The accept path needs no
			 * dedicated event: it is covered by the `taskUpdated` push that moves
			 * the task to `completed` and drops its worktree.
			 */
			mergePromptResolved: { taskId: string; projectId: string; fingerprint: string | null };
			/**
			 * Emitted when an agent runs `dev3 task move --status completed`. The CLI
			 * blocks on the user's decision; the renderer shows an AI-styled confirm
			 * dialog and answers via `respondToAgentCompletionRequest`. `subject`
			 * carries the read-only task context shown in the dialog (overview lives
			 * on `subject.overview`).
			 */
			agentCompletionRequested: AgentCompletionRequest;
			/**
			 * Emitted when an agent runs `dev3 task move --status cancelled` — an
			 * agent cleaning up a task that should never have existed. The CLI blocks
			 * on the user's decision; the renderer shows the danger-styled cancel
			 * dialog (its own channel, so it can never be confused with the
			 * completion one) and answers via `respondToAgentCancellationRequest`.
			 */
			agentCancellationRequested: AgentCancellationRequest;
			/**
			 * Emitted when `dev3 task move --status todo` targets a task that needs a
			 * reset. Same danger dialog shape as cancellation, its own channel.
			 */
			agentResetRequested: AgentCancellationRequest;
			/**
			 * Emitted when an agent asks to set ANOTHER task running — either
			 * `dev3 task move --task <other> --status <active>` or
			 * `dev3 task create --scratch --run`. The CLI blocks on the user's
			 * decision; the renderer shows the launch dialog (task context + agent
			 * picker) and answers via `respondToAgentLaunchRequest`. `requesterSeq`
			 * names the asking task so the user can see who wants this.
			 */
			secretRequested: SecretRequest;
			secretRequestResolved: { requestId: string };
			agentLaunchRequested: AgentLaunchRequest;
			/**
			 * An agent-initiated request (`complete` or `launch`) got its answer.
			 * Both dialogs are broadcast to every connected client, so the first
			 * answer has to close the copies open on the other windows / remote
			 * browsers — they can no longer decide anything.
			 */
			agentRequestResolved: { requestId: string; kind: "complete" | "cancel" | "reset" | "launch"; taskId: string; projectId: string };
			/**
			 * Somebody took a launch dialog over, so its auto-approval is off. The
			 * dialog is broadcast to every client, and a copy on another window would
			 * otherwise keep counting down to a launch that can no longer happen.
			 */
			agentLaunchAutoApproveHeld: { requestId: string };
			/** Nobody touched the dialog, but its countdown stopped (null: every CLI waiting on it left) or started again (one joined). */
			agentLaunchCountdownChanged: { requestId: string; autoApproveAt: number | null };
			portsUpdated: { taskId: string; ports: PortInfo[] };
			/**
			 * Dev-server state for one task, pushed only when it changes. Feeds the
			 * dev control on the Kanban card, which is why it is a broadcast and not
			 * the per-task `getDevServerStatus` read the inspector uses.
			 */
			devServerUpdated: DevServerSummary;
			exposedPortsChanged: { taskId: string; ports: ExposedPort[] };
			/** Remote access came up, went down, or a retry changed the verdict. */
			remoteAccessStatusChanged: RemoteAccessStatus;
			resourceUsageUpdated: { taskId: string; usage: ResourceUsage };
			/**
			 * System-wide memory, sampled in the same resource-monitor tick as the
			 * per-task figures (so the dev3 subtotal and the system total are never
			 * from different moments). Throttled: only emitted when headroom moves
			 * meaningfully, the pressure/swapping signal changes, or the membership
			 * of either top list changes.
			 */
			systemMemoryUpdated: SystemMemorySnapshot;
			systemLoadUpdated: SystemLoadSnapshot;
			/**
			 * Fresh agent rate-limit data (Claude dump / Codex rollouts + monthly credits).
			 * Pushed by the rate-limit monitor whenever the parsed windows change.
			 */
			agentRateLimitsUpdated: AgentRateLimitsReport;
			updateDownloadProgress: { status: string; progress?: number };
			/** Unsent text changed on disk; `by` is the page that did it. */
			unsentTextChanged: { key: string; rev: number; value: unknown; by: string };
			/** Everything typed in this closed task is gone. */
			unsentTextForgotten: { owner: string };
			/** The host's restart gate changed: waiting for dev3 Agent work, restarting, or a deferred restart failed. */
			restartWaitChanged: RestartWaitState;
			/**
			 * Live `git clone` output for the Add Project modal — the last few
			 * stderr lines, terminal-style (`\r` rewrites collapsed). Correlated
			 * by the `progressId` the renderer passed to `cloneAndAddProject`.
			 */
			cloneProgress: { progressId: string; lines: string[] };
			/**
			 * Emitted when a column-agent launch fails. `movedTo` is the column the task
			 * was parked in as a fallback (built-in AI Review only); absent means the task
			 * stayed put, which is what a custom column does.
			 */
			columnAgentFailed: {
				taskId: string;
				projectId: string;
				column: ColumnAgentIdentity;
				error: string;
				movedTo?: TaskStatus;
				reason?: ColumnAgentFailureReason;
			};
			/**
			 * Background preparation failed. The task is reverted to todo, or with `reopenRefused` back to the
			 * finished column it was being reopened from.
			 */
			taskPreparationFailed: { taskId: string; projectId: string; taskTitle: string; error: string; reopenRefused?: true };
			/** Emitted after a global preference is saved. */
			globalSettingsUpdated: GlobalSettings;
			/** Emitted after the agent presets are saved, carrying the merged list.
			 *  Surfaces that hold a long-lived snapshot (boards, launch pickers) would
			 *  otherwise keep offering presets the user just renamed or deleted. */
			agentsUpdated: CodingAgent[];
			/**
			 * Navigate from an inbound `dev3://…` deep link while a window is already
			 * open: jump to a task, open a project board, or open the Create Task
			 * modal prefilled with `text`. Cold-start (no window) uses the
			 * consumePendingDeepLinkNav pull instead — see decisions/144.
			 */
			openDeepLink: DeepLinkNav;
			/** Automatic hibernation notification; the renderer owns localized copy. */
			taskAutoHibernated: { projectId: string; taskId: string };
			autoHibernateSuggestionChanged: { suggestion: AutoHibernateSuggestion | null };
			/**
			 * CLI-initiated in-app toast (`dev3 notify`). When `taskId`/`projectId`
			 * are present the toast is clickable and navigates to that task.
			 */
			/**
			 * A launch fell back to PATH because a custom executable saved before custom
			 * paths became strict no longer exists. Once per agent and path per host run.
			 */
			staleAgentPath: { agentId: string; agentName: string; path: string; command: string };
			/** agents.json was unreadable; see AgentsStoreNotice. Also served by getAgentsStoreNotice. */
			agentsStoreNotice: AgentsStoreNotice;
			/** The notice about many agents ending at once appeared, changed or was dealt with (null). */
			agentLossNotice: { notice: AgentLossNotice | null };
			cliToast: {
				taskId: string | null;
				projectId: string | null;
				message: string;
				/** Renderer translation key for `message`, which stays the English fallback. */
				messageKey?: CliToastMessageKey;
				/** Values for the `{placeholders}` of `messageKey`. */
				messageParams?: Record<string, string | number>;
				level: "info" | "success" | "error";
				/** Optional in-app toast lifetime in milliseconds; omitted uses the default. */
				durationMs?: number;
				/** Source-task context for the toast header (present when a task was resolved). */
				taskSeq?: number;
				taskTitle?: string;
				projectName?: string;
				/** A click opens the task as its board card, whatever its status or runtime says yet. */
				openAsCard?: true;
			};
			/**
			 * One agent typed a message into ANOTHER task's agent (`dev3 message` run
			 * inside a worktree). Its own channel, not `cliToast`, because the event has
			 * two identities: the toast states sender → receiver and clicks through to
			 * the receiver, whose terminal now holds the text. Sole emitter:
			 * `pushAgentMessage` in `src/bun/rpc-handlers/shared.ts`.
			 */
			/** A durable append completed; refresh the recipient project log, including failed attempts. */
			agentMessageLogChanged: { projectId: string };
			/**
			 * A notification row was appended to the global archive by THIS instance.
			 * No payload: the archive is one global stream, so there is nothing to
			 * scope the refresh to. Another instance's appends are not announced —
			 * that needs a filesystem watcher, which a read API does not.
			 */
			notificationLogChanged: Record<string, never>;
			agentMessage: {
				/** Receiving task — the click target, and the inbox that got the text. */
				taskId: string;
				projectId: string;
				toSeq: number;
				toTitle: string;
				/** Sending task's `seq` — also the reply address. */
				fromSeq: number;
				fromTitle?: string;
				/** Sending task's project, so the renderer can silence either side. */
				fromProjectId?: string;
				/** Sending task's id — the toast's way to the sender. Absent on a record queued before it existed. */
				fromTaskId?: string;
				/** Variant indices, so `#21-2` names the exact attempt on either side. */
				fromVariantIndex?: number;
				toVariantIndex?: number;
				/** One-line, length-clamped preview of what was sent. */
				preview: string;
			};
			/**
			 * A task was completed or cancelled with no approval dialog (`--force`
			 * self-completion, a raw socket move). Sole emitter: `pushAgentClosedTask`
			 * in `src/bun/rpc-handlers/shared.ts`.
			 */
			agentClosedTask: AgentClosedTaskPayload;
			/**
			 * Attention signal (`dev3 attention`, or a task newly entering User
			 * questions). Lights the red badge on the task card with a hoverable
			 * `reason`; `kind: "questions"` carries no reason, the renderer words it.
			 * `clear: true` (`dev3 attention --clear`) lowers the badge and drops
			 * every accumulated reason instead of adding one.
			 */
			/**
			 * `withdraw`: take back the one bell with this `reason` (with `kind: "questions"`, the questions share);
			 * `clear`: every bell on the task. `beforeMoveOf`: see `TerminalFocusAttentionPayload`.
			 */
			cliAttention: { taskId: string; reason: string; kind?: "questions"; beforeMoveOf?: string | null; clear?: boolean; withdraw?: boolean };
			/** A task's count of messages waiting behind an open agent prompt changed; 0 clears it. */
			heldAgentMessages: { taskId: string; count: number };
			/**
			 * CLI-shared images (`dev3 show-image`). Carries the task's shared images
			 * so the renderer can raise the attention badge and open the lightbox
			 * (auto-open only when already viewing the task). Sole emitter:
			 * `pushCliShowImage` in `src/bun/rpc-handlers/shared.ts`.
			 */
			cliShowImage: {
				taskId: string;
				projectId: string;
				images: SharedImage[];
				newCount: number;
				/** Kind of the new arrivals (`dev3 show-media`: "video", "audio", or "media" for a mix). Absent = images. */
				newKind?: "image" | "video" | "audio" | "model" | "media";
				taskSeq?: number;
				taskTitle?: string;
				projectName?: string;
			};
			/**
			 * CLI-shared HTML artifacts (`dev3 show-artifact`). Same delivery model as
			 * {@link cliShowImage} but for portable HTML bundles.
			 */
			cliShowArtifact: {
				taskId: string;
				projectId: string;
				artifacts: SharedArtifact[];
				newCount: number;
				/** The task's main agent is dev3 Agent, whose artifacts open as a popup by default. */
				dev3Agent: boolean;
				taskSeq?: number;
				taskTitle?: string;
				projectName?: string;
			};
			/** A Live Artifact store changed; the open viewer forwards it into the live page. */
			liveArtifactChange: {
				taskId: string;
				changes: LiveChange[];
			};
			/**
			 * Browser Web Notification request. Mirrors a native OS notification
			 * (`dev3 notify --desktop`, watched-task status/event banners) for clients
			 * running in remote/browser mode, where `Utils.showNotification` is a no-op.
			 * The desktop WKWebView ignores it (native already fired); browsers show a
			 * `new Notification(...)`, or fall back to an in-app toast when the
			 * Notification API is unavailable (insecure LAN context) or not granted.
			 */
			webNotification: {
				taskId: string;
				projectId: string;
				/** Notification heading, e.g. "#804 Fix bug". */
				title: string;
				/** Notification body, e.g. a message or "In Progress → Review". */
				body: string;
				/** Toast-fallback variant when the Notification API can't be used. */
				level: "info" | "success" | "error";
				/** Source-task context for the fallback toast header. */
				taskSeq?: number;
				taskTitle?: string;
				projectName?: string;
			};
			/**
			 * CI/checks + PR-review state for a task's associated PR, emitted by the
			 * background PR poller (`checkOpenPRsForPromotion`). Drives the CI and
			 * review badges on the task card. Passive status — NOT gated by Focus
			 * Mode (only the bell/notification raised alongside it is).
			 */
			taskPrStatus: {
				projectId: string;
				taskId: string;
				prNumber: number | null;
				prUrl: string | null;
				autoMergeEnabled?: boolean | null;
				ciStatus: PRCIStatus | null;
				reviewState: PRReviewState | null;
				reviewDecision?: PRReviewDecision | null;
				unresolvedCount: number | null;
				mergeState: PRMergeState | null;
				checks: PRCheckInfo[];
				prTitle: string | null;
				isDraft: boolean | null;
				authorLogin?: string | null;
				lastCommitAt?: string | null;
			};
			/** An automation changed (CRUD, a run fired, nextRunAt advanced) — refresh the Automations panel. */
			automationsUpdated: { projectId: string };
			/**
			 * Occurrences were missed while the app was offline (detected at scheduler
			 * startup). Surfaced as a toast — missed runs are never silently skipped.
			 */
			automationRunsMissed: { projectId: string; automationId: string; automationName: string; missedCount: number; caughtUp: boolean };
			/** A scheduled run did not start, on purpose. Sent once per cause; an earlier run that waits alerts on its own card instead. */
			automationRunBlocked: { projectId: string; automationId: string; automationName: string; block: import("./automations").AutomationBlock };
		};
	}>;
	webview: RPCSchema<{
		requests: Record<string, never>;
		messages: {
			openCreateTaskModal: {};
			openAddProjectModal: {};
			navigateToSettings: {};
			navigateToGaugeDemo: {};
			navigateToViewportLab: {};
			terminalSoftReset: {};
			terminalHardReset: {};
			zoomIn: {};
			zoomOut: {};
			zoomReset: {};
			osc52Clipboard: { taskId: string; text: string; len: number };
			qrTokenConsumed: {};
			showRemoteAccessQR: { qrDataUrl: string; accessUrl: string; tunnelState: string; tunnelBinaryInstalled: boolean; tunnelProvider: "cloudflare" | "custom" | "misconfigured"; tunnelFailureReason?: string | null; autoStartTunnel?: boolean; staticCodeActive?: boolean; signInLink?: string | null };
			/**
			 * Universal menu-action dispatch. The bun side fires this whenever the
			 * native menu emits an `application-menu-clicked` event whose action is
			 * routed to the renderer (most of them are). The renderer's `menuRouter`
			 * picks it up and dispatches into the relevant flow (modal, navigation,
			 * RPC call, state mutation) based on its `current` view/task/project.
			 *
			 * Bun-side side effects (open external URL, dialog, display-popup) do
			 * not go through this channel — they execute in `src/bun/index.ts`.
			 */
			menuAction: { action: string };
			/**
			 * Ask the renderer to show the quit-confirmation dialog. Fired from the
			 * bun `before-quit` gate when a quit was requested (Cmd+Q, menu Quit, or
			 * closing the last window) and the user hasn't opted out. The actual quit
			 * only happens after the renderer confirms via `quitApp`.
			 */
			showQuitDialog: {};
			/** Open the in-app About modal (replaces the native About message box). */
			showAbout: { version: string; buildChannel?: string };
			/** Open the Debug → Feature Flags inspector. */
			showFeatureFlags: {};
			/** Show or hide the Debug → Terminal Performance overlay. */
			toggleTerminalPerf: {};
			/**
			 * Result of a manual "Check for Updates" menu action, surfaced as a toast.
			 * `available` updates flow through `updateAvailable` instead (header plaque).
			 */
			updateCheckOutcome: { status: "none" | "error" | "dev"; version?: string; detail?: string };
		};
	}>;
};
