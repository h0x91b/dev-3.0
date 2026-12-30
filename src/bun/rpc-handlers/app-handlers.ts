import { interfaceOnboarding } from "../interface-onboarding";
import { getAutoHibernateSuggestion, presentAutoHibernateSuggestion, respondAutoHibernateSuggestion } from "../auto-hibernate";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { PATHS, Updater, Utils } from "../electrobun-platform";
import { getLaunchLocationIssue as detectLaunchLocation, installBundleCopy, scheduleRelaunch } from "../launch-location";
import { quitWhenIdle, quitWork } from "../quit-request";
import { commandIds, restartWhenIdle } from "../restart-gate";
import { readHostClipboardImage } from "../clipboard-image-reader";
import { resolveDroppedFilePath as resolveDragPath, type DroppedFile } from "../drag-file-paths";
import type { AddProjectFailure, AgentSkillInfo, LaunchLocationIssue, AutoConfigureResult, BoardCopyOffer, ChangelogEntry, ExternalApp, FolderEntry, FolderExtension, FirstVersionPlan, FolderListing, GitInitOffer, Project, SharedArtifact, TipState, UpdatePopoverPreview } from "../../shared/types";
import { BUILTIN_OPS_BOARD_NAME, DEFAULT_EXTERNAL_APPS, GIT_MISSING_ERROR, STUCK_PREPARATION_THRESHOLD_MS, extractRepoName } from "../../shared/types";
import { parseChangelogCredits } from "../../shared/changelog-credits";
import { launchableExternalApps } from "../../shared/external-apps";
import { buildUpdateChangelog, changedKeysFromPaths, changelogEntryKey, countMergedPrs, resolvePrevTag, selectReleaseWindow } from "../../shared/update-changelog";
import { isZipName, peekExtension } from "../extensions";
import * as data from "../data";
import * as spacesData from "../spaces-data";
import { pushSpacesUpdated } from "./spaces";
import * as git from "../git";
import { gitInstalled } from "../git-binary";
import { inspectPickedFolder, makeSampleFolder } from "../first-start";
import { userProfileHandlers } from "./user-profile";
import type { FirstJobStart } from "../../shared/first-start";
import * as pty from "../pty-server";
import { ptyHttpUrl } from "../pty-server-access";
import { loadSettings } from "../settings";
import { ackQuitDialog, consumeQuitDialogPending, markQuitConfirmed } from "../quit-manager";
import { consumePendingDeepLinkNav as consumeDeepLinkNavPending } from "../deep-link-nav";
import { parseDeepLink, type DeepLinkNav } from "../../shared/deep-link";
import { resolveDeepLink as resolveDeepLinkTarget } from "../deep-link";
import { previewGitHubRef as previewGitHubRefTarget } from "../github-refs";
import type { GitHubRefPreview } from "../../shared/github-refs";
import { previewTaskPrRef as previewTaskPrRefTarget, resolveTaskPrRef as resolveTaskPrRefTarget, type TaskPrRefPreview, type TaskPrRefResolution } from "../task-pr-refs";
import { BUNDLED_CHANGELOG } from "../changelog-bundled";
import * as repoConfig from "../repo-config";
import { autoConfigureProject } from "../project-autoconfig";
import { storeNewProjectInProject } from "./settings-config";
import { boardCopyOfferForNewProject, restoreBoardCopy } from "../board-copy";
import { DEV3_HOME } from "../paths";
import { saveUploadedFile } from "../uploaded-files";
import { MAX_UPLOAD_BYTES } from "../../shared/uploads";
import { createSandboxProject } from "../sandbox-project";
import { planFirstVersion } from "../first-version-plan";
import { IGNORED_FOLDER_JUNK } from "../folder-junk";
import { initGitInPlace, probeGitInit, untrackingParentRepo } from "../git-init-in-place";
import { pathBasename } from "../../shared/project-storage-key";
import { storesInProject } from "../../shared/project-storage";
import { listFilesystemRoots } from "../../shared/filesystem-roots";
import { listAgentSkills as scanAgentSkills } from "../skills-catalog";
import { spawn, spawnSync } from "../spawn";
import { writeSystemClipboard } from "../system-clipboard";
import { isOptionKeyDown } from "../modifier-state";
import { permissionRegistry } from "../permission-requests/registry";
import type { AttentionWords } from "../../shared/attention-reasons";
import { getActiveContext, getPushMessage, hideAppNative, log, logRendererError, logRendererDiagnostic, isAppForeground, setActiveContext, setAppForeground, setAttentionWords, setStreamerPrivacy, setTerminalFocus } from "./shared";
import { forgetRendererClient, recordRendererHeartbeat, type RendererBeat } from "../renderer-watchdog";
import { recordPageMemoryCounters } from "../page-memory";
import { sanitizePageMemoryCounters } from "../../shared/page-memory";
import { forgetClientBeat, recordClientBeat } from "../focus-tracker";
import { recordHeldAgentRequests } from "../agent-requests";
import { consumeArtifactFreezeNotice } from "../artifact-freeze-recovery";
import { consumeRunningPeerNotice } from "../launch-handoff";
import { applyMenuContext, type MenuContext } from "../../shared/application-menu";
import { loadSharedArtifactContent, loadSharedArtifactDownload, sharedArtifactDownloadKind, sharedArtifactHtmlPath, sharedArtifactLinkScope } from "../shared-artifacts";
import { mintFileLink } from "../file-links";
import { isFullyQualifiedPath } from "../../shared/absolute-path";
import { cloneDirNameProblem } from "../../shared/project-registration";
import { clipboardImageToPng } from "../clipboard-image";
import { sharedMediaUrlPath } from "../shared-media-stream";
import { mintPreviewMediaLink } from "./terminal-paths";
import { claudeFolderNotice } from "../claude-folder-notice";
import type { ClaudeFolderNotice } from "../../shared/claude-folder-notice";

async function updateMenuContext(params: MenuContext): Promise<void> {
	applyMenuContext({
		hasTask: Boolean(params.hasTask),
		hasProject: Boolean(params.hasProject),
		hasTerminal: Boolean(params.hasTerminal),
	});
}

async function quitApp(params?: { wait?: boolean; cutCommands?: unknown } | void): Promise<{ waiting: number; drafts: number; unnamed?: boolean } | void> {
	log.info("→ quitApp (confirmed by renderer)", { wait: params?.wait === true });
	if (params?.wait === true) return quitWhenIdle(() => Utils.quit());
	const named = commandIds(params?.cutCommands);
	if (named) {
		const { restartCommands } = await import("./harness-conversation");
		// One that began after the dialog's list was read is asked about first.
		if (restartCommands().commands.some(({ id }) => !named.includes(id))) return { waiting: 0, drafts: 0, unnamed: true };
	}
	// Mark the quit as user-confirmed so the `before-quit` gate lets it through
	// instead of re-asking.
	markQuitConfirmed();
	Utils.quit();
}

async function getLaunchLocationIssue(): Promise<LaunchLocationIssue> {
	return detectLaunchLocation(() => Updater.localInfo.channel());
}

