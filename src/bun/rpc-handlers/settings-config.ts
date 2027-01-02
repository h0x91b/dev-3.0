import type { GlobalCliSettingKey } from "../../shared/global-cli-settings";
import { normalizeSimplifiedInterface } from "../../shared/simplified-interface";
import { normalizeAutoHibernateMinutes, normalizeAutoHibernateConfirmMinutes } from "../../shared/auto-hibernate";
import { recordAutoHibernatePolicyChange } from "../task-activity";
import { noteInterfaceModeChange } from "../interface-onboarding";
import { chmodSync, existsSync, mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PATHS } from "../electrobun-platform";
import type { AgentCheckResult, AgentModelAvailability, BedrockProfile, CodingAgent, ConfigSourceEntry, Dev3RepoConfig, GitHubCliStatus, GlobalSettings, HarnessReadinessReport, Project, ProjectSettingsUpdate, RequirementCheckResult, RosettaWarningInfo, ShellAvailability, TmuxRestartImpact, TmuxServerNotice } from "../../shared/types";
import type { HarnessModelRef, HarnessThinkingLevel } from "../../shared/harness-conversation";
import type { ProviderChoice } from "../../shared/provider-subscriptions";
import { SHELL_FALLBACK_ORDER, type ShellFlavor, shellCandidatePaths } from "../../shared/posix-shell";
import { getUserShell, resolveUserShell, setShellPreference } from "../shell-env";
import * as data from "../data";
import { projectConfigDir } from "../project-config-dir";
import * as git from "../git";
import * as agents from "../agents";
import { resolveModelAvailability } from "../agent-available-models";
import { getAgentDirLiveModels } from "../agent-dir-live-models";
import { agentKey } from "../../shared/agent-adapters/registry";
import type { AgentLiveModels } from "../../shared/agent-live-models";
import * as github from "../github";
import * as updater from "../updater";
import * as rosetta from "../rosetta";
import { clearProjectFoldersCache } from "../project-folders";
import * as repoConfig from "../repo-config";
import * as pty from "../pty-server";
import { SESSION_OVERVIEW_FORMAT, tmux } from "../tmux";
import { tmuxRestartImpact } from "../tmux-restart-impact";
import { RESTORE_STAGGER_MS, restoreTaskSessions, tasksToRestore, type RestoreOutcome, type RestoreTarget } from "../tmux-restart-restore";
import { createTmuxServerNotice } from "../tmux-server-notice";
import { setTmuxBeigeTone, setTmuxPaneDimming, setTmuxPaneTitles, tmuxThemeFor, writeTmuxConfigs, type TmuxTheme } from "../tmux/config";
import { clampBeigeTone } from "../../shared/beige-palette";
import { loadSettings, readSettingsFileStrict, saveSettings } from "../settings";
import { collectLogRetentionUsage, pruneAllLogs } from "../log-retention";
import { isRetentionDayCount, isShorterRetention, resolveLogRetentionDays, storedLogRetention, type LogRetentionUsage, type LogRetentionValue } from "../../shared/log-retention";
import { resolveNeedsYouSoundToggles } from "../../shared/task-sound-statuses";
import { toggleFavorite } from "../../shared/favorites";
import { launchableExternalApps } from "../../shared/external-apps";
import { DEV3_HOME } from "../paths";
import { writeDev3SelfShim } from "../cli-self-install";
import { isFreshStartMode } from "../fresh-start";
import { spawn } from "../spawn";
import { getRuntimeVersions } from "../runtime-versions";
import { getCurrentUiTheme, setCurrentUiTheme } from "../theme-state";
import { getAllFeatureFlags, setFeatureFlags as cacheFeatureFlags } from "../feature-flags";
import { resolveAnalyticsDistinctId as resolveDistinctId, resolveGaIdentity } from "../analytics-identity";
import { collectTelemetryProfile } from "../telemetry-profile";
import { onWorkAvailable, takeWorkEvents } from "../work-events";
import { initWorkHistory } from "../work-history";
import { takeAttentionEvents } from "../attention-counts";
import { runBoardCopy } from "../board-copy";
import { ensureInProjectStorageDirs } from "../in-project-storage";
import { copyHomeDataIntoProject, copyProjectDataToHome } from "../project-storage-switch";
import { projectTasksFile, storesInProject } from "../../shared/project-storage";
import { withFileLock } from "../file-lock";
import { recordStorageSwitch } from "../project-storage-live";
import { commandIds, RESTART_TYPING_QUIET_MS, restartGate, restartWhenIdle } from "../restart-gate";
import { msUntilClientsQuiet, pagesHoldingDrafts } from "../focus-tracker";
import { DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK, isDev3Variant, parseDev3ConfigId, savedDev3Config } from "../../shared/dev3-agent";
import type { RestartChat, RestartCommands, RestartWaitState } from "../../shared/restart-wait";
import { dropQueuedAgentMessagePopups, extractConfigFromParams, getPushMessage, getSystemRequirements, log, resolveBinaryPath, setFocusMode } from "./shared";
import { pushRestoreSummary } from "./restore-summary";
import { binaryCandidatesOnPath, resolveGitPath, tmuxSearchPaths } from "./shared-pure";
import { agentBinaryPathOverride, brokenCustomPath, enforcedCustomBinaryPaths, isExecutableFile, staleCustomPath } from "../executable";
import { agentAlternativeInstallCommand, agentInstallCommand } from "../../shared/agent-install";
import { harnessReadinessFrom, settledStockDefault, withDev3Readiness } from "../harness-readiness";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { validateEnvMap } from "../../shared/env-text";
import { gitInstalled } from "../git-binary";
import { configureWindowsGit, windowsGit, workingSystemGit } from "../windows-git";
import { readFirstStart } from "../first-start";
import type { FirstStart } from "../../shared/first-start";
import { livesOnGitHub } from "../github-project";
import { GIT_MISSING_ERROR, GIT_WORKFLOW_NOT_A_REPO_ERROR, gitWorkflowSwitchBlocker, hasGitWorkflow, isTaskWorking, normalizeProjectName, PROJECT_NAME_MAX_LENGTH, repoConfigEnabled, STORAGE_TRACKED_CONFLICT_ERROR, storageSwitchBlocker } from "../../shared/types";

import { writeShellInit } from "../shell-init";
import { previewShellPrompt } from "../shell-prompt-preview";
import { ownHarnessOn } from "../../shared/own-harness";
import { applyOwnHarnessSetting, countHarnessTasks } from "../harness-visibility-switch";
import { withoutDev3Agent } from "../../shared/dev3-agent";

/** Reject malformed env maps at the RPC boundary — the UI validates too, but
 *  saves must not depend on the client being well-behaved. */
function assertValidEnvParam(env: unknown): void {
	const problems = validateEnvMap(env);
	if (problems.length > 0) throw new Error(`Invalid env config: ${problems.join("; ")}`);
}

/**
 * Writing a .dev3 file dev3 has been told to ignore would create a file the user
 * never sees applied. The UI hides these editors, so this is the RPC boundary
 * refusing a client that asked anyway.
 */
function assertRepoConfigEnabled(project: Project): void {
	if (repoConfigEnabled(project)) return;
	throw new Error("Repository dev3 configuration is disabled for this project — enable it in Project Settings to edit .dev3 config files.");
}

/** A rename must never be able to blank a project's name out of the board. */
function requireProjectName(raw: string): string {
	const name = normalizeProjectName(raw);
	if (!name) throw new Error(`Invalid project name: must be 1-${PROJECT_NAME_MAX_LENGTH} characters`);
	return name;
}

// `resolveOperationalProjectConfig` moved to ../repo-config (it depends only on
// resolveProjectConfig, so it belongs next to the config resolver and stays
// integration-testable without this module's heavy deps). Re-exported here so
// existing `./settings-config` importers keep working.
export { resolveOperationalProjectConfig } from "../repo-config";

/**
 * The task-scoped config the UI reads to decide what a task HAS — a dev server,
 * a setup script. It must use the same resolver a start uses
 * ({@link repoConfig.resolveOperationalProjectConfig}), or the header disagrees
 * with the machinery: a `devScript` set in the main checkout's gitignored
 * `.dev3/config.local.json` never reaches a worktree, so a worktree-only
 * resolution reports "no dev server" for a project that starts one fine.
 */
async function getResolvedProject(params: { projectId: string; taskId: string }): Promise<Project> {
	log.debug("→ getResolvedProject", { projectId: params.projectId, taskId: params.taskId });
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	const resolved = await repoConfig.resolveOperationalProjectConfig(project, task.worktreePath ?? undefined, {
		foreignCode: task.foreignCode,
	});
	log.debug("← getResolvedProject");
	return resolved;
}

async function getProjectConfigs(params: { projectId: string; worktreePath?: string }): Promise<{ repo: Dev3RepoConfig; local: Dev3RepoConfig }> {
	log.info("→ getProjectConfigs", { projectId: params.projectId, worktreePath: params.worktreePath });
	const project = await data.getProject(params.projectId);
	const configPath = await projectConfigDir(project, params.worktreePath);
	// Repo config off: the files are not read, so the editor gets nothing to show
	// or to save back. The UI replaces the Worktree tab with an explanation.
	if (!repoConfigEnabled(project)) {
		log.info("← getProjectConfigs (repo config ignored)");
		return { repo: {}, local: {} };
	}
	const repo = repoConfig.loadRepoConfigRaw(configPath);
	const local = repoConfig.loadLocalConfigRaw(configPath);
	log.info("← getProjectConfigs");
	return { repo, local };
}