// "Move to Applications" from the launch-location gate. On success the app quits a beat
// later (so this reply reaches the renderer) and a detached helper reopens the new copy.
// The copy goes now; the relaunch is a restart, so it waits for dev3 Agent work (restart-gate.ts).
async function moveAppToApplications(): Promise<{ ok: true; destination: string; waiting?: number; drafts?: number } | { ok: false; error: string }> {
	const issue = await getLaunchLocationIssue();
	if (!issue) return { ok: false, error: "dev3 is not running from an installer location." };
	log.info("→ moveAppToApplications", { from: issue.bundlePath, to: issue.destination });
	let launch: string;
	try {
		const installed = await installBundleCopy(issue.bundlePath, issue.destination);
		launch = installed.launch;
		log.info("moveAppToApplications: copied", { launch, replaced: installed.replaced });
	} catch (err) {
		const error = err instanceof Error ? err.message : String(err);
		log.error("moveAppToApplications failed", { error });
		return { ok: false, error };
	}
	try {
		const outcome = await restartWhenIdle("move-to-applications", async () => {
			log.info("moveAppToApplications: relaunching", { launch, eject: issue.volumePath });
			scheduleRelaunch(launch, issue.volumePath);
			setTimeout(() => {
				markQuitConfirmed();
				Utils.quit();
			}, 300);
			return { restarting: true };
		});
		return "waiting" in outcome ? { ok: true, destination: issue.destination, waiting: outcome.waiting, drafts: outcome.drafts } : { ok: true, destination: issue.destination };
	} catch (err) {
		const error = err instanceof Error ? err.message : String(err);
		log.error("moveAppToApplications: relaunch failed", { error });
		return { ok: false, error };
	}
}

// Renderer-initiated quit (Cmd+Q). WKWebView swallows the native menu Cmd+Q
// accelerator when a terminal has focus, so the renderer catches the keystroke
// itself and asks us to start the quit. We funnel it through `Utils.quit()` so
// the single `before-quit` gate decides what to do: ask while agents work, or
// quit straight away.
async function requestQuit(): Promise<void> {
	log.info("→ requestQuit (Cmd+Q from renderer)");
	Utils.quit();
}

// A window reopened solely to host the quit dialog (the app was window-less in
// the dock when a quit was requested) calls this on mount. Returns true once if
// a quit is pending, so the renderer shows the confirmation dialog. Pulling on
// mount avoids the race where a push fires before the renderer's listener is up.
async function consumePendingQuitDialog(): Promise<boolean> {
	return consumeQuitDialogPending();
}

// A window reopened by a `dev3://…` deep link (app was window-less in the dock)
// calls this on mount and navigates. Same pull-on-mount rationale as above.
async function consumePendingDeepLinkNav(): Promise<DeepLinkNav | null> {
	return consumeDeepLinkNavPending();
}

// A `dev3://…` link clicked in terminal output. Same parse + resolve the
// inbound `open-url` handler runs, minus the OS round trip: the window is
// already open, so the renderer navigates with what comes back.
async function resolveDeepLinkNav(params: { url: string }): Promise<DeepLinkNav | null> {
	const target = parseDeepLink(params.url ?? "");
	if (!target) {
		log.warn("[deep-link] renderer asked to resolve an unrecognized URL");
		return null;
	}
	return resolveDeepLinkTarget(target);
}

// A `<seq:N>` / `<pr:N>` reference clicked or hovered in agent-written text.
// A bare reference resolves on `contextProjectId`, the project of the text; `taskId` picks a variant.
async function resolveTaskPrRef(params: { ref: string; contextProjectId?: string; taskId?: string }): Promise<TaskPrRefResolution | null> {
	return resolveTaskPrRefTarget(params.ref ?? "", params.contextProjectId, params.taskId);
}

async function previewGitHubRef(params: { ref: string; contextProjectId?: string }): Promise<GitHubRefPreview | null> {
	return previewGitHubRefTarget(params.ref ?? "", params.contextProjectId);
}

async function previewTaskPrRef(params: { ref: string; contextProjectId?: string; fresh?: boolean }): Promise<TaskPrRefPreview | null> {
	return previewTaskPrRefTarget(params.ref ?? "", params.contextProjectId, params.fresh === true);
}

// Renderer-initiated new window (Cmd+Shift+N). Electrobun's native menu
// accelerators don't support chord shortcuts (decision 044), so the menu "New
// Window" item has no accelerator and the renderer drives the keyboard shortcut.
async function openNewWindow(): Promise<void> {
	log.info("→ openNewWindow (Cmd+Shift+N from renderer)");
	const { openNewWindow: open } = await import("../window-manager");
	open();
}

async function hideApp(): Promise<void> {
	log.info("→ hideApp (Cmd+H from renderer)");
	hideAppNative();
}

/** The user looks at a task's terminal: a permission menu it hides while dev3 waits for a click must come back. */
function releaseHiddenMenus(): void {
	const { taskId } = getActiveContext();
	if (taskId && isAppForeground()) permissionRegistry.taskInView(taskId);
}

/**
 * The renderer reports its window focus state so the backend knows whether the
 * app is in the foreground. Used to suppress notification click-to-open arming
 * while the user is already looking at the app (see `notifyWatchedTaskStatusChange`).
 */
async function setWindowForeground(params: { focused: boolean }): Promise<void> {
	setAppForeground(params.focused);
	releaseHiddenMenus();
}

/**
 * Titling a window is per-window work, so `window-manager` overrides this in each
 * window's own RPC instance. This entry exists for the remote transport, whose
 * browser clients report a context they already applied to their own tab title.
 */
async function setWindowTitleContext(_params: { context: string | null }): Promise<void> {
	// Intentionally empty — see above.
}

/** The renderer gates transient notifications while terminal immersive fullscreen owns the screen. */
async function setTerminalFocusHandler(params: { active: boolean }): Promise<void> {
	setTerminalFocus(params.active);
}

/**
 * The renderer reports which project board / task it is currently viewing so the
 * background git pollers can poll the active board at full cadence and throttle
 * every other (off-screen) project heavily. See `getActiveContext` in shared.ts.
 */
async function setActiveContextHandler(params: { projectId: string | null; taskId: string | null }): Promise<void> {
	setActiveContext(params);
	releaseHiddenMenus();
}

/**
 * The renderer reports its streamer-mode state and the sensitive projects, so the
 * backend can drop OS notifications for those projects while the mode is on. See
 * `setStreamerPrivacy` in shared.ts for why the renderer owns this state.
 */
async function setStreamerPrivacyHandler(params: { streamerMode: boolean; sensitiveProjectIds: string[] }): Promise<void> {
	setStreamerPrivacy(params);
}

// Liveness probe for the renderer's RPC bridge watchdog. Intentionally trivial:
// it must round-trip only if the Electrobun localhost socket is alive.
async function ping(): Promise<{ ok: true; t: number }> {
	return { ok: true, t: Date.now() };
}

// Provision the built-in "Operations" board once per process (idempotent at the
// data layer). The stored name is a literal placeholder; the renderer shows the
// localized label based on `project.builtin`.
let builtinOpsEnsured = false;

async function getProjects(): Promise<Project[]> {
	log.info("→ getProjects");
	if (!builtinOpsEnsured) {
		builtinOpsEnsured = true;
		try {
			await data.ensureBuiltinOperationsBoard(BUILTIN_OPS_BOARD_NAME);
		} catch (err) {
			builtinOpsEnsured = false;
			log.warn("Failed to ensure built-in Operations board (non-fatal)", { error: String(err) });
		}
	}
	// Single merge point: git projects (projects.json) + virtual Operations boards
	// (virtual-projects.json). Old app versions only read the former and stay blind
	// to virtual boards (forward-compat).
	const [gitProjects, virtualProjects] = await Promise.all([data.loadProjects(), data.loadVirtualProjects()]);
	const rawProjects = [...gitProjects, ...virtualProjects];
	// Per-project isolation: one broken project (e.g. its folder was deleted from
	// disk) must never reject the whole list — that left users with an empty board.
	const projects = await Promise.all(rawProjects.map(async (project) => {
		// Virtual boards have no repo on disk — skip the .dev3/ config resolution.
		if (project.kind === "virtual") return project;
		try {
			// A plain folder never gets a .dev3/config.json or a .gitignore nobody asked for.
			if (project.gitWorkflow !== false) await repoConfig.migrateProjectConfig(project);
			return await repoConfig.resolveProjectConfig(project);
		} catch (err) {
			log.warn("Failed to resolve project config, returning project as-is", {
				id: project.id,
				path: project.path,
				error: String(err),
			});
			return project;
		}
	}));
	log.info(`← getProjects: ${projects.length} project(s)`);
	return projects;
}

async function reorderProjects(params: { projectIds: string[] }): Promise<Project[]> {
	log.info("→ reorderProjects", { count: params.projectIds.length });
	const rawProjects = await data.reorderProjects(params.projectIds);
	const projects = await Promise.all(rawProjects.map((project) => repoConfig.resolveProjectConfig(project)));
	log.info("← reorderProjects", { count: projects.length });
	return projects;
}

/**
 * Normalize a requested directory path for the folder picker.
 *
 * Rules:
 *   - `null`, `undefined`, or empty → home directory
 *   - Leading `~` or `~/...` → expanded against home
 *   - Relative paths → resolved against home (defensive; picker should only
 *     ever send absolute paths back to us)
 */
function normalizeRequestedPath(requested: string | null | undefined): string {
	if (!requested || requested.trim() === "") return homedir();
	let p = requested.trim();
	if (p === "~") return homedir();
	if (p.startsWith("~/")) p = join(homedir(), p.slice(2));
	if (!isAbsolute(p)) p = resolvePath(homedir(), p);
	return resolvePath(p);
}

/**
 * List the contents of a directory for the custom folder picker.
 *
 * Called from both the Electrobun and browser transports — replaces the old
 * native `openFileDialog` which cannot work in headless/remote mode.
 */
async function listDirectory(params?: { path?: string | null; includeFiles?: boolean; showHidden?: boolean; markExtensions?: boolean }): Promise<FolderListing> {
	const requestedPath = normalizeRequestedPath(params?.path);
	const includeFiles = params?.includeFiles === true;
	const showHidden = params?.showHidden === true;
	const home = homedir();
	const roots = listFilesystemRoots();
	log.info("→ listDirectory", { path: requestedPath, includeFiles, showHidden });

	const parentOf = (p: string): string | null => {
		const parent = dirname(p);
		return parent === p ? null : parent;
	};

	if (!existsSync(requestedPath)) {
		log.warn("listDirectory: path does not exist", { path: requestedPath });
		return {
			path: requestedPath,
			parent: parentOf(requestedPath),
			home,
			roots,
			entries: [],
			error: "Path does not exist",
			errorKind: "not-found",
		};
	}

	try {
		if (!statSync(requestedPath).isDirectory()) {
			// Looking for an extension, a zip is opened like a folder: its content is the extension, nothing to list.
			if (params?.markExtensions && isZipName(requestedPath)) {
				const extension = await peekExtension(requestedPath);
				return { path: requestedPath, parent: parentOf(requestedPath), home, roots, entries: [], ...(extension ? { extension } : {}) };
			}
			return { path: requestedPath, parent: parentOf(requestedPath), home, roots, entries: [], error: "Not a folder", errorKind: "not-a-folder" };
		}
		const names = readdirSync(requestedPath);
		const entries: FolderEntry[] = [];
		let unlistedFiles = 0;
		let unlistedHidden = 0;
		for (const name of names) {
			if (!showHidden && name.startsWith(".")) {
				if (name !== ".DS_Store") unlistedHidden++;
				continue;
			}
			const fullPath = join(requestedPath, name);
			let isDir: boolean;
			try {
				// `statSync` follows symlinks — we want to list the target type so
				// directory symlinks still behave like directories for picking.
				isDir = statSync(fullPath).isDirectory();
			} catch {
				// Permission denied, broken symlink, etc. Skip silently.
				continue;
			}
			if (!includeFiles && !isDir && !(params?.markExtensions && isZipName(name))) {
				if (name !== ".DS_Store") unlistedFiles++;
				continue;
			}
			entries.push({ name, path: fullPath, isDir });
		}
		let extension: FolderExtension | null = null;
		if (params?.markExtensions) {
			extension = await peekExtension(requestedPath);
			await Promise.all(entries.filter((e) => e.isDir).map(async (entry) => {
				const found = await peekExtension(entry.path);
				if (found) entry.extension = found;
			}));
		}
		// Directories first, then files, alphabetical (case-insensitive).
		entries.sort((a, b) => {
			if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
			return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
		});
		log.info("← listDirectory", { path: requestedPath, count: entries.length });
		return {
			path: requestedPath,
			parent: parentOf(requestedPath),
			home,
			roots,
			entries,
			unlistedFiles,
			unlistedHidden,
			...(extension ? { extension } : {}),
		};
	} catch (err) {
		log.error("listDirectory failed", { path: requestedPath, error: String(err) });
		return {
			path: requestedPath,
			parent: parentOf(requestedPath),
			home,
			roots,
			entries: [],
			error: String(err),
		};
	}
}

/**
 * List skills for autocomplete: project-local `.agents/.claude/.codex/skills`
 * (when `projectPath` is given) plus the global home directories. Project-local
 * skills win over same-named global ones.
 */
async function listAgentSkills(params?: { projectPath?: string | null }): Promise<AgentSkillInfo[]> {
	try {
		const skills = scanAgentSkills(undefined, params?.projectPath ?? null);
		log.info("← listAgentSkills", { count: skills.length });
		return skills;
	} catch (err) {
		log.error("listAgentSkills failed", { error: String(err) });
		return [];
	}
}

function isInsideDev3Home(path: string): boolean {
	return path === DEV3_HOME || path.startsWith(`${DEV3_HOME}/`);
}

async function isKnownProject(path: string): Promise<boolean> {
	const wanted = path.replace(/\/+$/, "");
	return (await data.loadProjects()).some((project) => project.path.replace(/\/+$/, "") === wanted);
}