async function getProjectConfigFiles(params: { projectId: string }): Promise<{ hasRepoConfig: boolean; hasLocalConfig: boolean }> {
	const project = await data.getProject(params.projectId);
	return {
		hasRepoConfig: repoConfig.hasRepoConfig(project.path),
		hasLocalConfig: repoConfig.hasLocalConfig(project.path),
	};
}

async function assertGitWorkflowSwitchAllowed(project: Project, next: boolean): Promise<void> {
	const blocker = gitWorkflowSwitchBlocker(project, await data.loadTasksUnfiltered(project));
	if (blocker?.reason === "virtual") throw new Error("Operations boards have no git workflow to switch on");
	if (blocker?.reason === "live-tasks") {
		throw new Error(`Finish ${blocker.count} running task(s) or move them back to To Do before switching the git workflow`);
	}
	if (next && !gitInstalled()) throw new Error(GIT_MISSING_ERROR);
	if (next && !(await git.isGitRepo(project.path))) {
		throw new Error(GIT_WORKFLOW_NOT_A_REPO_ERROR);
	}
}

async function hasTrackedInProjectData(projectPath: string): Promise<boolean> {
	if (!(await git.isGitRepo(projectPath))) return false;
	const proc = spawn(["git", "-C", projectPath, "ls-files", ".dev3/data", ".dev3/worktrees"], { stdout: "pipe", stderr: "pipe" });
	const out = await new Response(proc.stdout).text();
	await proc.exited;
	return out.trim().length > 0;
}

async function assertStorageSwitchAllowed(project: Project, next: "project" | "home"): Promise<void> {
	const blocker = storageSwitchBlocker(project, await data.loadTasksUnfiltered(project));
	if (blocker?.reason === "virtual") throw new Error("Operations boards have no project folder to keep data in");
	if (blocker?.reason === "live-tasks") {
		throw new Error(`Finish ${blocker.count} running task(s) before switching where dev3 keeps this project's data`);
	}
	if (next === "project" && (await hasTrackedInProjectData(project.path))) throw new Error(STORAGE_TRACKED_CONFLICT_ERROR);
}

/**
 * Copies the board across and records the new root while holding the tasks-file
 * locks at both locations, so no board write can land in the copy left behind.
 * Returns the `storageRoot` now stored.
 */
async function switchProjectStorage(project: Project, next: "project" | "home"): Promise<"project" | undefined> {
	await assertStorageSwitchAllowed(project, next);
	const storageRoot = next === "project" ? "project" as const : undefined;
	// The board file's lock is the one every task write takes.
	const [from, to] = [projectTasksFile(DEV3_HOME, project), projectTasksFile(DEV3_HOME, { ...project, storageRoot })];
	await Promise.all([from, to].map((file) => mkdir(dirname(file), { recursive: true })));
	// Sorted like moveTaskToProject's locks, so the two can never deadlock.
	const [first, second] = [from, to].sort();
	await withFileLock(first, () => withFileLock(second, async () => {
		if (next === "project") {
			await ensureInProjectStorageDirs(project.path);
			await copyHomeDataIntoProject(DEV3_HOME, project.path);
		}
		else await copyProjectDataToHome(DEV3_HOME, project.path);
		await data.updateProject(project.id, { storageRoot });
		recordStorageSwitch(project.id, storageRoot);
	}));
	return storageRoot;
}

/** Keep a just-added project's board and task dirs inside its folder. Throws when the folder cannot take them. */
export async function storeNewProjectInProject(project: Project): Promise<Project> {
	await switchProjectStorage(project, "project");
	return data.getProject(project.id);
}

async function updateProjectSettings(params: { projectId: string } & ProjectSettingsUpdate): Promise<Project> {
	log.info("→ updateProjectSettings", { projectId: params.projectId });
	assertValidEnvParam(params.env);
	const project = await data.getProject(params.projectId);
	if (params.gitWorkflow !== undefined && params.gitWorkflow !== hasGitWorkflow(project)) {
		await assertGitWorkflowSwitchAllowed(project, params.gitWorkflow);
	}
	const storageRoot = params.storageRoot !== undefined && params.storageRoot !== (storesInProject(project) ? "project" : "home")
		? { storageRoot: await switchProjectStorage(project, params.storageRoot) }
		: {};
	// A save may only reach a repo file while the project reads repo files both
	// before and after this request: a save that is itself switching them off must
	// not write one on its way out.
	const routeToFiles = project.kind !== "virtual"
		&& repoConfigEnabled(project)
		&& repoConfigEnabled({ useRepoConfig: params.useRepoConfig ?? project.useRepoConfig });
	// Fields a .dev3 file already owns are written back to that file — writing them
	// to projects.json would leave the file shadowing them on the very next read.
	const configUpdates = routeToFiles
		? await repoConfig.saveConfigToWinningLayer(project.path, extractConfigFromParams(params))
		: extractConfigFromParams(params);
	const updates = {
		...configUpdates,
		...storageRoot,
		...(params.useRepoConfig !== undefined ? { useRepoConfig: params.useRepoConfig } : {}),
		...(params.name !== undefined ? { name: requireProjectName(params.name) } : {}),
		...(params.githubAuthHost !== undefined ? { githubAuthHost: params.githubAuthHost } : {}),
		...(params.githubAuthLogin !== undefined ? { githubAuthLogin: params.githubAuthLogin } : {}),
		...(params.sensitive !== undefined ? { sensitive: params.sensitive } : {}),
		...(params.boardCopy !== undefined && project.kind !== "virtual" ? { boardCopy: params.boardCopy || undefined } : {}),
		...(params.boardCopyMessages !== undefined ? { boardCopyMessages: params.boardCopyMessages || undefined } : {}),
		...(params.autoAccountExclusions !== undefined
			? { autoAccountExclusions: normalizeAccountExclusions(params.autoAccountExclusions) }
			: {}),
		// Absent means on, so switching back on drops the key instead of storing true.
		...(params.gitWorkflow !== undefined ? { gitWorkflow: params.gitWorkflow ? undefined : false } : {}),
		// A blank prompt is how the UI clears the override: dropped from the
		// record so the global setting takes over again.
		...(params.reviewModePrompt !== undefined
			? { reviewModePrompt: params.reviewModePrompt.trim() ? params.reviewModePrompt : undefined }
			: {}),
		...(params.coordinatorPrompt !== undefined
			? { coordinatorPrompt: params.coordinatorPrompt.trim() ? params.coordinatorPrompt : undefined }
			: {}),
		...(params.artifactTemplate !== undefined
			? { artifactTemplate: params.artifactTemplate === "inherit" ? undefined : params.artifactTemplate }
			: {}),
		...(params.artifactTemplatePath !== undefined
			? { artifactTemplatePath: params.artifactTemplatePath.trim() || undefined }
			: {}),
	};
	const saved = await data.updateProject(params.projectId, updates);
	clearProjectFoldersCache(saved.id);
	// Return the RESOLVED project: the caller renders what will actually run,
	// not a raw record a config file may override.
	const updated = saved.kind === "virtual" ? saved : await repoConfig.resolveProjectConfig(saved);
	getPushMessage()?.("projectUpdated", { project: updated });
	if (params.boardCopy === true) void runBoardCopy(saved.id);
	log.info("← updateProjectSettings done");
	return updated;
}

async function prepareCustomArtifactTemplate(params: { path?: string; seed?: boolean }): Promise<{ path: string; exists: boolean; seeded: boolean }> {
	const { customArtifactTemplateDir, seedCustomArtifactTemplate } = await import("../artifact-template");
	const path = customArtifactTemplateDir(params.path);
	const seeded = params.seed ? seedCustomArtifactTemplate(path).seeded : false;
	return { path, exists: existsSync(path), seeded };
}

async function saveRepoConfig(params: { projectId: string; worktreePath?: string; autoCommit?: boolean } & Dev3RepoConfig): Promise<void> {
	log.info("→ saveRepoConfig", { projectId: params.projectId, worktreePath: params.worktreePath, autoCommit: params.autoCommit });
	assertValidEnvParam(params.env);
	const project = await data.getProject(params.projectId);
	assertRepoConfigEnabled(project);
	const configPath = await projectConfigDir(project, params.worktreePath);
	const config = extractConfigFromParams(params) as Dev3RepoConfig;
	await repoConfig.saveRepoConfig(configPath, config);
	clearProjectFoldersCache(project.id);
	if (params.autoCommit && params.worktreePath) {
		try {
			const proc = spawn(["git", "-C", configPath, "add", ".dev3/config.json"]);
			const addCode = await proc.exited;
			if (addCode !== 0) throw new Error(`git add exited with code ${addCode}`);
			const commitProc = spawn(["git", "-C", configPath, "commit", "-m", "chore: update dev3 config"]);
			const commitCode = await commitProc.exited;
			if (commitCode !== 0) throw new Error(`git commit exited with code ${commitCode}`);
			log.info("Auto-committed .dev3/config.json", { worktreePath: configPath });
		} catch (err) {
			log.warn("Auto-commit failed (non-fatal)", { error: String(err) });
		}
	}
	log.info("← saveRepoConfig done");
}