async function addProjectImpl(
	params: { path: string; name?: string; gitWorkflow?: boolean; autoConfigure?: boolean; boardCopy?: boolean },
	opts: { offerGitInit?: boolean } = {},
): Promise<{ ok: true; project: Project; autoConfigured?: AutoConfigureResult; boardCopyOffer?: BoardCopyOffer; storageKeptHome?: true; claudeFolder?: ClaudeFolderNotice } | AddProjectFailure> {
	log.info("→ addProject", params);
	try {
		// Protect the synthetic virtual-project namespace: a real git repo must
		// never live under ~/.dev3.0/ (would collide with ops/<slug> paths).
		if (isInsideDev3Home(params.path)) {
			log.warn("Rejected git project inside dev-3.0 data dir", { path: params.path });
			return { ok: false, error: "Cannot add a project inside the dev-3.0 data directory" };
		}
		// With the git workflow off, the folder needs neither a repository nor a commit.
		const gitless = params.gitWorkflow === false;
		if (!gitless && !gitInstalled()) return { ok: false, error: GIT_MISSING_ERROR, notGitRepo: true, gitMissing: true };
		const isRepo = await git.isGitRepo(params.path);
		const gitInit = opts.offerGitInit && !gitless ? await probeGitInit(params.path) : null;
		if (!isRepo && !gitless) {
			log.warn("Not a git repo", { path: params.path, offerGitInit: !!gitInit });
			return { ok: false, error: "Selected folder is not a git repository", notGitRepo: true, ...(gitInit ? { gitInit } : {}) };
		}
		// A project added before this check keeps working the way it did.
		const insideRepo = gitless || (await isKnownProject(params.path)) ? null : await untrackingParentRepo(params.path);
		if (insideRepo) {
			log.warn("The parent repo keeps none of this folder's files", { path: params.path, insideRepo });
			return { ok: false, error: `This folder is inside the Git repository ${insideRepo}, which keeps none of its files`, notGitRepo: true, insideRepo };
		}
		if (gitless && !existsSync(params.path)) {
			return { ok: false, error: `Folder does not exist: ${params.path}` };
		}
		// A repo without a commit cannot host a worktree; offer to make the first one.
		if (gitInit) {
			log.warn("Git repo has no commits yet", { path: params.path });
			return { ok: false, error: "This Git repository has no commits yet", gitInit };
		}
		// A renderer cannot name a project from its path: in remote mode the browser
		// may be macOS while the repo lives on a Windows drive.
		const name = params.name?.trim() || pathBasename(params.path);
		const addStartedAt = Date.now();
		const added = await data.addProject(params.path, name);
		// Read before the copy is switched on: its first write must not become the offer.
		const boardCopyOffer = await boardCopyOfferForNewProject(added).catch((err) => {
			log.warn("Could not read the project's board copy", { id: added.id, error: String(err) });
			return null;
		});
		const project = params.boardCopy && !added.boardCopy ? await data.updateProject(added.id, { boardCopy: true }) : added;
		if (isRepo) {
			// Detected even with the git workflow off, so switching it on later starts from the real base.
			try {
				const defaultBranch = await git.getDefaultBranch(params.path);
				await data.updateProject(project.id, { defaultBaseBranch: defaultBranch });
				project.defaultBaseBranch = defaultBranch;
			} catch (err) {
				log.warn("Could not detect default branch, keeping 'main'", { error: String(err) });
			}
		}
		if (params.gitWorkflow === false) {
			Object.assign(project, await data.updateProject(project.id, { gitWorkflow: false }));
		}
		// Only a record created by this call: re-adding a known project never moves its data.
		const createdNow = Date.parse(added.createdAt) >= addStartedAt;
		let storageKeptHome = false;
		if (createdNow && !storesInProject(project) && (await loadSettings()).newProjectsStoreInProject === true) {
			try {
				Object.assign(project, await storeNewProjectInProject(project));
			} catch (err) {
				log.warn("Kept the new project's data in ~/.dev3.0", { id: project.id, error: String(err) });
				storageKeptHome = true;
			}
		}
		// Written before resolveProjectConfig so the returned project already carries it.
		const autoConfigured = params.autoConfigure
			? await autoConfigureProject(project).catch((err) => {
				log.warn("Auto-configure failed, project added without it", { id: project.id, error: String(err) });
				return { written: [], failed: true as const };
			})
			: undefined;
		// The renderer keeps whatever this returns until the next getProjects, and
		// getProjects is not polled — so a raw record left `defaultCompareRef`
		// unresolved for the whole session and the UI invented `origin/<base>`.
		const resolved = await repoConfig.resolveProjectConfig(project).catch((err) => {
			log.warn("Failed to resolve config for the new project", { id: project.id, error: String(err) });
			return project;
		});
		// Read after auto-configure, which may write the repo's own CLAUDE_CONFIG_DIR.
		const claudeFolder = await claudeFolderNotice(resolved);
		log.info("← addProject OK", { projectId: resolved.id, name: resolved.name, autoConfigured, boardCopyOffer: boardCopyOffer?.status, claudeFolder: claudeFolder?.state });
		return {
			ok: true,
			project: resolved,
			...(autoConfigured ? { autoConfigured } : {}),
			...(boardCopyOffer ? { boardCopyOffer } : {}),
			...(storageKeptHome ? { storageKeptHome: true as const } : {}),
			...(claudeFolder ? { claudeFolder } : {}),
		};
	} catch (err) {
		log.error("addProject failed", { error: String(err), params });
		return { ok: false, error: String(err) };
	}
}

/** The first start's one button: the folder joins dev3 only now, then the job runs. A second try finds the folder already there. */
async function startFirstJob(params: { path: string; ask: string; coordinatorTitle: string; work: boolean }): Promise<FirstJobStart> {
	const folder = await inspectPickedFolder(params.path);
	if (!folder.ok) return { ok: false, error: `This folder cannot be used: ${folder.reason}` };
	const added = await addProjectImpl({ path: params.path, ...(folder.kind === "folder" ? { gitWorkflow: false } : {}) });
	if (!added.ok) return { ok: false, error: added.error };
	const { project } = added;
	try {
		const { taskId } = await (await import("../coordinator-jobs")).askCoordinator({ projectId: project.id, ask: params.ask, coordinatorTitle: params.coordinatorTitle, work: params.work });
		await userProfileHandlers.editUserProfile({ edit: { type: "askWork" } }).catch((error: unknown) => log.warn("The first result will not ask what they work on", { error: String(error) }));
		return { ok: true, project, taskId };
	} catch (error) {
		log.error("The first job did not start", { projectId: project.id, error: String(error) });
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

async function addVirtualProject(params: { name: string }): Promise<{ ok: true; project: Project } | { ok: false; error: string }> {
	log.info("→ addVirtualProject", params);
	try {
		const name = params.name?.trim() || "Operations";
		const project = await data.addVirtualProject(name);
		log.info("← addVirtualProject OK", { projectId: project.id, name: project.name });
		return { ok: true, project };
	} catch (err) {
		log.error("addVirtualProject failed", { error: String(err), params });
		return { ok: false, error: String(err) };
	}
}

/** How often clone output updates are pushed to the renderer. */
const CLONE_PROGRESS_PUSH_INTERVAL_MS = 150;

async function cloneAndAddProject(params: { url: string; baseDir: string; repoName?: string; progressId?: string; autoConfigure?: boolean; boardCopy?: boolean }): Promise<{ ok: true; project: Project; autoConfigured?: AutoConfigureResult; boardCopyOffer?: BoardCopyOffer; storageKeptHome?: true; claudeFolder?: ClaudeFolderNotice } | { ok: false; error: string }> {
	log.info("→ cloneAndAddProject", params);
	try {
		const name = params.repoName || extractRepoName(params.url);
		const nameProblem = cloneDirNameProblem(name);
		if (nameProblem) return { ok: false, error: nameProblem };
		const targetDir = `${params.baseDir}/${name}`;

		if (existsSync(targetDir)) {
			const isRepo = await git.isGitRepo(targetDir);
			if (isRepo) {
				log.info("Directory already exists and is a git repo, adding as project", { targetDir });
				return addProjectImpl({ path: targetDir, name, autoConfigure: params.autoConfigure, boardCopy: params.boardCopy });
			}
			return { ok: false, error: `Directory already exists: ${targetDir}` };
		}

		// Git rewrites progress many times a second; sample on an interval
		// instead of pushing every stderr chunk over the RPC bridge.
		const pushMessage = getPushMessage();
		const progressId = params.progressId;
		let latestLines: string[] = [];
		let sentKey = "";
		const pushLatest = () => {
			const key = latestLines.join("\n");
			if (key === sentKey) return;
			sentKey = key;
			pushMessage!("cloneProgress", { progressId, lines: latestLines });
		};
		const progressTimer = progressId && pushMessage
			? setInterval(pushLatest, CLONE_PROGRESS_PUSH_INTERVAL_MS)
			: null;
		try {
			const cloneResult = await git.cloneRepo(
				params.url,
				targetDir,
				progressTimer ? (lines) => { latestLines = lines; } : undefined,
			);
			if (progressTimer) pushLatest();
			if (!cloneResult.ok) {
				return { ok: false, error: `Clone failed: ${cloneResult.error}` };
			}
		} finally {
			if (progressTimer) clearInterval(progressTimer);
		}

		return addProjectImpl({ path: targetDir, name, autoConfigure: params.autoConfigure, boardCopy: params.boardCopy });
	} catch (err) {
		log.error("cloneAndAddProject failed", { error: String(err), params });
		return { ok: false, error: String(err) };
	}
}

/**
 * Create a new directory (used by the folder picker's "New Folder" button).
 *
 * Rejects names containing path separators or control characters. Does not
 * overwrite existing directories — returns an error instead.
 */
async function createDirectory(params: { parentPath: string; name: string }): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
	log.info("→ createDirectory", params);
	try {
		const name = params.name.trim();
		if (!name) return { ok: false, error: "Folder name cannot be empty" };
		if (name === "." || name === "..") return { ok: false, error: "Invalid folder name" };
		// eslint-disable-next-line no-control-regex
		if (/[\x00-\x1f\x7f/\\]/.test(name)) {
			return { ok: false, error: "Folder name contains invalid characters" };
		}
		if (!isAbsolute(params.parentPath)) {
			return { ok: false, error: "Parent path must be absolute" };
		}
		if (!existsSync(params.parentPath)) {
			return { ok: false, error: "Parent folder does not exist" };
		}
		const fullPath = join(params.parentPath, name);
		if (existsSync(fullPath)) {
			return { ok: false, error: "A folder with that name already exists" };
		}
		mkdirSync(fullPath, { recursive: false });
		log.info("← createDirectory OK", { path: fullPath });
		return { ok: true, path: fullPath };
	} catch (err) {
		log.error("createDirectory failed", { error: String(err), params });
		return { ok: false, error: String(err) };
	}
}

/**
 * Treat a folder as "effectively empty" when it has no meaningful children.
 * We tolerate junk that macOS / editors routinely scatter around so the user
 * can pick a folder they just created via Finder without hitting the
 * "not empty" error for a `.DS_Store` file.
 */
function isEffectivelyEmpty(path: string): boolean {
	try {
		return readdirSync(path).every((name) => IGNORED_FOLDER_JUNK.has(name));
	} catch {
		return false;
	}
}

/**
 * Make a folder a git repo in place (if needed) and register it as a project.
 *
 * - A repo with history (or a folder inside one) → registered as-is.
 * - Empty (or only macOS junk) → git init + placeholder commit + register.
 * - Has files, or is a repo with no commit yet → only with `initNonEmpty`, which
 *   the renderer sends after the user confirmed. Otherwise the reply carries
 *   `gitInit` describing what would happen. The user's files are committed only
 *   with `firstVersionPlanId`, which names the exact list they saw.
 */
async function initAndAddProject(params: { path: string; name?: string; initNonEmpty?: boolean; firstVersionPlanId?: string; autoConfigure?: boolean; boardCopy?: boolean }): Promise<
	{ ok: true; project: Project; gitInit?: GitInitOffer; autoConfigured?: AutoConfigureResult; boardCopyOffer?: BoardCopyOffer; storageKeptHome?: true; claudeFolder?: ClaudeFolderNotice } | AddProjectFailure
> {
	log.info("→ initAndAddProject", params);
	try {
		if (!isAbsolute(params.path) || !existsSync(params.path)) {
			return { ok: false, error: "Folder does not exist" };
		}
		if (!statSync(params.path).isDirectory()) {
			return { ok: false, error: "Path is not a folder" };
		}
		if (isInsideDev3Home(params.path)) {
			return { ok: false, error: "Cannot add a project inside the dev-3.0 data directory" };
		}

		if (!gitInstalled()) return { ok: false, error: GIT_MISSING_ERROR, notGitRepo: true, gitMissing: true };
		const offer = await probeGitInit(params.path);
		if (!offer) {
			if (await git.isGitRepo(params.path)) {
				log.info("initAndAddProject: folder is already a git repo — registering as-is");
				return addProjectImpl({ path: params.path, name: params.name, autoConfigure: params.autoConfigure, boardCopy: params.boardCopy });
			}
			return { ok: false, error: "This folder cannot be initialized: Git could not read the repository it belongs to" };
		}

		const silent = offer.mode === "init" && isEffectivelyEmpty(params.path);
		if (!silent && !params.initNonEmpty) {
			return {
				ok: false,
				error: offer.mode === "init"
					? "Folder is not empty and not a git repository. Pick an empty folder or an existing repo."
					: "This Git repository has no commits yet",
				gitInit: offer,
			};
		}

		let files: FirstVersionPlan["files"] = [];
		if (params.firstVersionPlanId) {
			const current = await planFirstVersion(params.path);
			if (!current.ok || current.plan.id !== params.firstVersionPlanId) {
				return { ok: false, error: "The files in this folder changed. Check the list again.", gitInit: offer, planChanged: true };
			}
			files = current.plan.files;
		}
		const initialized = await initGitInPlace(params.path, files);
		if (!initialized.ok) return initialized;

		log.info("initAndAddProject: initial commit created, registering project");
		const added = await addProjectImpl({ path: params.path, name: params.name, autoConfigure: params.autoConfigure, boardCopy: params.boardCopy });
		return added.ok && !silent ? { ...added, gitInit: initialized.offer } : added;
	} catch (err) {
		log.error("initAndAddProject failed", { error: String(err), params });
		return { ok: false, error: String(err) };
	}
}

async function removeProject(params: { projectId: string }): Promise<void> {
	log.info("→ removeProject", params);
	const projectSessionKey = `project-${params.projectId}`;
	if (pty.hasSession(projectSessionKey)) {
		pty.destroySession(projectSessionKey);
	}
	try {
		const project = await data.getProject(params.projectId);
		git.removeFetchCache(project.path);
	} catch {}
	await data.removeProject(params.projectId);
	// Best-effort: the project is already gone, so a failed unpin must not fail the removal.
	try {
		if (await spacesData.unpinRemovedProject(params.projectId)) await pushSpacesUpdated();
	} catch (err) {
		log.warn("removeProject: could not unpin its number key", { projectId: params.projectId, error: String(err) });
	}
	log.info("← removeProject done");
}

async function detectClonePaths(params: { projectId: string }): Promise<string[]> {
	log.info("→ detectClonePaths", { projectId: params.projectId });
	const project = await data.getProject(params.projectId);
	const { detectClonePaths: detect } = await import("../cow-clone");
	const paths = await detect(project.path);
	log.info("← detectClonePaths", { count: paths.length });
	return paths;
}

async function getChangelogs(): Promise<ChangelogEntry[]> {
	log.info("-> getChangelogs");

	let root = import.meta.dir ?? "";
	for (let i = 0; i < 20 && root; i++) {
		if (existsSync(join(root, "vite.config.ts"))) break;
		const parent = dirname(root);
		if (parent === root) break;
		root = parent;
	}

	const changeLogsDir = join(root, "change-logs");
	if (!existsSync(changeLogsDir)) {
		const prodJson = PATHS.VIEWS_FOLDER ? join(PATHS.VIEWS_FOLDER, "..", "changelog.json") : "";
		const metaDir = import.meta.dir ?? "";
		const devJson = metaDir ? join(metaDir, "..", "changelog.json") : "";
		const jsonPath = (prodJson && existsSync(prodJson)) ? prodJson : devJson;
		if (existsSync(jsonPath)) {
			const entries: ChangelogEntry[] = JSON.parse(await Bun.file(jsonPath).text());
			log.info("<- getChangelogs (from bundled JSON)", { count: entries.length });
			return entries;
		}
		if (BUNDLED_CHANGELOG.length > 0) {
			log.info("<- getChangelogs (from bundled TS data)", { count: BUNDLED_CHANGELOG.length });
			return BUNDLED_CHANGELOG;
		}
		log.info("<- getChangelogs (no change-logs dir, no bundled data)");
		return [];
	}

	const entries: ChangelogEntry[] = [];
	for (const year of readdirSync(changeLogsDir)) {
		const yearPath = join(changeLogsDir, year);
		if (!/^\d{4}$/.test(year)) continue;
		for (const month of readdirSync(yearPath)) {
			const monthPath = join(yearPath, month);
			if (!/^\d{2}$/.test(month)) continue;
			for (const day of readdirSync(monthPath)) {
				const dayPath = join(monthPath, day);
				if (!/^\d{2}$/.test(day)) continue;
				for (const file of readdirSync(dayPath)) {
					if (!file.endsWith(".md") || file === "README.md") continue;
					const basename = file.replace(/\.md$/, "");
					const dashIdx = basename.indexOf("-");
					if (dashIdx === -1) continue;
					const type = basename.slice(0, dashIdx);
					const slug = basename.slice(dashIdx + 1);
					const content = await Bun.file(join(dayPath, file)).text();

					const { credits, content: creditFree } = parseChangelogCredits(content);

					const shortMatch = content.match(/^Short:\s*(.+)$/im);
					const short = shortMatch ? shortMatch[1].trim() : undefined;

					const cleanContent = creditFree
						.replace(/^Short:\s*.+$/im, "")
						.trim();
					const firstSentence = cleanContent.split(/\.(?:\s|$)/)[0]?.trim() ?? slug;
					const title = firstSentence.length > 120
						? firstSentence.slice(0, 117) + "..."
						: firstSentence;
					const body = cleanContent && cleanContent !== title ? cleanContent : undefined;

					entries.push({
						date: `${year}-${month}-${day}`,
						type,
						slug,
						title: title || slug,
						...(body && { body }),
						...(short && { short }),
						...credits,
					});
				}
			}
		}
	}

	entries.sort((a, b) => b.date.localeCompare(a.date));
	log.info("<- getChangelogs", { count: entries.length });
	return entries;
}

/**
 * Dev-only simulator for the update-ready popover. Reruns the exact release-time
 * window logic (`selectReleaseWindow` + `buildUpdateChangelog`) against the local
 * `change-logs/` dir + git tags, so a developer can preview the next release's
 * "what's new" before shipping. Unlike the release build it counts UNCOMMITTED
 * work too (`git diff <tag>` + untracked), letting the dev preview before commit.
 */
async function previewUpdatePopover(): Promise<UpdatePopoverPreview> {
	log.info("-> previewUpdatePopover");
	const unavailable = (reason: string): UpdatePopoverPreview => ({
		available: false,
		reason,
		changelog: null,
		diagnostics: { prevTag: null, usedFallback: false, windowFiles: [], totalEntries: 0, includesUncommitted: true, mergedPRs: 0 },
	});

	let root = import.meta.dir ?? "";
	for (let i = 0; i < 20 && root; i++) {
		if (existsSync(join(root, "vite.config.ts"))) break;
		const parent = dirname(root);
		if (parent === root) break;
		root = parent;
	}
	if (!root || !existsSync(join(root, "change-logs"))) return unavailable("no-change-logs-dir");

	const gitOut = (args: string[]): string | null => {
		try {
			const proc = spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "ignore" });
			if (proc.exitCode !== 0) return null;
			return proc.stdout.toString().trim();
		} catch {
			return null;
		}
	};
	if (gitOut(["rev-parse", "--is-inside-work-tree"]) !== "true") return unavailable("not-a-git-repo");

	const entries = await getChangelogs();

	const prevTag = resolvePrevTag(
		gitOut(["tag", "--sort=-creatordate", "--merged", "HEAD"]) ?? "",
		gitOut(["tag", "--points-at", "HEAD"]) ?? "",
	);

	// Changed changelog files since prevTag INCLUDING uncommitted work: `git diff
	// <tag>` (no HEAD) covers committed + staged + unstaged tracked files;
	// ls-files --others adds brand-new files not yet `git add`ed.
	const changedPaths: string[] = [];
	if (prevTag) {
		changedPaths.push(...(gitOut(["diff", "--name-only", prevTag, "--", "change-logs"]) ?? "").split("\n"));
		changedPaths.push(...(gitOut(["ls-files", "--others", "--exclude-standard", "--", "change-logs"]) ?? "").split("\n"));
	}
	const changedKeys = changedKeysFromPaths(changedPaths);

	// Squash-merged PRs shipped since the tag — a fun "how much landed" number.
	const mergedPRs = prevTag
		? countMergedPrs((gitOut(["log", `${prevTag}..HEAD`, "--pretty=%s"]) ?? "").split("\n"))
		: 0;

	const usedFallback = entries.filter((e) => changedKeys.has(changelogEntryKey(e))).length === 0;
	const windowEntries = selectReleaseWindow(entries, changedKeys);
	log.info("<- previewUpdatePopover", { prevTag, window: windowEntries.length, usedFallback, mergedPRs });
	return {
		available: true,
		changelog: buildUpdateChangelog(windowEntries),
		diagnostics: {
			prevTag,
			usedFallback,
			windowFiles: windowEntries.map((e) => `${e.type}-${e.slug}`),
			totalEntries: entries.length,
			includesUncommitted: true,
			mergedPRs,
		},
	};
}