async function saveLocalConfig(params: { projectId: string; worktreePath?: string } & Dev3RepoConfig): Promise<void> {
	log.info("→ saveLocalConfig", { projectId: params.projectId, worktreePath: params.worktreePath });
	assertValidEnvParam(params.env);
	const project = await data.getProject(params.projectId);
	assertRepoConfigEnabled(project);
	const configPath = await projectConfigDir(project, params.worktreePath);
	const config = extractConfigFromParams(params) as Dev3RepoConfig;
	await repoConfig.saveRepoLocalConfig(configPath, config);
	clearProjectFoldersCache(project.id);
	log.info("← saveLocalConfig done");
}

async function getRepoConfigSources(params: { projectId: string; worktreePath?: string }): Promise<ConfigSourceEntry[]> {
	log.info("→ getRepoConfigSources", { projectId: params.projectId, worktreePath: params.worktreePath });
	const project = await data.getProject(params.projectId);
	const configPath = await projectConfigDir(project, params.worktreePath);
	// No file is read, so no field can be attributed to one.
	const sources = repoConfigEnabled(project) ? await repoConfig.getConfigSources(configPath) : [];
	log.info("← getRepoConfigSources", { count: sources.length });
	return sources;
}

async function getGlobalSettings(): Promise<GlobalSettings> {
	log.debug("→ getGlobalSettings");
	const settings = await settleStockDefaultAgent();
	log.debug("← getGlobalSettings", { settings });
	return settings;
}

async function getWindowsGit() {
	if (process.platform !== "win32") return null;
	return serializeSettingsWrite(async () => {
		await configureWindowsGit(await loadSettings());
		const git = windowsGit();
		return { source: git?.source ?? null, path: git?.path ?? null };
	});
}

async function getGitHubCliStatus(): Promise<GitHubCliStatus> {
	log.info("→ getGitHubCliStatus");
	const status = await github.getGitHubCliStatus();
	log.info("← getGitHubCliStatus", {
		authStatus: status.authStatus,
		accountCount: status.accounts.length,
		binaryPath: status.binaryPath,
	});
	return status;
}

/**
 * Which shells this machine has and which one dev3 runs, so the Settings screen
 * can say "zsh is not installed here — using bash" instead of leaving the user
 * with a chosen shell that silently never starts.
 */
function getShellAvailability(): ShellAvailability {
	const installed: Partial<Record<ShellFlavor, string>> = {};
	if (process.platform !== "win32") {
		for (const flavor of SHELL_FALLBACK_ORDER) {
			const found = shellCandidatePaths(flavor).find((path) => isExecutableFile(path));
			if (found) installed[flavor] = found;
		}
	}
	const availability: ShellAvailability = {
		resolved: process.platform === "win32" ? null : resolveUserShell(),
		installed,
	};
	log.info("← getShellAvailability", { resolved: availability.resolved?.path, installed });
	return availability;
}

/**
 * Rewrite the tmux configs and source them into every live server, so a setting
 * the config embeds takes effect without restarting the app.
 *
 * `refreshShell` additionally updates `$SHELL`: it is what the native backend
 * launches (`defaultNativeShellLaunchSpec`) and `default-shell` in the tmux
 * config is what a pane the user splits off inherits. Both are frozen at boot,
 * so without this the picker only takes effect after a restart while Settings
 * already reports the new shell.
 *
 * The theme is re-applied, not chosen: sourcing the config into a live server
 * goes through `applyTmuxTheme`, which also pins the active themed config path.
 */
async function applyTmuxConfigChange(
	theme: TmuxTheme,
	options: { refreshShell: boolean; dimInactivePanes: boolean; dimChanged: boolean; paneTitles: boolean; titlesChanged: boolean },
): Promise<void> {
	try {
		if (options.refreshShell) process.env.SHELL = getUserShell();
		setTmuxPaneDimming(options.dimInactivePanes);
		setTmuxPaneTitles(options.paneTitles);
		writeTmuxConfigs();
		// Only a real toggle overrides the server-wide choice; a shell change must
		// not undo a dimming or title choice another dev3 instance made since.
		await pty.applyTmuxTheme(theme, {
			...(options.dimChanged ? { paneDimming: options.dimInactivePanes } : {}),
			...(options.titlesChanged ? { paneTitles: options.paneTitles } : {}),
		});
	} catch (err) {
		log.warn("Failed to push the settings change into tmux (non-fatal)", { error: String(err) });
	}
}

/**
 * `saveGlobalSettings` and `setLogRetention` both load, change and write the whole
 * file; run one at a time, a stale load cannot write an old retention back after a prune.
 */
let settingsWriteQueue: Promise<unknown> = Promise.resolve();
function serializeSettingsWrite<T>(run: () => Promise<T>): Promise<T> {
	const result = settingsWriteQueue.then(run, run);
	settingsWriteQueue = result.catch(() => {});
	return result;
}

/**
 * `openInApp` launches these by id, so only launchable entries reach the file. Dropped, not refused:
 * every renderer save sends its whole snapshot, and a half-filled row must not fail an unrelated toggle.
 */
function externalAppsToStore(apps: unknown): GlobalSettings["externalApps"] {
	const kept = launchableExternalApps(apps);
	const sent = Array.isArray(apps) ? apps.length : 0;
	if (kept.length < sent) log.warn("saveGlobalSettings: dropped external apps that cannot be launched", { sent, kept: kept.length });
	return kept.length > 0 ? kept : undefined;
}

function saveGlobalSettings(params: GlobalSettings): Promise<void> {
	return serializeSettingsWrite(() => saveGlobalSettingsNow(params));
}