/** null = no image on the clipboard; throws when there is one that cannot be saved. */
async function pasteClipboardImage(params: { projectId: string }): Promise<{ path: string } | null> {
	log.info("→ pasteClipboardImage", { projectId: params.projectId.slice(0, 8) });
	const { formats, image: clipboardData } = await readHostClipboardImage();
	if (!formats.includes("image")) {
		log.info("← pasteClipboardImage: no image in clipboard");
		return null;
	}
	if (!clipboardData || clipboardData.length === 0) {
		log.warn("← pasteClipboardImage: clipboardReadImage returned empty");
		throw new Error("The clipboard reports an image but it could not be read");
	}
	// Windows hands back raw CF_DIB bytes, not PNG — convert before saving.
	const converted = clipboardImageToPng(clipboardData);
	if (!converted.ok) {
		log.warn("← pasteClipboardImage: clipboard bytes are not a usable image", {
			reason: converted.reason,
			len: clipboardData.length,
			head: Array.from(clipboardData.subarray(0, 8)),
		});
		throw new Error("The clipboard image is not in a format that can be saved");
	}
	return saveUploadedFile(params.projectId, converted.png, { mimeType: "image/png" });
}

async function uploadImageBase64(params: { projectId: string; base64: string; filename?: string; mimeType?: string }): Promise<{ path: string } | null> {
	return uploadFileBase64(params);
}

async function uploadFileBase64(params: { projectId: string; base64: string; filename?: string; mimeType?: string }): Promise<{ path: string } | null> {
	log.info("→ uploadFileBase64", {
		projectId: params.projectId.slice(0, 8),
		len: params.base64.length,
		filename: params.filename,
	});
	const fileData = Buffer.from(params.base64, "base64");
	if (fileData.length > MAX_UPLOAD_BYTES) {
		log.warn("← uploadFileBase64: payload too large", { len: fileData.length });
		throw new Error("File too large (max 100 MB)");
	}
	if (fileData.length === 0) {
		log.warn("← uploadFileBase64: empty file data");
		return null;
	}
	return saveUploadedFile(params.projectId, fileData, {
		filename: params.filename,
		mimeType: params.mimeType,
	});
}

async function resolveDroppedFilePath(params: DroppedFile): Promise<string | null> {
	const path = resolveDragPath(params);
	log.info("← resolveDroppedFilePath", { resolved: path !== null });
	return path;
}

async function readImageBase64(params: { path: string }): Promise<{ dataUrl: string } | null> {
	log.info("→ readImageBase64", { path: params.path });
	if (!isFullyQualifiedPath(params.path, process.platform)) {
		log.warn("← readImageBase64: invalid path, rejected");
		return null;
	}
	try {
		const file = Bun.file(params.path);
		if (!(await file.exists())) {
			log.warn("← readImageBase64: file not found");
			return null;
		}
		const buffer = await file.arrayBuffer();
		const base64 = Buffer.from(buffer).toString("base64");
		const ext = params.path.split(".").pop()?.toLowerCase() ?? "png";
		const mimeMap: Record<string, string> = {
			png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
			gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml",
			mp4: "video/mp4", webm: "video/webm",
		};
		const mime = mimeMap[ext] ?? "image/png";
		return { dataUrl: `data:${mime};base64,${base64}` };
	} catch (err) {
		log.error("readImageBase64 failed", { error: String(err) });
		return null;
	}
}

async function getSharedMediaUrl(params: { path: string }): Promise<{ url: string; path: string } | null> {
	const path = sharedMediaUrlPath(params.path);
	if (!path) {
		log.warn("← getSharedMediaUrl: not a stored clip, rejected");
		return null;
	}
	return { url: ptyHttpUrl(pty.getPtyPort(), path), path };
}

async function getFileMediaUrl(params: { path: string }): Promise<{ url: string; path: string }> {
	const path = await mintPreviewMediaLink(params.path);
	return { url: ptyHttpUrl(pty.getPtyPort(), path), path };
}

async function readArtifactContent(params: { artifact: SharedArtifact }) {
	return { ...loadSharedArtifactContent(params.artifact), downloadKind: sharedArtifactDownloadKind(params.artifact) };
}

async function readArtifactDownload(params: { artifact: SharedArtifact }) {
	return loadSharedArtifactDownload(params.artifact);
}

async function openArtifactInBrowser(params: { artifact: SharedArtifact }): Promise<void> {
	const path = sharedArtifactHtmlPath(params.artifact);
	log.info("→ openArtifactInBrowser", { path });
	Utils.openPath(path);
}

/** Remote-mode counterpart of {@link openArtifactInBrowser}: a sandboxed tab link over the stored artifact. */
async function createArtifactLink(params: { artifact: SharedArtifact }): Promise<{ viewUrl: string }> {
	const scope = sharedArtifactLinkScope(params.artifact);
	log.info("→ createArtifactLink", { root: scope.kind === "dir" ? scope.root : scope.path });
	return { viewUrl: mintFileLink(scope) };
}

async function openImageFile(params: { path: string }): Promise<void> {
	log.info("→ openImageFile", { path: params.path });
	if (!isFullyQualifiedPath(params.path, process.platform)) {
		throw new Error("Invalid file path");
	}
	Utils.openPath(params.path);
}