async function saveGlobalSettingsNow(params: GlobalSettings): Promise<void> {
	if (params.autoHibernateMinutes !== undefined && params.autoHibernateMinutes !== 0
		&& normalizeAutoHibernateMinutes(params.autoHibernateMinutes) === 0) {
		throw new Error("Hibernation suggestions must be off or a whole number of minutes from 1 to 43200.");
	}
	if (params.autoHibernateConfirmMinutes !== undefined && (typeof params.autoHibernateConfirmMinutes !== "number"
		|| !Number.isInteger(params.autoHibernateConfirmMinutes) || params.autoHibernateConfirmMinutes < 1
		|| params.autoHibernateConfirmMinutes > 43_200)) {
		throw new Error("Hibernation confirmation must be a whole number of minutes from 1 to 43200.");
	}
	log.info("→ saveGlobalSettings", { params });
	// Terminals launched after this point must use the newly chosen shell; the
	// resolver caches for an hour, so it has to be told.
	setShellPreference(params.terminalShell);
	// Before the Focus Mode gate below, which may flush the queue in this same save.
	if (params.agentMessageToasts === false) dropQueuedAgentMessagePopups();
	// A JSON-RPC patch may omit optional `focusMode`; preserve the live gate in
	// that case instead of accidentally releasing queued agent notifications while
	// the user changes an unrelated setting.
	if (Object.prototype.hasOwnProperty.call(params, "focusMode")) {
		setFocusMode(params.focusMode === true);
	}
	// The renderer sends its whole snapshot, taken when it loaded. Anything the host
	// owns and the renderer never edits must survive that: the analytics identity was
	// minted after the snapshot was taken, so trusting the payload erased it on every
	// settings change and the install got a new id on every launch.
	const stored = await loadSettings();
	if (normalizeAutoHibernateMinutes(stored.autoHibernateMinutes) !== normalizeAutoHibernateMinutes(params.autoHibernateMinutes)
		|| normalizeAutoHibernateConfirmMinutes(stored.autoHibernateConfirmMinutes) !== normalizeAutoHibernateConfirmMinutes(params.autoHibernateConfirmMinutes)) {
		recordAutoHibernatePolicyChange();
	}
	const next: GlobalSettings = {
		...params,
		windowsGit: params.windowsGit ?? stored.windowsGit,
		...normalizeSimplifiedInterface({
			...params,
			simplifiedMode: params.simplifiedMode ?? stored.simplifiedMode,
			personalHiddenControls: params.personalHiddenControls ?? stored.personalHiddenControls,
		}),
		externalApps: externalAppsToStore(params.externalApps),
		simplifiedModeSource: stored.simplifiedModeSource,
		defaultAgentStock: stored.defaultAgentStock && sameDefaultAgent(stored, params) ? true : undefined,
		firstStartSkipped: stored.firstStartSkipped,
		// Only their own writers change them: a window's older snapshot must not move who pays for new launches.
		defaultLaunchAccountId: stored.defaultLaunchAccountId,
		dev3ProviderAccounts: stored.dev3ProviderAccounts,
		dev3DefaultModel: stored.dev3DefaultModel,
		analyticsDistinctId: stored.analyticsDistinctId ?? params.analyticsDistinctId,
		// The payload's own toggles win; a snapshot from before the split carries only the
		// legacy key, so the stored toggles stand in for it rather than being reseeded.
		...resolveNeedsYouSoundToggles({
			playSoundOnTaskQuestions: stored.playSoundOnTaskQuestions,
			playSoundOnTaskReview: stored.playSoundOnTaskReview,
			...params,
		}),
		// Written only by the account surfaces' Auto controls, after the snapshot was taken.
		autoAccountDefault: stored.autoAccountDefault,
		autoAccountExclusions: stored.autoAccountExclusions,
		// Only for the push below: `saveSettings` keeps the file's own value whatever this says.
		logRetentionDays: stored.logRetentionDays,
		// Written only by setTmuxTheme (the Beige sliders), after the snapshot was taken.
		beigeDepth: stored.beigeDepth,
		beigeWarmth: stored.beigeWarmth,
		// A payload without a choice (a partial patch, a snapshot older than the switch) must not
		// change it: that would hide every harness task, or undo an opt-out.
		experimentalOwnHarness: typeof params.experimentalOwnHarness === "boolean"
			? params.experimentalOwnHarness
			: stored.experimentalOwnHarness,
		codexChatWithPermissionHooks: typeof params.codexChatWithPermissionHooks === "boolean"
			? params.codexChatWithPermissionHooks
			: stored.codexChatWithPermissionHooks,
		// Same reason: a page older than the switch must not put the app back on the network.
		localNetworkAccess: typeof params.localNetworkAccess === "boolean"
			? params.localNetworkAccess
			: stored.localNetworkAccess,
	};
	await saveSettings(next);
	if (stored.windowsGit !== next.windowsGit) await configureWindowsGit(next);
	if (next.telemetryDisabled) {
		takeWorkEvents();
		initWorkHistory();
	}
	await applyOwnHarnessSetting(ownHarnessOn(next), getPushMessage());
	await noteInterfaceModeChange(stored.simplifiedMode === true, next.simplifiedMode === true, stored.simplifiedModeSource === "fresh");
	// Turning the artifact popup off after a freeze recovery turned it on is the
	// user overruling us; the recovery stands down for good rather than switching
	// it back on at the next freeze. See artifact-freeze-recovery.ts.
	if (stored.openArtifactsInPopup !== next.openArtifactsInPopup) {
		const { noteArtifactPopupPreference } = await import("../artifact-freeze-recovery");
		noteArtifactPopupPreference(next.openArtifactsInPopup);
	}
	// Start or stop the freeze collector with the switch, not at the next launch:
	// a diagnostic you turn on while the app misbehaves is worth nothing tomorrow,
	// and turning it off must stop collection now.
	if ((stored.freezeDiagnosticsEnabled === true) !== (next.freezeDiagnosticsEnabled === true)) {
		try {
			const { applyFreezeDiagnosticsSetting } = await import("../freeze-diagnostics");
			applyFreezeDiagnosticsSetting(next.freezeDiagnosticsEnabled === true);
		} catch (err) {
			log.warn("Failed to apply the freeze-diagnostics toggle (non-fatal)", { error: String(err) });
		}
	}
	// `resolvedTheme` may be absent (nothing has called setTmuxTheme yet); the
	// live in-memory theme is the fallback, never a hardcoded "dark" — that would
	// flip a light-theme user's terminals on an unrelated shell change.
	// Shell panes source the prompt style at start, so a new style only needs the
	// init files rewritten — no tmux reload.
	if (
		process.platform !== "win32" &&
		(stored.shellPrompt !== next.shellPrompt || stored.shellPromptCustom !== next.shellPromptCustom)
	) {
		try {
			writeShellInit(next);
		} catch (err) {
			log.warn("Failed to write the shell prompt style (non-fatal)", { error: String(err) });
		}
	}
	const shellChanged = stored.terminalShell !== next.terminalShell;
	const dimChanged = (stored.dimInactivePanes !== false) !== (next.dimInactivePanes !== false);
	const titlesChanged = (stored.paneTitles === true) !== (next.paneTitles === true);
	if (process.platform !== "win32" && (shellChanged || dimChanged || titlesChanged)) {
		await applyTmuxConfigChange(tmuxThemeFor(next.theme, next.resolvedTheme ?? getCurrentUiTheme()), {
			refreshShell: shellChanged,
			dimInactivePanes: next.dimInactivePanes !== false,
			dimChanged,
			paneTitles: next.paneTitles === true,
			titlesChanged,
		});
	}
	getPushMessage()?.("globalSettingsUpdated", next);
	if ((stored.localNetworkAccess !== false) !== (next.localNetworkAccess !== false)) {
		const { applyLocalNetworkAccess } = await import("../remote-access-server");
		// The rebind cuts every browser connection, so this save's own answer leaves first.
		setTimeout(() => {
			applyLocalNetworkAccess().catch((err) => log.error("Failed to apply local network access", { error: String(err) }));
		}, 250);
	}
	log.info("← saveGlobalSettings done");
}

/** One `dev3 settings set`: queued with the Settings screen's saves and pushed, so an open Settings screen follows. */
export function setGlobalCliSetting(key: GlobalCliSettingKey, value: boolean): Promise<{ previous: boolean; value: boolean }> {
	return serializeSettingsWrite(async () => {
		// A corrupt settings.json loads as defaults; saving those would erase it.
		if (!readSettingsFileStrict()) throw new Error("settings.json is unreadable; not overwriting it");
		const stored = await loadSettings();
		const previous = stored[key] === true;
		if (previous !== value) {
			const next: GlobalSettings = { ...stored, [key]: value };
			await saveSettings(next);
			getPushMessage()?.("globalSettingsUpdated", next);
		}
		return { previous, value };
	});
}

async function allProjectsForLogs(): Promise<Project[]> {
	return [...await data.loadProjects(), ...await data.loadVirtualProjects()];
}

/** What the logs occupy per day, and what `retentionDays` would delete, by the host's clock. */
async function getLogRetentionUsage(params?: { retentionDays?: number }): Promise<LogRetentionUsage> {
	const retentionDays = params?.retentionDays;
	if (retentionDays !== undefined && !isRetentionDayCount(retentionDays)) throw new Error(`Invalid log retention: ${String(retentionDays)}`);
	return collectLogRetentionUsage(await allProjectsForLogs(), retentionDays);
}

type LogRetentionRequest = { value: LogRetentionValue; expectedCurrent: LogRetentionValue };

/**
 * Change the log retention; a shorter one deletes the older days of every log at once.
 * `expectedCurrent` is the value the caller saw: if the file holds another one, nothing is written.
 */
function setLogRetention(params: LogRetentionRequest): Promise<GlobalSettings> {
	return serializeSettingsWrite(() => setLogRetentionNow(params));
}

async function setLogRetentionNow(params: LogRetentionRequest): Promise<GlobalSettings> {
	const { value, expectedCurrent } = params;
	for (const field of [value, expectedCurrent]) {
		if (field !== "forever" && !isRetentionDayCount(field)) throw new Error(`Invalid log retention: ${String(field)}`);
	}
	// A corrupt settings.json loads as defaults; saving those would erase it.
	if (!readSettingsFileStrict()) throw new Error("settings.json is unreadable; not overwriting it");
	const stored = await loadSettings();
	const next: GlobalSettings = { ...stored, logRetentionDays: storedLogRetention(value) };
	await saveSettings(next, { value, expectedCurrent });
	const retentionAfter = resolveLogRetentionDays(next);
	if (isShorterRetention(resolveLogRetentionDays({ logRetentionDays: expectedCurrent }), retentionAfter)) {
		try {
			pruneAllLogs(await allProjectsForLogs(), retentionAfter);
		} catch (err) {
			log.warn("Failed to prune the logs after lowering the retention (non-fatal)", { error: String(err) });
		}
	}
	getPushMessage()?.("globalSettingsUpdated", next);
	return next;
}

/** Add or remove an (agentId, configId) pair in the global favorites list,
 *  applying the cap + LFU-then-LRU eviction server-side (single source of truth),
 *  then persist. Returns the updated settings so the renderer can sync. */
async function toggleFavoriteAgent(params: { agentId: string; configId: string; harnessThinkingLevel?: HarnessThinkingLevel | null; account?: string | null }): Promise<GlobalSettings> {
	log.info("→ toggleFavoriteAgent", { agentId: params.agentId, configId: params.configId, effort: params.harnessThinkingLevel ?? null });
	const settings = await loadSettings();
	const favorites = toggleFavorite(settings.favorites ?? [], params.agentId, params.configId, Date.now(), params.harnessThinkingLevel, params.account);
	const next: GlobalSettings = { ...settings, favorites };
	await saveSettings(next);
	// Every other surface keeps its own copy of the settings — the Settings
	// screen's star would otherwise never reach the launch dialog's favorites.
	getPushMessage()?.("globalSettingsUpdated", next);
	log.info("← toggleFavoriteAgent", { count: favorites.length });
	return next;
}

/**
 * Link this build's CLI to the frozen `~/.dev3.0/bin/dev3`, and arm a sibling
 * `dev3-self` aimed at THIS instance.
 *
 * The two halves answer different questions. `bin/dev3` decides which BINARY
 * every shell and every agent hook runs — unchanged behavior, and it must stay
 * instance-neutral. `dev3-self` decides which INSTANCE a human's shell reaches:
 * a dev build booted by this task's devScript owns its own dev-server, and a
 * freshly built CLI talking to the installed app is why new flags look broken.
 * See `writeDev3SelfShim` for why arming the second name — never `bin/dev3` —
 * is what keeps agent hooks out of a guest instance.
 *
 * DELIBERATELY NOT gated by `managedCliWriteAllowed`. That guard stops a build
 * from claiming the shared CLI behind the user's back; this handler runs only
 * because they pressed "Install dev3 CLI" in Settings, which is the whole point
 * of the button on a dev build. It is the in-app twin of the
 * `DEV3_INSTALL_MANAGED_CLI=1` env opt-in.
 */
async function installDev3Cli(): Promise<{ installedFrom: string; selfShimPath: string; selfInstance: string }> {
	log.info("→ installDev3Cli");
	const cliBinDir = `${DEV3_HOME}/bin`;
	const cliDest = `${cliBinDir}/dev3`;
	const prodCli = join(PATHS.VIEWS_FOLDER, "..", "cli", "dev3");
	const devCli = join(import.meta.dir, "..", "cli", "dev3");
	const source = existsSync(prodCli) ? prodCli : devCli;
	if (!existsSync(source)) throw new Error(`CLI binary not found: ${source}`);
	mkdirSync(cliBinDir, { recursive: true });
	try { unlinkSync(cliDest); } catch {}
	symlinkSync(source, cliDest);
	chmodSync(cliDest, 0o755);
	// DEV3_TASK_ID is set only when this app instance was itself launched from a
	// task (a devScript dev build, or `dev3 remote` from an agent pane) — exactly
	// the "guest" case worth aiming at. The primary app arms `primary`, which is
	// honest and idempotent rather than a file that quietly means something else.
	const shim = writeDev3SelfShim(DEV3_HOME, source, process.env.DEV3_TASK_ID || null);
	log.info("← installDev3Cli", { from: source, to: cliDest, shim: shim.path, selector: shim.selector });
	return { installedFrom: source, selfShimPath: shim.path, selfInstance: shim.selector };
}

async function getAgents(): Promise<CodingAgent[]> {
	log.info("→ getAgents");
	const all = await agents.getRendererAgents();
	log.info(`← getAgents: ${all.length} agent(s)`);
	return all;
}

async function getAgentsStoreNotice() {
	return agents.getAgentsStoreNotice();
}

async function addAgentAwsProfile(params: { agentId: string; profile: BedrockProfile }): Promise<{ name: string }> {
	const name = await (await import("../agent-aws-profiles")).addAgentAwsProfile(params.agentId, params.profile);
	getPushMessage()?.("agentsUpdated", await agents.getRendererAgents());
	return { name };
}

async function saveAgents(params: { agents: CodingAgent[] }): Promise<void> {
	log.info("→ saveAgents", { count: params.agents.length });
	// The renderer lists the virtual dev3 agent; it is never a stored preset.
	await agents.saveAllAgents(withoutDev3Agent(params.agents));
	// The merged list, not what the caller sent: built-in presets and user
	// overrides only exist merged, and every listener renders that view.
	getPushMessage()?.("agentsUpdated", await agents.getRendererAgents());
	log.info("← saveAgents done");
}

async function getAgentAvailableModels(params: {
	agentId: string;
	accountId?: string | null;
	refresh?: boolean;
}): Promise<AgentModelAvailability> {
	const all = await agents.getAllAgents();
	const agent = all.find((a) => a.id === params.agentId);
	if (!agent) return { status: "unknown" };
	return resolveModelAvailability(agent, { accountId: params.accountId, refresh: params.refresh });
}

async function getAgentLiveModels(params: {
	agentId: string;
	accountId?: string | null;
	refresh?: boolean;
}): Promise<AgentLiveModels> {
	const all = await agents.getAllAgents();
	const agent = all.find((a) => a.id === params.agentId);
	const kind = agent ? agentKey(agent.baseCommand, agent.agentFamily) : null;
	if (kind !== "omp" && kind !== "pi") return { status: "unknown" };
	return getAgentDirLiveModels(kind, params.accountId, { refresh: params.refresh });
}

async function checkForUpdate(): Promise<{ updateAvailable: boolean; version: string; error?: string }> {
	log.info("-> checkForUpdate");
	const settings = await loadSettings();
	const result = await updater.checkForUpdateWithChannel(settings.updateChannel);
	log.info("<- checkForUpdate", { ...result });
	return result;
}

/** True in the `dev3 remote` server, where the bundle-swap updater does not exist. */
function isHeadless(): boolean {
	return process.env.DEV3_HEADLESS === "1";
}

async function downloadUpdate(): Promise<{ ok: boolean; error?: string }> {
	log.info("-> downloadUpdate");
	const settings = await loadSettings();
	// Headless has no bundle to download: the update is a brew upgrade or a CLI
	// tarball, and "download" means pre-fetching it while the server keeps serving.
	if (isHeadless()) {
		const { buildPlan, stageUpdate } = await import("../self-update");
		const { plan } = await buildPlan(settings.updateChannel);
		if (plan.kind === "refused") return { ok: false, error: plan.reason };
		if (plan.kind === "up-to-date") return { ok: true };
		getPushMessage()?.("updateDownloadProgress", { status: "downloading", progress: 0 });
		const staged = await stageUpdate(plan);
		getPushMessage()?.("updateDownloadProgress", { status: staged.ok ? "complete" : "error", progress: 100 });
		return staged.ok ? { ok: true } : { ok: false, error: staged.error };
	}
	const result = await updater.downloadUpdateForChannel(
		settings.updateChannel,
		(status, progress) => {
			getPushMessage()?.("updateDownloadProgress", { status, progress });
		},
	);
	log.info("<- downloadUpdate", result);
	return { ok: result.ok, error: result.error };
}

async function applyUpdate(params?: { automatic?: boolean; discardDrafts?: boolean; cutCommands?: unknown } | void): Promise<{ restarting: boolean; message?: string; waiting?: number; commands?: number; drafts?: number }> {
	const automatic = !!(params && params.automatic);
	// Only a person can agree to lose drafts: the countdown never carries it.
	const discardDrafts = !automatic && !!(params && params.discardDrafts);
	const cutCommands = automatic ? undefined : commandIds(params?.cutCommands);
	log.info("-> applyUpdate", { automatic, discardDrafts, cutCommands: cutCommands?.length });
	// Never while a dev3 Agent works, someone types or a chat holds unsent input (restart-gate.ts).
	const outcome = await restartWhenIdle(automatic ? "update-auto" : "update", performUpdateRestart, restartGate, { discardDrafts, cutCommands });
	if ("waiting" in outcome) return { restarting: false, waiting: outcome.waiting, commands: outcome.commands, drafts: outcome.drafts };
	return outcome.result;
}

/** The physical restart into the downloaded update. Throws, as the Restart button reports a failure. */
async function performUpdateRestart(): Promise<{ restarting: boolean; message?: string }> {
	if (isHeadless()) {
		const settings = await loadSettings();
		const { runSelfUpdate } = await import("../self-update");
		const outcome = await runSelfUpdate({ channel: settings.updateChannel, restart: true });
		// Throwing is how the renderer's Restart button reports a failure (it toasts
		// the message), and a refusal IS a failure from the button's point of view.
		if (!outcome.ok) throw new Error(outcome.message);
		// A SUCCESS THAT IS NOT A RESTART STILL HAS TO BE REPORTED. An interactive
		// `dev3 remote --no-detach` has no supervisor, so the update is installed and the
		// process stays alive — resolving silently left the button spinning "Restarting…"
		// with the sentence explaining the manual restart going nowhere.
		return { restarting: outcome.restarting, message: outcome.message };
	}
	try {
		await updater.applyUpdate();
	} catch (err) {
		// A click-time download may have left a progress indicator behind.
		getPushMessage()?.("updateDownloadProgress", { status: "idle" });
		throw err;
	}
	return { restarting: true };
}

/** The background commands that would end with dev3 now. */
async function getRestartCommands(): Promise<RestartCommands> {
	const { restartCommands } = await import("./harness-conversation");
	return restartCommands();
}

function getRestartWait(): RestartWaitState {
	return restartGate.state();
}

/** `clientId`: the page that agreed, from a window or a remote tab (untrusted); it only marks whose click this was. */
function discardDraftsAndRestart(params?: { clientId?: unknown } | void): { agreed: boolean } {
	const by = params && typeof params.clientId === "string" && params.clientId.length <= 64 ? params.clientId : null;
	return { agreed: restartGate.discardDrafts(by) };
}

function cancelPendingRestart(): { cancelled: boolean } {
	return { cancelled: restartGate.cancel() };
}

onWorkAvailable(() => getPushMessage()?.("workEventsAvailable", {}));

// Every window follows the gate: the update chip says what the restart waits for, and a failed one is shown.
restartGate.subscribe((state) => getPushMessage()?.("restartWaitChanged", state));
// A restart that waited, or that nobody clicked for, also waits until no window or remote tab has typed for 30 s,
// and then until no window or tab holds unsent dev3 Agent chat input.
restartGate.setProbes({
	untilQuiet: (now, since, by) => msUntilClientsQuiet(RESTART_TYPING_QUIET_MS, now, since, by),
	draftsHeld: (now, consent) => pagesHoldingDrafts(now, consent),
});

/**
 * What the update popover needs to warn before restarting: whether this is a
 * headless box at all, whether the app is being reached remotely, and how many
 * tasks are mid-flight right now.
 *
 * The task count is a WARNING, not a gate because this is an explicit manual
 * action. It counts terminal agents only: dev3 Agent work IS a gate (restart-gate.ts), named in `chats`. Helper restarts preserve detached tmux agents, but a process supervisor
 * may terminate them, so the warning states that risk while leaving the choice live.
 *
 * `remoteActive` IS a gate, but only over the unattended countdown: nobody in a
 * browser can see a timer running on the desktop, so it must not fire under them.
 * The manual restart stays available in every state.
 */