async function revealImageFile(params: { path: string }): Promise<void> {
	log.info("→ revealImageFile", { path: params.path });
	if (!isFullyQualifiedPath(params.path, process.platform)) {
		throw new Error("Invalid file path");
	}
	if (!existsSync(params.path)) throw new Error("File not found");
	Utils.showItemInFolder(params.path);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The renderer converts to PNG first: the native clipboard takes PNG only, and WKWebView's own clipboard write loses the click gesture across that async step. */
async function copyImageToClipboard(params: { pngBase64: string }): Promise<void> {
	const bytes = new Uint8Array(Buffer.from(params.pngBase64, "base64"));
	if (bytes.length < PNG_SIGNATURE.length || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) {
		throw new Error("Not a PNG image");
	}
	log.info("→ copyImageToClipboard", { bytes: bytes.length });
	Utils.clipboardWriteImage(bytes);
}

async function openFolder(params: { path: string }): Promise<void> {
	log.info("→ openFolder", { path: params.path });
	if (!isFullyQualifiedPath(params.path, process.platform)) {
		throw new Error("Invalid folder path");
	}
	Utils.openPath(params.path);
}

async function openSystemSettings(params: { pane: "fullDiskAccess" }): Promise<{ ok: boolean }> {
	log.info("→ openSystemSettings", { pane: params.pane, platform: process.platform });
	if (process.platform !== "darwin") {
		log.warn("openSystemSettings: ignored on non-darwin platform", { platform: process.platform });
		return { ok: false };
	}
	const urls: Record<string, string> = {
		fullDiskAccess: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
	};
	const url = urls[params.pane];
	if (!url) {
		log.warn("openSystemSettings: unknown pane", { pane: params.pane });
		return { ok: false };
	}
	Utils.openExternal(url);
	return { ok: true };
}

/** macOS opens this file, never read here, only for a process that has Full Disk Access; asking shows no prompt. */
const FULL_DISK_ACCESS_PROBE = "/Library/Application Support/com.apple.TCC/TCC.db";

async function hasFullDiskAccess(): Promise<{ granted: boolean }> {
	try {
		closeSync(openSync(FULL_DISK_ACCESS_PROBE, "r"));
		return { granted: true };
	} catch {
		return { granted: false };
	}
}

async function getStuckPreparationThresholdMs(): Promise<{ ms: number }> {
	const raw = process.env.DEV3_STUCK_PREP_THRESHOLD_SEC;
	if (raw) {
		const sec = Number.parseFloat(raw);
		if (Number.isFinite(sec) && sec > 0) {
			return { ms: Math.round(sec * 1000) };
		}
		log.warn("getStuckPreparationThresholdMs: invalid DEV3_STUCK_PREP_THRESHOLD_SEC, using default", { raw });
	}
	return { ms: STUCK_PREPARATION_THRESHOLD_MS };
}

/**
 * Locate the Zed CLI binary. Launching Zed via `open -a Zed <path>` reuses the
 * already-running window and swaps its project, so opening worktree B replaces
 * worktree A. The Zed CLI's `-n` flag is the only way to force a new window per
 * worktree — but `-n` is a CLI flag `open` can't pass, so we must invoke the CLI
 * directly. Prefer a binary on a common PATH location, then the `cli` bundled
 * inside the app. Returns null if none is found (caller falls back to `open -a`).
 */
function resolveZedCli(): string | null {
	const candidates = [
		"/usr/local/bin/zed",
		join(homedir(), ".local/bin/zed"),
		"/opt/homebrew/bin/zed",
		"/Applications/Zed.app/Contents/MacOS/cli",
		join(homedir(), "Applications/Zed.app/Contents/MacOS/cli"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

/**
 * The apps a path may open in: the built-in defaults, then the user's own from Settings. The user's are
 * filtered again here, because an older dev3 on the machine writes the same file without checking them.
 */
async function knownExternalApps(): Promise<ExternalApp[]> {
	const settings = await loadSettings();
	return [...DEFAULT_EXTERNAL_APPS, ...launchableExternalApps(settings.externalApps ?? [])];
}

/**
 * Opens `path` in a known app, named by its id. Only an id the defaults or the user's settings define
 * can launch anything: the renderer, and any plugin in it, never names an arbitrary app.
 */
async function openInApp(params: { appId: string; path: string }): Promise<void> {
	log.info("→ openInApp", { appId: params.appId, path: params.path });
	if (!isFullyQualifiedPath(params.path, process.platform)) {
		throw new Error("Invalid path");
	}
	const app = (await knownExternalApps()).find((candidate) => candidate.id === params.appId);
	if (!app) {
		throw new Error("Unknown app");
	}
	const appName = app.macAppName;
	if (appName === "Finder") {
		spawn(["open", params.path], { stdout: "ignore", stderr: "ignore" });
		return;
	}
	// Zed reuses its current window when opened via `open -a`; use the Zed CLI's
	// `-n` flag to give each worktree its own window. Fall back to `open -a` when
	// the CLI binary can't be located.
	if (appName === "Zed") {
		const zedCli = resolveZedCli();
		if (zedCli) {
			spawn([zedCli, "-n", params.path], { stdout: "ignore", stderr: "ignore" });
			return;
		}
	}
	spawn(["open", "-a", appName, params.path], { stdout: "ignore", stderr: "ignore" });
}

async function getAvailableApps(): Promise<ExternalApp[]> {
	log.info("→ getAvailableApps");
	const allApps = await knownExternalApps();

	const checks = allApps.map(async (app): Promise<ExternalApp | null> => {
		if (app.id === "finder" || app.id === "terminal") return app;
		if (!app.macAppName) return null;
		try {
			const proc = spawn(["open", "-Ra", app.macAppName], { stdout: "ignore", stderr: "ignore" });
			const code = await proc.exited;
			return code === 0 ? app : null;
		} catch {
			return null;
		}
	});
	const results = (await Promise.all(checks)).filter((app): app is ExternalApp => app !== null);
	log.info("← getAvailableApps", { count: results.length, apps: results.map((app) => app.name) });
	return results;
}

async function getTipState(): Promise<TipState> {
	return data.loadTipState();
}

async function updateTipState(params: Partial<TipState>): Promise<TipState> {
	return data.saveTipState(params);
}

async function resetTipState(): Promise<TipState> {
	return data.resetTipState();
}

async function checkCaffeinateAvailable(): Promise<{ available: boolean }> {
	log.info("→ checkCaffeinateAvailable");
	const { isCaffeinateAvailable } = await import("../caffeinate");
	const available = isCaffeinateAvailable();
	log.info("← checkCaffeinateAvailable", { available });
	return { available };
}

async function checkCanaryChannelAvailable(): Promise<{ available: boolean }> {
	const { hostPublishesCanary } = await import("../settings");
	return { available: hostPublishesCanary() };
}

async function checkPrOriginTaskLinkSupported(): Promise<{ supported: boolean }> {
	const { deepLinkSchemeRegistered } = await import("../../shared/deep-link");
	return { supported: deepLinkSchemeRegistered(process.platform) };
}

async function getFreezeDiagnosticsStatus(): Promise<{ supported: boolean; running: boolean; directory: string }> {
	const { freezeDiagnosticsDirectory, freezeDiagnosticsRunning, freezeDiagnosticsSupported } =
		await import("../freeze-diagnostics");
	return {
		supported: freezeDiagnosticsSupported(),
		running: freezeDiagnosticsRunning(),
		directory: freezeDiagnosticsDirectory(),
	};
}

async function getPreventSleepState(): Promise<{ enabled: boolean; available: boolean; forcedByRemote: boolean }> {
	const { isCaffeinateAvailable, isPreventSleepEnabled } = await import("../caffeinate");
	const { isRemoteAccessActive } = await import("../remote-access-server");
	const available = isCaffeinateAvailable();
	const forcedByRemote = isRemoteAccessActive();
	const enabled = isPreventSleepEnabled();
	log.info("← getPreventSleepState", { enabled, available, forcedByRemote });
	return { enabled, available, forcedByRemote };
}

async function setPreventSleep(params: { enabled: boolean }): Promise<{ enabled: boolean }> {
	log.info("→ setPreventSleep", { enabled: params.enabled });
	const { loadSettings, saveSettings } = await import("../settings");
	const settings = await loadSettings();
	settings.preventSleepWhileRunning = params.enabled;
	await saveSettings(settings);
	// Re-evaluate immediately so the inhibit process starts/stops without
	// waiting for the next resource-monitor poll cycle.
	const { updateCaffeinateState } = await import("../caffeinate");
	const { isRemoteAccessActive } = await import("../remote-access-server");
	updateCaffeinateState(isRemoteAccessActive());
	return { enabled: params.enabled };
}

async function copyTerminalSelection(params: { taskId: string; text: string; mouseTracking: boolean }): Promise<{ ok: boolean; tool: string | null }> {
	if (!params.text) return { ok: false, tool: null };
	if (process.env.DEV3_HEADLESS === "1") return { ok: false, tool: null };
	const tool = writeSystemClipboard(params.text);
	log.info("terminal selection copied through backend", {
		taskId: params.taskId.slice(0, 8),
		len: params.text.length,
		mouseTracking: params.mouseTracking,
		tool,
	});
	return { ok: Boolean(tool), tool };
}

export const appHandlers = {
	interfaceOnboarding,
	logRendererError,
	logRendererDiagnostic,
	isOptionKeyDown,
	rendererHeartbeat: (beat: RendererBeat) => {
		recordRendererHeartbeat(beat);
		recordClientBeat(beat);
		recordHeldAgentRequests(beat.clientId, beat.heldRequestIds);
	},
	rendererHeartbeatStop: ({ clientId }: { clientId: string }) => {
		forgetRendererClient(clientId);
		forgetClientBeat(clientId);
		// Its held requests stay held until their lease runs out: a reload says goodbye too.
	},
	reportPageMemoryCounters: ({ clientId, counters }: { clientId: string; counters: unknown }) => {
		const clean = sanitizePageMemoryCounters(counters);
		if (clean && typeof clientId === "string") recordPageMemoryCounters(clientId.slice(0, 16), clean);
	},
	consumeArtifactFreezeNotice: () => consumeArtifactFreezeNotice(),
	consumeRunningPeerNotice: () => consumeRunningPeerNotice(),
	quitApp,
	getQuitWork: quitWork,
	getLaunchLocationIssue,
	moveAppToApplications,
	requestQuit,
	consumePendingQuitDialog,
	ackQuitDialog: async () => ackQuitDialog(),
	consumePendingDeepLinkNav,
	resolveDeepLinkNav,
	resolveTaskPrRef,
	previewTaskPrRef,
	previewGitHubRef,
	openNewWindow,
	hideApp,
	setWindowForeground,
	setWindowTitleContext,
	setTerminalFocus: setTerminalFocusHandler,
	setActiveContext: setActiveContextHandler,
	setAttentionWords: async (params: { words: AttentionWords | null }) => setAttentionWords(params),
	getAutoHibernateSuggestion: async () => getAutoHibernateSuggestion(),
	presentAutoHibernateSuggestion: async (params: { id: string }) => presentAutoHibernateSuggestion(params.id),
	respondAutoHibernateSuggestion,
	setStreamerPrivacy: setStreamerPrivacyHandler,
	ping,
	updateMenuContext,
	getProjects,
	reorderProjects,
	listDirectory,
	listAgentSkills,
	addProject: (params: { path: string; name?: string; gitWorkflow?: boolean; autoConfigure?: boolean; boardCopy?: boolean }) => addProjectImpl(params, { offerGitInit: true }),
	restoreBoardCopy: (params: { projectId: string }) => restoreBoardCopy(params.projectId),
	inspectPickedFolder: (params: { path: string }) => inspectPickedFolder(params.path),
	makeSampleFolder,
	startFirstJob,
	createSandboxProject,
	addVirtualProject,
	cloneAndAddProject,
	createDirectory,
	initAndAddProject,
	planFirstVersion: (params: { path: string }) => planFirstVersion(params.path),
	removeProject,
	detectClonePaths,
	getChangelogs,
	previewUpdatePopover,
	pasteClipboardImage,
	uploadFileBase64,
	resolveDroppedFilePath,
	uploadImageBase64,
	readImageBase64,
	getSharedMediaUrl,
	getFileMediaUrl,
	readArtifactContent,
	readArtifactDownload,
	openArtifactInBrowser,
	createArtifactLink,
	openImageFile,
	revealImageFile,
	copyImageToClipboard,
	openFolder,
	openInApp,
	openSystemSettings,
	getStuckPreparationThresholdMs,
	hasFullDiskAccess,
	getAvailableApps,
	getTipState,
	updateTipState,
	resetTipState,
	checkCaffeinateAvailable,
	checkCanaryChannelAvailable,
	checkPrOriginTaskLinkSupported,
	getFreezeDiagnosticsStatus,
	getPreventSleepState,
	setPreventSleep,
	copyTerminalSelection,
};