async function getUpdateRestartContext(): Promise<{ headless: boolean; remoteActive: boolean; workingTasks: number; chats: RestartChat[] }> {
	const headless = isHeadless();
	const { isRemoteAccessActive } = await import("../remote-access-server");
	const remoteActive = isRemoteAccessActive();
	return { headless, remoteActive, workingTasks: await workingTerminalAgents(), chats: restartGate.agentsAtWork() };
}

/** Terminal agents at work in every project. dev3 Agent work is counted by the restart gate, never here. `besidesStarts`: leave out tasks still being prepared. */
export async function workingTerminalAgents({ besidesStarts = false } = {}): Promise<number> {
	let working = 0;
	try {
		const projects = [...await data.loadProjects(), ...await data.loadVirtualProjects()];
		for (const project of projects) {
			const tasks = await data.loadTasks(project);
			// A primary chat owns its task's status, so that task is not a terminal agent at work either.
			working += tasks.filter((task) => isTaskWorking(task) && !(besidesStarts && task.preparing) && !isDev3Variant(task) && !task.primaryChatId).length;
		}
	} catch (err) {
		log.warn("Could not count working terminal agents", { error: String(err) });
	}
	return working;
}

async function saveLastRoute({ route }: { route: string }): Promise<void> {
	log.info("-> saveLastRoute");
	// Fresh-start (dev) mode must not persist the route — it would clobber the
	// shared ~/.dev3.0/last-route.json that the real install restores from.
	if (isFreshStartMode()) return;
	await data.saveLastRoute(route);
}

async function getLastRoute(): Promise<{ route: string | null }> {
	log.info("-> getLastRoute");
	// In fresh-start (dev) mode always land on the dashboard — ignore any saved route.
	if (isFreshStartMode()) return { route: null };
	const route = await data.loadLastRoute();
	return { route };
}

async function getAppVersion(): Promise<{ version: string; channel: string; buildChannel: string }> {
	log.info("-> getAppVersion");
	const local = await updater.getLocalVersion();
	const settings = await loadSettings();
	const result = {
		version: local.version,
		channel: settings.updateChannel,
		buildChannel: local.channel,
	};
	log.info("<- getAppVersion", result);
	return result;
}

async function getTelemetryProfile(params: { desktopClientId?: string }) {
	const profile = await collectTelemetryProfile();
	const identity = resolveGaIdentity(params?.desktopClientId);
	return identity ? { profile, identity } : null;
}

/**
 * Commit to a tmux binary: a live dev3 server started by a different tmux
 * version rejects our clients outright, so selectTmuxBinary probes for that
 * and may fall back (e.g. to the PATH tmux that started the server) until
 * the server restarts.
 */
async function commitTmuxBinary(preferred: string): Promise<string | undefined> {
	// The app's shim is first in PATH, but a compatible client for a server
	// left by an older release may still exist later (for example Homebrew).
	// Keep every executable candidate so version selection can find that client.
	const pathCandidates = binaryCandidatesOnPath("tmux")
		.map((candidate) => tmux.dereferenceShim(candidate))
		.filter((candidate): candidate is string => Boolean(candidate));
	const fallbacks = [...pathCandidates, ...tmuxSearchPaths()];
	return tmux.selectBinary(preferred, fallbacks);
}

/**
 * Resolve and pin the tmux binary at app startup, before any poller talks to
 * the tmux server. Waiting for the renderer's checkSystemRequirements RPC
 * would leave early tmux calls on the bare PATH `tmux` — which may be a
 * version the running server rejects, or absent entirely (keg-only install).
 */
export async function resolveTmuxBinaryAtStartup(): Promise<string | undefined> {
	const settings = await loadSettings();
	const { resolvedPath } = resolveBinaryPath("tmux", settings.customBinaryPaths?.tmux, tmuxSearchPaths());
	if (!resolvedPath) {
		log.warn("startup tmux resolution: tmux not found anywhere");
		return undefined;
	}
	const chosen = await commitTmuxBinary(resolvedPath);
	log.info("startup tmux binary set to", { path: chosen });
	return chosen;
}

/** A board that cannot be read counts as a yes: without Git its worktrees would go unchecked. */
async function someProjectUsesGit(): Promise<boolean> {
	try {
		return (await data.loadProjects()).some((project) => !project.deleted && hasGitWorkflow(project));
	} catch {
		return true;
	}
}

async function checkSystemRequirements(): Promise<RequirementCheckResult[]> {
	log.info("-> checkSystemRequirements", { PATH: process.env.PATH });
	const settings = await loadSettings();
	const gitNeeded = await someProjectUsesGit();
	if (process.platform === "win32" && !gitInstalled()) await getWindowsGit();
	const results = getSystemRequirements(process.platform, gitNeeded).map((req) => {
		const customPath = settings.customBinaryPaths?.[req.id];
		// tmux ≥ 3.7 has a client busy-spin regression — prefer the bundled
		// self-contained tmux, then the vendored tmux@3.6 keg, over PATH
		// (see tmuxSearchPaths in shared-pure.ts and decisions/2026/07/16/bundle-tmux-macos.md).
		const vendored = req.id === "tmux" ? tmuxSearchPaths() : undefined;
		const { resolvedPath, customPathError } = req.id !== "git" ? resolveBinaryPath(req.id, customPath, vendored)
			: process.platform === "win32" ? { resolvedPath: windowsGit()?.path, customPathError: !!customPath && !gitInstalled() }
			: resolveGitPath(customPath);

		if (resolvedPath) {
			log.info(`  ${req.id}: found`, { path: resolvedPath });
		} else {
			log.warn(`  ${req.id}: NOT found anywhere`);
		}

		return {
			...req,
			installed: !!resolvedPath,
			resolvedPath,
			customPathError,
		};
	});

	const tmuxResult = results.find((r) => r.id === "tmux");
	if (tmuxResult?.resolvedPath) {
		const chosen = await commitTmuxBinary(tmuxResult.resolvedPath);
		tmuxResult.resolvedPath = chosen;
		tmuxResult.installed = Boolean(chosen);
		if (!chosen && settings.customBinaryPaths?.tmux) tmuxResult.customPathError = true;
		log.info("tmux binary set to", { path: chosen });
	}

	log.info("<- checkSystemRequirements", { results: results.map((r) => `${r.id}:${r.installed}:${r.resolvedPath ?? "none"}`) });
	return results;
}

async function getRosettaWarning(): Promise<RosettaWarningInfo> {
	const info = rosetta.getRosettaWarningInfo();
	if (info) {
		log.warn("Rosetta-translated x64 build on Apple Silicon detected", { kind: info.kind });
	}
	return info;
}

const tmuxServerNotice = createTmuxServerNotice({
	read: async () => ({ versionSkew: await tmux.serverVersionSkew() }),
	now: Date.now,
	warn: (message, data) => log.warn(message, data),
});

async function getTmuxServerNotice(): Promise<TmuxServerNotice> {
	return tmuxServerNotice.get();
}

/** What stopping the default tmux server would end; null when it cannot be read. */
async function getTmuxRestartImpact(): Promise<TmuxRestartImpact | null> {
	try {
		const sessions = await tmux.listSessions(SESSION_OVERVIEW_FORMAT);
		return tmuxRestartImpact(
			sessions.map((s) => s.name),
			await loadAllBoards(),
		);
	} catch (err) {
		log.warn("Could not read what a tmux restart would end", { error: String(err) });
		return null;
	}
}

async function loadAllBoards() {
	const projects = [...(await data.loadProjects()), ...(await data.loadVirtualProjects())];
	return Promise.all(projects.map(async (project) => ({ project, tasks: await data.loadTasks(project) })));
}

/** Tasks whose agent runs on the default server right now; empty (nothing restored) when it cannot be read. */
async function liveTasksOnTmuxServer(): Promise<RestoreTarget[]> {
	try {
		const sessions = await tmux.listSessions(SESSION_OVERVIEW_FORMAT);
		return tasksToRestore(sessions.map((s) => s.name), await loadAllBoards());
	} catch (err) {
		log.warn("Could not read which task sessions to restore after the tmux restart", { error: String(err) });
		return [];
	}
}

// Loaded on first use: both pull the whole terminal and lifecycle stack into this file's graph.
let resumeModule: Promise<typeof import("./tmux-pty/resume")> | null = null;
let lifecycleModule: Promise<typeof import("./task-lifecycle")> | null = null;

/**
 * Park every target the way the Hibernate button does, all at once, minus its worktree reaper:
 * the agent gets its graceful exit, and a task the restore never reaches stays Hibernated with its
 * Wake button. A task that refuses is still resumed afterwards: kill-server ends its terminal anyway.
 */
async function hibernateForRestart(targets: RestoreTarget[]): Promise<void> {
	const { hibernateTask } = await (lifecycleModule ??= import("./task-lifecycle"));
	const results = await Promise.allSettled(targets.map((t) => hibernateTask({ taskId: t.taskId, projectId: t.projectId, forTerminalRestart: true })));
	results.forEach((result, i) => {
		if (result.status === "rejected") log.warn("Could not hibernate a task before the tmux restart", { taskId: targets[i].taskId.slice(0, 8), error: String(result.reason) });
	});
}

/**
 * Hibernation parked an AI Review card in Has Questions; put it back once its agent runs again,
 * which restarts the review agent a resume does not bring back. Guarded on Has Questions so a
 * hook that already moved it wins.
 */
async function returnToColumn(target: RestoreTarget): Promise<void> {
	if (!target.returnTo) return;
	const { moveTask } = await (lifecycleModule ??= import("./task-lifecycle"));
	try {
		await moveTask({ taskId: target.taskId, projectId: target.projectId, newStatus: target.returnTo, customColumnId: null, ifStatus: "user-questions", skipQuestionsBadge: true });
	} catch (err) {
		log.warn("Could not move a woken task back to its column", { taskId: target.taskId.slice(0, 8), returnTo: target.returnTo, error: String(err) });
	}
}

/** Wake --resume without a dialog: never replaces a live terminal, never re-runs a task brief. */
async function resumeAfterRestart(target: RestoreTarget): Promise<RestoreOutcome> {
	const { resumeTaskSession } = await (resumeModule ??= import("./tmux-pty/resume"));
	const outcome = await resumeTaskSession(target.taskId, { refuseLive: true, refuseFresh: true });
	if (outcome.kind === "already-running") return { kind: "already-running" };
	const panes = outcome.result.panes;
	if (panes[0]?.status === "resumed") await returnToColumn(target);
	const restored = panes.filter((pane) => pane.status === "resumed").length;
	return restored === panes.length ? { kind: "resumed" } : { kind: "partial", detail: `${restored} of ${panes.length} agent panes came back` };
}

async function restoreAfterRestart(targets: RestoreTarget[]): Promise<void> {
	const summary = await restoreTaskSessions(targets, { resume: resumeAfterRestart, staggerMs: RESTORE_STAGGER_MS });
	log.info("Task sessions restored after the tmux restart", { total: summary.total, resumed: summary.resumed, failed: summary.failed.map((f) => ({ taskId: f.taskId.slice(0, 8), reason: f.reason })) });
	pushRestoreSummary(summary);
}

/**
 * Held from the first hibernation until the last wake-up: a second restart would kill agents
 * mid-boot. A wake-up that never settles must not lock Restart terminals until the app restarts.
 */
export const RESTART_GUARD_MS = 10 * 60_000;
let restartInFlight: { startedAt: number } | null = null;

/**
 * Hibernate every task whose agent runs on the default server, stop the server, then wake
 * them again a few at a time in the background. The next terminal starts from this bundle.
 */
async function restartTmuxServer(): Promise<{ ok: true; restoring: number }> {
	if (restartInFlight && Date.now() - restartInFlight.startedAt < RESTART_GUARD_MS) {
		throw new Error("Terminals are already restarting. Wait for the resume summary.");
	}
	const run = { startedAt: Date.now() };
	restartInFlight = run;
	const release = () => {
		if (restartInFlight === run) restartInFlight = null;
	};
	let restoring: Promise<void> | null = null;
	try {
		log.warn("Restarting the tmux server at the user's request");
		const targets = await liveTasksOnTmuxServer();
		if (targets.length) await hibernateForRestart(targets);
		const wake = () => {
			restoring = restoreAfterRestart(targets).catch((err) => log.error("Restoring task sessions after the tmux restart failed", { error: String(err) }));
		};
		try {
			await tmux.stopServer();
		} catch (err) {
			// Their terminals are already gone: wake them on the old server rather than leave them parked.
			if (targets.length) wake();
			throw err;
		} finally {
			tmuxServerNotice.invalidate();
		}
		if (targets.length) wake();
		return { ok: true, restoring: targets.length };
	} finally {
		const pending = restoring as Promise<void> | null;
		if (pending) void pending.finally(release);
		else release();
	}
}

/** Whether the person should hear about `gh`: only once a project of theirs lives on GitHub. */
async function checkGhAvailable(): Promise<{ available: boolean; notInstalled: boolean; needed: boolean }> {
	log.info("-> checkGhAvailable");
	const projects = await data.loadProjects().catch(() => []);
	if (!projects.some((project) => !project.deleted && hasGitWorkflow(project) && livesOnGitHub(project))) {
		return { available: false, notInstalled: false, needed: false };
	}
	const status = await github.getGitHubCliStatus();
	const available = status.authStatus === "authenticated";
	const notInstalled = status.authStatus === "not_installed";
	log.info("<- checkGhAvailable", { available, notInstalled });
	return { available, notInstalled, needed: true };
}

async function setCustomBinaryPath(params: { requirementId: string; path: string }): Promise<{ ok: boolean }> {
	log.info("-> setCustomBinaryPath", params);
	const path = params.path.trim();
	const requirement = getSystemRequirements().find((candidate) => candidate.id === params.requirementId);
	if (!requirement || !isExecutableFile(path)) {
		log.warn("<- setCustomBinaryPath rejected non-executable path", { requirementId: params.requirementId, path });
		return { ok: false };
	}
	if (params.requirementId === "tmux" && !(await tmux.probeVersion(path))) {
		log.warn("<- setCustomBinaryPath rejected path that is not tmux", { path });
		return { ok: false };
	}
	return serializeSettingsWrite(async () => {
		const settings = await loadSettings();
		const paths = { ...(settings.customBinaryPaths ?? {}), [params.requirementId]: path };
		const next = { ...settings, customBinaryPaths: paths };
		if (process.platform === "win32" && params.requirementId === "git") {
			if (!await workingSystemGit(path)) return { ok: false };
			next.windowsGit = "system";
		}
		await saveSettings(next);
		if (params.requirementId === "git") await configureWindowsGit(next);
		log.info("<- setCustomBinaryPath saved");
		return { ok: true };
	});
}

async function checkAgentAvailability(): Promise<AgentCheckResult[]> {
	log.info("-> checkAgentAvailability");
	const settings = await loadSettings();
	const allAgents = await agents.getAllAgents();
	const results: AgentCheckResult[] = allAgents.map((agent) => {
		// The user's own path always applies; a path cached for a previous base
		// command is stale, not an error — drop it.
		const overridePath = agentBinaryPathOverride(agent.id, agent.baseCommand, settings.agentBinaryPaths, enforcedCustomBinaryPaths(settings));
		// A broken custom path is an error, never a reason to report the system binary as this agent.
		const customPathStale = !!staleCustomPath(agent.id, settings);
		const resolved = brokenCustomPath(agent.id, enforcedCustomBinaryPaths(settings))
			? { resolvedPath: undefined, customPathError: true }
			: resolveBinaryPath(agent.baseCommand, overridePath);
		const resolvedPath = resolved.resolvedPath;
		// A stale pre-strict path is a warning, not an error: the launch uses PATH. Its cache copy
		// can still be the override here, which is the only reason resolveBinaryPath flags it.
		const customPathError = resolved.customPathError && !customPathStale;
		log.info(`  agent ${agent.id} (${agent.baseCommand}): ${resolvedPath ? "found" : "NOT found"}`, { path: resolvedPath ?? "none" });
		return {
			agentId: agent.id,
			name: agent.name,
			baseCommand: agent.baseCommand,
			installed: !!resolvedPath,
			resolvedPath,
			installCommand: agentInstallCommand(agent, process.platform),
			alternativeInstallCommand: agentAlternativeInstallCommand(agent, process.platform),
			installUrl: agent.installUrl,
			customPathError,
			customPathStale: customPathStale || undefined,
			customPath: settings.agentCustomBinaryPaths?.[agent.id],
		};
	});

	const pathsToSave: Record<string, string> = { ...(settings.agentBinaryPaths ?? {}) };
	let changed = false;
	for (const result of results) {
		if (result.resolvedPath && pathsToSave[result.agentId] !== result.resolvedPath) {
			pathsToSave[result.agentId] = result.resolvedPath;
			changed = true;
		}
	}
	if (changed) {
		saveSettings({ ...settings, agentBinaryPaths: pathsToSave }).catch((err) =>
			log.warn("Failed to auto-save agent binary paths", { error: String(err) }),
		);
	}

	log.info("<- checkAgentAvailability", { results: results.map((r) => `${r.agentId}:${r.installed}`) });
	return results;
}

const DEFAULT_AGENT_FIELDS = ["defaultAgentId", "defaultConfigId", "defaultLaunchAgentId", "defaultLaunchConfigId"] as const;

function sameDefaultAgent(a: GlobalSettings, b: GlobalSettings): boolean {
	return DEFAULT_AGENT_FIELDS.every((field) => (a[field] ?? undefined) === (b[field] ?? undefined));
}

/**
 * On a new installation where nobody chose the default agent, a default that cannot run gives way to a signed-in one.
 * It happens once: from then on it is an ordinary saved default. Everyone else only pays for reading the settings.
 */
export async function settleStockDefaultAgent(): Promise<GlobalSettings> {
	const settings = await loadSettings();
	if (!settings.defaultAgentStock) return settings;
	stockDefaultCheck ??= settleStockDefaultNow(settings)
		.catch((error: unknown) => {
			log.warn("Could not check the stock default agent", { error: String(error) });
			return settings;
		})
		.finally(() => { stockDefaultCheck = null; });
	return stockDefaultCheck;
}
let stockDefaultCheck: Promise<GlobalSettings> | null = null;

async function settleStockDefaultNow(settings: GlobalSettings): Promise<GlobalSettings> {
	const settled = settledStockDefault(settings.defaultAgentId, await checkHarnessReadiness());
	if (!settled) return settings;
	let choice: Partial<GlobalSettings> = {};
	if (settled === DEV3_AGENT_ID) {
		choice = { defaultLaunchAgentId: DEV3_AGENT_ID, defaultLaunchConfigId: DEV3_MODE_NEVER_ASK };
	} else if (settled !== settings.defaultAgentId) {
		const agent = (await agents.getAllAgents()).find((a) => a.id === settled);
		const configId = agent?.defaultConfigId ?? agent?.configurations[0]?.id;
		if (!configId) return settings;
		choice = { defaultAgentId: settled, defaultConfigId: configId };
	}
	return serializeSettingsWrite(async () => {
		const stored = await loadSettings();
		if (!stored.defaultAgentStock) return stored;
		const next: GlobalSettings = { ...stored, ...choice, defaultAgentStock: undefined };
		await saveSettings(next);
		log.info("Settled the default agent nobody chose", { from: stored.defaultAgentId, to: settled });
		getPushMessage()?.("globalSettingsUpdated", next);
		return next;
	});
}

/** Availability plus credential evidence — see `harness-readiness.ts` for why the
 *  two are separate questions. */
async function checkHarnessReadiness(): Promise<HarnessReadinessReport> {
	const report = withDev3Readiness(harnessReadinessFrom(await checkAgentAvailability()), isOwnHarnessEnabled());
	log.info("<- checkHarnessReadiness", { usable: report.usable, noneInstalled: report.noneInstalled });
	return report;
}

async function getFirstStart(): Promise<FirstStart> {
	return readFirstStart(await settleStockDefaultAgent(), checkHarnessReadiness);
}

/** One change to what every new dev3 launch starts on; `null`: it stands as it is. */
function changeDev3Start(change: (stored: GlobalSettings) => Partial<GlobalSettings> | null): Promise<void> {
	return serializeSettingsWrite(async () => {
		// A corrupt settings.json loads as defaults; saving those would erase it.
		if (!readSettingsFileStrict()) throw new Error("settings.json is unreadable; not overwriting it");
		const stored = await loadSettings();
		const updates = change(stored);
		if (!updates) return;
		const next: GlobalSettings = { ...stored, ...updates };
		await saveSettings(next);
		getPushMessage()?.("globalSettingsUpdated", next);
	});
}

/** What new tasks use for one provider. Other providers and running tasks keep theirs. */
export function setProviderAccount(family: string, choice: ProviderChoice): Promise<void> {
	return changeDev3Start(({ dev3ProviderAccounts }) => ({ dev3ProviderAccounts: { ...dev3ProviderAccounts, [family]: choice } }));
}

/** The model the user picked where a task had none becomes the default: true. Theirs already stands: one task's model changes nothing. */
export async function rememberFirstModel({ provider, id }: HarnessModelRef): Promise<boolean> {
	let first = false;
	await changeDev3Start((stored) => {
		first = !parseDev3ConfigId(savedDev3Config(stored))?.model;
		return first ? { dev3DefaultModel: { provider, id } } : null;
	});
	return first;
}

function setFirstStartSkipped(params: { skipped: boolean }): Promise<void> {
	return serializeSettingsWrite(async () => {
		const next: GlobalSettings = { ...await loadSettings(), firstStartSkipped: params.skipped || undefined };
		await saveSettings(next);
		getPushMessage()?.("globalSettingsUpdated", next);
	});
}

async function setAgentBinaryPath(params: { agentId: string; path: string }): Promise<void> {
	log.info("-> setAgentBinaryPath", params);
	if (!existsSync(params.path)) {
		throw new Error(`File not found: ${params.path}`);
	}
	if (!isExecutableFile(params.path)) {
		throw new Error(`File is not executable: ${params.path}`);
	}
	const settings = await loadSettings();
	// Written to both maps: the custom one is what every launch reads, the cache
	// copy keeps an older app version on the same ~/.dev3.0 pointing at it too.
	await saveSettings({
		...settings,
		agentCustomBinaryPaths: { ...(settings.agentCustomBinaryPaths ?? {}), [params.agentId]: params.path },
		// Chosen (and checked) now, so it is strict: once broken it fails instead of falling back.
		strictAgentCustomBinaryPaths: { ...(settings.strictAgentCustomBinaryPaths ?? {}), [params.agentId]: params.path },
		agentBinaryPaths: { ...(settings.agentBinaryPaths ?? {}), [params.agentId]: params.path },
	});
	log.info("<- setAgentBinaryPath saved");
}

async function clearAgentBinaryPath(params: { agentId: string }): Promise<void> {
	log.info("-> clearAgentBinaryPath", params);
	const settings = await loadSettings();
	const custom = { ...(settings.agentCustomBinaryPaths ?? {}) };
	const cached = { ...(settings.agentBinaryPaths ?? {}) };
	// The cache copy setAgentBinaryPath wrote goes too; a different (auto-found) path stays.
	if (cached[params.agentId] === custom[params.agentId]) delete cached[params.agentId];
	delete custom[params.agentId];
	const strict = { ...(settings.strictAgentCustomBinaryPaths ?? {}) };
	delete strict[params.agentId];
	await saveSettings({ ...settings, agentCustomBinaryPaths: custom, strictAgentCustomBinaryPaths: strict, agentBinaryPaths: cached });
	log.info("<- clearAgentBinaryPath saved");
}

async function setTmuxTheme(params: { theme: "dark" | "light"; preference?: "dark" | "light" | "beige" | "system"; beigeTone?: { depth: number; warmth: number } }): Promise<void> {
	log.info("→ setTmuxTheme", params);
	const tone = params.beigeTone ? clampBeigeTone(params.beigeTone) : undefined;
	// Through the settings queue, so a concurrent full-snapshot save cannot undo the tone.
	const settings = await serializeSettingsWrite(async () => {
		const stored = await loadSettings();
		const next: GlobalSettings = {
			...stored,
			...(params.preference !== undefined ? { theme: params.preference } : {}),
			resolvedTheme: params.theme,
			...(tone ? { beigeDepth: tone.depth, beigeWarmth: tone.warmth } : {}),
		};
		await saveSettings(next);
		// Other windows (and an open Settings screen) follow the tone from this push.
		if (tone && (stored.beigeDepth !== tone.depth || stored.beigeWarmth !== tone.warmth)) {
			getPushMessage()?.("globalSettingsUpdated", next);
		}
		return next;
	});
	setCurrentUiTheme(params.theme);
	const tmuxTheme = tmuxThemeFor(settings.theme, params.theme);
	if (tmuxTheme === "beige" && process.platform !== "win32") {
		setTmuxBeigeTone({ depth: settings.beigeDepth, warmth: settings.beigeWarmth });
		writeTmuxConfigs();
	}
	await pty.applyTmuxTheme(tmuxTheme);
}

/**
 * Cache PostHog flag values evaluated by the renderer. Fire-and-forget: the hot
 * paths that read them (e.g. enqueuePtyData) do a synchronous cached lookup.
 */
async function setFeatureFlags(params: { flags: Record<string, boolean> }): Promise<void> {
	log.debug("→ setFeatureFlags", params.flags);
	cacheFeatureFlags(params.flags);
}

/** Read side for Debug -> Feature Flags: what bun actually gates code on. */
async function getFeatureFlags(): Promise<Record<string, boolean>> {
	return getAllFeatureFlags();
}

/** One distinct id per install; the desktop renderer's identity wins (see analytics-identity). */
async function resolveAnalyticsDistinctId(params: { seed?: string; authoritative?: boolean }): Promise<{ distinctId: string }> {
	return { distinctId: await resolveDistinctId(params?.seed, { authoritative: params?.authoritative }) };
}

async function getHarnessTaskCount(): Promise<{ count: number }> {
	return { count: await countHarnessTasks() };
}

export const settingsConfigHandlers = {
	getHarnessTaskCount,
	getResolvedProject,
	setFeatureFlags,
	getFeatureFlags,
	resolveAnalyticsDistinctId,
	getProjectConfigs,
	getProjectConfigFiles,
	updateProjectSettings,
	prepareCustomArtifactTemplate,
	saveRepoConfig,
	saveLocalConfig,
	getRepoConfigSources,
	getGlobalSettings,
	getWindowsGit,
	getGitHubCliStatus,
	getShellAvailability,
	previewShellPrompt: (params: { source: string; columns?: number }) => previewShellPrompt(params.source, params.columns),
	saveGlobalSettings,
	getLogRetentionUsage,
	setLogRetention,
	toggleFavoriteAgent,
	installDev3Cli,
	getAgents,
	getAgentsStoreNotice,
	saveAgents,
	addAgentAwsProfile,
	getAgentAvailableModels,
	getAgentLiveModels,
	checkForUpdate,
	downloadUpdate,
	applyUpdate,
	getUpdateRestartContext,
	getRestartWait,
	getRestartCommands,
	discardDraftsAndRestart,
	cancelPendingRestart,
	saveLastRoute,
	getLastRoute,
	getAppVersion,
	getRuntimeVersions,
	getTelemetryProfile,
	takeWorkEvents,
	takeAttentionEvents: () => takeAttentionEvents(),
	checkSystemRequirements,
	getRosettaWarning,
	getTmuxServerNotice,
	getTmuxRestartImpact,
	restartTmuxServer,
	checkGhAvailable,
	setCustomBinaryPath,
	checkAgentAvailability,
	checkHarnessReadiness,
	getFirstStart,
	setFirstStartSkipped,
	setAgentBinaryPath,
	clearAgentBinaryPath,
	setTmuxTheme,
};

function normalizeAccountExclusions(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const ids = [...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0))];
	return ids.length ? ids : undefined;
}
