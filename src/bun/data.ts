import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { cp, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { HARNESS_TASKS_FILE_NAME, TASKS_FILE_NAME, storesInProject } from "../shared/project-storage";
import { qualifyRefsFor, renumberSelfRefs } from "../shared/task-refs";
import { qualifyPathsFor } from "../shared/path-refs";
import { writerOnly } from "./path-ref-resolve";
import { liveProjectDataDir, liveStorage } from "./project-storage-live";
import type { Project, ProjectFocus, Task, TaskHistoryChange, TaskHistoryEntry, TaskMovement, TaskOrigin, TaskPriority, TaskStatus, TaskType, TipState } from "../shared/types";
import { appendTaskMovement, DEFAULT_PRIORITY, DEFAULT_REVIEW_AGENT_ID, getTaskOverview, getTaskTitle, isCoordinatorTask, isStatusGuardBlocked, remapColumnAgents, titleFromDescription } from "../shared/types";
import {
	decodeTerminalBackend,
	isTerminalBackendIdentity,
	TERMINAL_BACKEND_FIELD,
	type TerminalBackendDecodeResult,
	type TerminalBackendIdentity,
} from "../shared/terminal-backend-identity";
import { createLogger } from "./logger";
import { DEV3_HOME, OPS_DIR } from "./paths";
import { stampTaskIndex, taskIndexOf, taskIndexPath } from "../shared/task-context-index";
import { atomicWriteFile } from "./atomic-write";
import { shareBoardWrite, type UnsavedBoard } from "./board-change-queue";
import { readBoard, resetBoardCache, tasksInMemory, writeBoard, type WrittenBoard } from "./board-file-cache";
import { detectClonePaths } from "./cow-clone";
import { withFileLock } from "./file-lock";
import { persistTaskBlobs, splitTaskBlobs } from "./task-blobs";
import { readNewTaskTerminalBackendPreference } from "./terminal-backend-preference";
import { protectedStateFile, snapshotStateFile, writeHourlySnapshot } from "./state-backup";
import { projectSlug } from "./git";
import { isHiddenHarnessTask, isOwnHarnessEnabled, rememberHarnessTaskIds } from "./harness-visibility";
import { subscriptionsAtStart } from "./harness/provider-defaults";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, dev3ConfigId, type Dev3Mode, isDev3Variant, isUnstartedTask, parseDev3ConfigId } from "../shared/dev3-agent";
import { listHarnessAccounts } from "./harness/accounts";
import { coordinatorDev3Config } from "../shared/coordinator-launch";
import { legacyHarnessApprovalsOn } from "./harness-approvals-setting";
import { loadSettingsSync } from "./settings";
import { traceBlocking } from "./stall-breadcrumbs";
import { recordProjectAdded, recordTaskCompleted, recordTaskCreated } from "./work-events";
import type { LaunchSource, TaskSource } from "../shared/telemetry-agent";
import { OWN_AGENT_FULL_NAME, OWN_AGENT_OFF } from "../shared/own-agent-name";

const log = createLogger("data");

const PROJECTS_FILE = `${DEV3_HOME}/projects.json`;
// Virtual ("Operations") boards live in a SEPARATE file (rule-5 parallel-path
// pattern from AGENTS.md) so older app versions never read it and stay blind to
// the feature — `projects.json` remains 100% valid for them.
const VIRTUAL_PROJECTS_FILE = `${DEV3_HOME}/virtual-projects.json`;
const PROJECTS_BACKUP_RETENTION_DAYS = 7;
const PROJECTS_BACKUP_FILE_PATTERN = /^projects-\d{4}-\d{2}-\d{2}\.json\.bak$/;
const TASK_BACKUPS_DIR = "tasks-backups";
const TASK_BACKUP_RETENTION_HOURS = 72;
// `name` is display-only: `path` is deliberately absent, so a rename never moves
// a data dir, worktree dir or slug (AGENTS.md on-disk invariants).
type ProjectUpdates = Partial<Pick<Project, "name" | "setupScript" | "setupScriptLaunchMode" | "devScript" | "cleanupScript" | "defaultBaseBranch" | "githubAuthHost" | "githubAuthLogin" | "clonePaths" | "extraClonePaths" | "labels" | "customColumns" | "columnOrder" | "autoReviewEnabled" | "peerReviewEnabled" | "sparseCheckoutEnabled" | "sparseCheckoutPaths" | "sparseCheckoutExclude" | "extraFolders" | "builtinColumnAgents" | "customStatusLabels" | "sensitive" | "autoAccountExclusions" | "gitWorkflow" | "reviewModePrompt" | "coordinatorPrompt" | "artifactTemplate" | "artifactTemplatePath" | "env" | "conversationImportOfferedAt" | "boardCopy" | "boardCopyMessages" | "storageRoot">>;

type BoardChangeListener = (projectId: string | null) => void;
const boardChangeListeners = new Set<BoardChangeListener>();

/**
 * Called after every task-store save (with its project id) and every
 * project-list save (null: any project may have changed). The board copy
 * follows the board through this; a listener's error never reaches a save.
 */
export function onBoardChanged(listener: BoardChangeListener): () => void {
	boardChangeListeners.add(listener);
	return () => boardChangeListeners.delete(listener);
}

function notifyBoardChanged(projectId: string | null): void {
	for (const listener of boardChangeListeners) {
		try {
			traceBlocking("board change", () => listener(projectId));
		} catch (err) {
			log.warn("Board change listener failed", { error: String(err) });
		}
	}
}

export class DataFileReadError extends Error {
	override name = "DataFileReadError";

	constructor(
		message: string,
		public readonly filePath: string,
		public readonly operation: "projects" | "tasks",
		options?: { cause?: unknown },
	) {
		super(message, options);
	}
}

function tasksFile(project: Project): string {
	return `${liveProjectDataDir(project)}/${TASKS_FILE_NAME}`;
}

function harnessTasksFile(project: Project): string {
	return `${liveProjectDataDir(project)}/${HARNESS_TASKS_FILE_NAME}`;
}

/**
 * Lock the project's tasks file and run `fn`. A storage switch can move the file
 * while a caller waits on the old lock; it then retries on the new one.
 */
export async function withTasksLock<T>(project: Project, fn: () => Promise<T>): Promise<T> {
	for (;;) {
		const file = tasksFile(project);
		const outcome = await withFileLock(file, async () => (tasksFile(project) === file ? { value: await fn() } : null));
		if (outcome) return outcome.value;
	}
}

/**
 * As {@link withTasksLock}, but changes that wait at the same moment share one write. Only for an `fn` that loads and
 * saves through the board it is given and does nothing after the save: the file changes later.
 */
async function withSharedTasksWrite<T>(project: Project, fn: (board: UnsavedBoard) => Promise<T>): Promise<T> {
	for (;;) {
		const file = tasksFile(project);
		const outcome = await shareBoardWrite(file, async (board) => (tasksFile(project) === file ? { value: await fn(board) } : null));
		if (outcome) return outcome.value;
	}
}

export function deriveTaskBaseBranch(project: Project, existingBranch?: string | null): string {
	const normalizedExistingBranch = existingBranch?.trim()
		.replace(/^refs\/remotes\//, "")
		.replace(/^origin\//, "");
	return normalizedExistingBranch || project.defaultBaseBranch;
}

function ensureDir(filePath: string): void {
	const dir = filePath.slice(0, filePath.lastIndexOf("/"));
	mkdirSync(dir, { recursive: true });
}

// ---- Read cache (inode/mtime/size keyed) ----
//
// Background pollers re-read projects.json multiple times per second (tasks.json has
// its own cache in board-file-cache.ts, which mutators use too).
// Caching the parsed result and validating it with a cheap stat() avoids re-reading
// and re-parsing megabytes of JSON when the file hasn't changed. stat() is taken
// BEFORE readFile so a concurrent write can only over-invalidate, never serve stale.
// Cache hits return shallow copies; mutators bypass the cache and saves invalidate it,
// so callers of the public load APIs must treat results as read-only snapshots.
//
// The identity includes the inode and nanosecond mtime, not just millisecond mtime
// and size: every write here lands via atomicWriteFile's rename(), which always
// produces a NEW inode, so a same-size rewrite can never be mistaken for the cached
// file — including a rewrite by another app instance within the same millisecond.

interface FileIdentity {
	mtimeNs: bigint;
	size: bigint;
	ino: bigint;
}

interface FileCacheEntry<T> extends FileIdentity {
	value: T[];
}

const projectsCache = new Map<string, FileCacheEntry<Project>>();
const virtualProjectsCache = new Map<string, FileCacheEntry<Project>>();
const legacyHarnessCache = new Map<string, FileIdentity & { legacy: LegacyHarnessFile }>();
/** Boards as {@link writeTasks} left them: no task of theirs holds anything for its sidecar. */
const splitBoards = new WeakSet<readonly Task[]>();
/** Boards with no dev3 task to complete and no dangling column, by the columns they were checked against. */
const soundBoards = new WeakMap<readonly Task[], string>();
/** The CLI index of the board last saved to a file: a status change alters none of its rows. */
const indexedBoards = new Map<string, { tasks: readonly Task[]; index: Buffer }>();
/** The board whose dev3 tasks the push seam knows, per project. */
const rememberedBoards = new Map<string, readonly Task[]>();

function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
	return a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.size === b.size;
}

const identityFields = ({ mtimeNs, size, ino }: FileIdentity): FileIdentity => ({ mtimeNs, size, ino });

async function fileIdentity(file: string): Promise<FileIdentity | null> {
	try {
		return identityFields(await stat(file, { bigint: true }));
	} catch {
		return null;
	}
}

/** Which `tasks.json` is saved now, for a caller that must compare with no await; null when there is none. */
export function tasksFileStamp(project: Project): string | null {
	try {
		return Object.values(identityFields(statSync(tasksFile(project), { bigint: true }))).join(":");
	} catch {
		return null;
	}
}

async function cacheLookup<T>(
	cache: Map<string, FileCacheEntry<T>>,
	file: string,
): Promise<{ hit: T[] | null; stat: FileIdentity | null }> {
	const fileStat = await fileIdentity(file);
	if (!fileStat) return { hit: null, stat: null };
	const entry = cache.get(file);
	if (entry && sameFileIdentity(entry, fileStat)) {
		return { hit: entry.value.map((item) => ({ ...item })), stat: fileStat };
	}
	return { hit: null, stat: fileStat };
}

/** Test-only: clear in-memory read caches. */
export function _resetDataCaches(): void {
	projectsCache.clear();
	virtualProjectsCache.clear();
	legacyHarnessCache.clear();
	indexedBoards.clear();
	rememberedBoards.clear();
	resetBoardCache();
}

// ---- Projects (raw internal helpers — no locking) ----

function toDataFileReadError(
	filePath: string,
	operation: "projects" | "tasks",
	err: unknown,
): DataFileReadError {
	const reason = err instanceof Error ? err.message : String(err);
	return new DataFileReadError(
		`Failed to load ${operation} from ${filePath}: ${reason}`,
		filePath,
		operation,
		{ cause: err },
	);
}

async function rawLoadAllProjects(options?: { strict?: boolean; persistMigrations?: boolean }): Promise<Project[]> {
	// Mutators (strict/persistMigrations) always read fresh from disk.
	const useCache = !options?.strict && !options?.persistMigrations;
	let preReadStat: FileIdentity | null = null;
	if (useCache) {
		const { hit, stat: st } = await cacheLookup(projectsCache, PROJECTS_FILE);
		if (hit) return hit;
		preReadStat = st;
	}
	log.debug("Loading all projects", { file: PROJECTS_FILE });
	try {
		const projects = JSON.parse(await readFile(PROJECTS_FILE, "utf8")) as Project[];
		// Backfill labels for projects created before this field existed
		let needsSave = false;
		for (const project of projects) {
			if ((project as any).labels === undefined) {
				project.labels = [];
			}
			if ((project as any).customColumns === undefined) {
				project.customColumns = [];
			}
			// Migrate away from legacy `say` cleanup scripts (was the old default)
			if (project.cleanupScript && /^\s*say\s+/i.test(project.cleanupScript)) {
				project.cleanupScript = "";
				needsSave = true;
			}
			// Migrate legacy aiReview → builtinColumnAgents
			const legacy = (project as any).aiReview;
			if (legacy && !project.builtinColumnAgents) {
				if (legacy.enabled !== false) {
					project.builtinColumnAgents = {
						"review-by-ai": {
							agentId: legacy.agentId ?? DEFAULT_REVIEW_AGENT_ID,
							configId: legacy.configId ?? "",
							prompt: legacy.reviewPrompt ?? "",
						},
					};
				}
				delete (project as any).aiReview;
				needsSave = true;
			}
			// Rewrite column-agent presets whose id no longer exists (e.g. the removed
			// "claude-bypass-sonnet"), which would otherwise resolve to a random preset.
			const remapped = remapColumnAgents(project.builtinColumnAgents);
			if (remapped !== project.builtinColumnAgents) {
				project.builtinColumnAgents = remapped;
				needsSave = true;
			}
		}
		if (needsSave && options?.persistMigrations) {
			log.info("Migrated legacy 'say' cleanup scripts, saving projects");
			await rawSaveProjects(projects);
		}
		log.info(`Loaded ${projects.length} project(s) (including deleted)`);
		if (useCache && preReadStat) {
			projectsCache.set(PROJECTS_FILE, { ...preReadStat, value: projects.map((p) => ({ ...p })) });
		}
		return projects;
	} catch (err: any) {
		if (err.code === "ENOENT") {
			log.info("No projects file yet, returning empty list");
			return [];
		}
		log.error("Failed to load projects", { error: String(err) });
		if (options?.strict) {
			throw toDataFileReadError(PROJECTS_FILE, "projects", err);
		}
		return [];
	}
}

async function rawSaveProjects(projects: Project[]): Promise<void> {
	log.debug("Saving projects", { count: projects.length, file: PROJECTS_FILE });
	ensureDir(PROJECTS_FILE);
	await backupProjectsDaily().catch((err) => {
		log.warn("Failed to write daily projects backup (non-fatal)", { err });
	});
	await backupProjectsHourly().catch((err) => {
		log.warn("Failed to write hourly projects backup (non-fatal)", { err });
	});
	await atomicWriteFile(PROJECTS_FILE, JSON.stringify(projects, null, 2));
	projectsCache.delete(PROJECTS_FILE);
	log.info(`Saved ${projects.length} project(s)`);
	notifyBoardChanged(null);
}

/**
 * Snapshot projects.json to projects-YYYY-MM-DD.json.bak (once per day) and
 * prune snapshots beyond the retention window. Called before every save and
 * once at app startup. Writes new sibling files only — never moves or renames
 * anything under ~/.dev3.0/ (see on-disk layout invariants in AGENTS.md).
 */
export async function backupProjectsDaily(now: Date = new Date()): Promise<void> {
	let currentContent: string;
	try {
		currentContent = await readFile(PROJECTS_FILE, "utf8");
	} catch (err: any) {
		if (err.code === "ENOENT") return;
		throw err;
	}

	const backupFile = `${DEV3_HOME}/projects-${now.toISOString().slice(0, 10)}.json.bak`;
	try {
		await readFile(backupFile, "utf8");
	} catch (err: any) {
		if (err.code !== "ENOENT") throw err;
		await writeFile(backupFile, currentContent);
		log.info("Wrote daily projects backup", { file: backupFile });
	}

	const backupFiles = (await readdir(DEV3_HOME))
		.filter((entry) => PROJECTS_BACKUP_FILE_PATTERN.test(entry))
		.sort();
	for (const staleFile of backupFiles.slice(0, Math.max(0, backupFiles.length - PROJECTS_BACKUP_RETENTION_DAYS))) {
		await unlink(`${DEV3_HOME}/${staleFile}`);
	}
}

/**
 * Hourly safety snapshot of the project list, plus its un-evictable good copy.
 *
 * The scheme itself lives in `state-backup.ts`, where every other file of user
 * state shares it; this stays as the pre-write hook on the save path, which the
 * timer-driven files do not have.
 */
export async function backupProjectsHourly(now: Date = new Date()): Promise<void> {
	await snapshotStateFile(protectedStateFile("projects"), now);
}

// ---- Projects (public API — all mutators use file lock) ----

/** Load active (non-deleted) projects. */
export async function loadProjects(): Promise<Project[]> {
	const all = await rawLoadAllProjects();
	return all.filter((p) => !p.deleted);
}

/** Whether anybody added a project here, removed ones included. Throws when the list cannot be read. */
export async function everAddedProject(): Promise<boolean> {
	return (await rawLoadAllProjects({ strict: true })).length > 0;
}

export async function saveProjects(projects: Project[]): Promise<void> {
	await withFileLock(PROJECTS_FILE, () => rawSaveProjects(projects));
}

// ---- Virtual ("Operations") projects ----
//
// Stored in a SEPARATE virtual-projects.json so older app versions never see
// them (forward-compat). Tasks are NOT special-cased: they live at
// data/<projectSlug(path)>/tasks.json exactly like git projects, so the entire
// task data layer (loadTasks/saveTasks) works unchanged.

async function rawLoadAllVirtualProjects(options?: { strict?: boolean }): Promise<Project[]> {
	const useCache = !options?.strict;
	let preReadStat: FileIdentity | null = null;
	if (useCache) {
		const { hit, stat: st } = await cacheLookup(virtualProjectsCache, VIRTUAL_PROJECTS_FILE);
		if (hit) return hit;
		preReadStat = st;
	}
	try {
		const projects = JSON.parse(await readFile(VIRTUAL_PROJECTS_FILE, "utf8")) as Project[];
		for (const project of projects) {
			project.kind = "virtual";
			if ((project as any).labels === undefined) project.labels = [];
			if ((project as any).customColumns === undefined) project.customColumns = [];
		}
		if (useCache && preReadStat) {
			virtualProjectsCache.set(VIRTUAL_PROJECTS_FILE, { ...preReadStat, value: projects.map((p) => ({ ...p })) });
		}
		return projects;
	} catch (err: any) {
		if (err.code === "ENOENT") return [];
		log.error("Failed to load virtual projects", { error: String(err) });
		if (options?.strict) throw toDataFileReadError(VIRTUAL_PROJECTS_FILE, "projects", err);
		return [];
	}
}

async function rawSaveVirtualProjects(projects: Project[]): Promise<void> {
	ensureDir(VIRTUAL_PROJECTS_FILE);
	await atomicWriteFile(VIRTUAL_PROJECTS_FILE, JSON.stringify(projects, null, 2));
	virtualProjectsCache.delete(VIRTUAL_PROJECTS_FILE);
	log.info(`Saved ${projects.length} virtual project(s)`);
}

/** Load active (non-deleted) virtual projects. */
export async function loadVirtualProjects(): Promise<Project[]> {
	const all = await rawLoadAllVirtualProjects();
	return all.filter((p) => !p.deleted);
}

export async function saveVirtualProjects(projects: Project[]): Promise<void> {
	await withFileLock(VIRTUAL_PROJECTS_FILE, () => rawSaveVirtualProjects(projects));
}

/** Convert a board name to a filesystem-safe readable slug (`Mail triage` → `mail-triage`). */
function slugifyVirtualName(name: string): string {
	const s = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	return s || "operations";
}

/**
 * Allocate a human-readable, globally-unique, never-reused slug for a virtual
 * project's synthetic path `${OPS_DIR}/<slug>`. Uniqueness is checked against:
 * git project data-dir names, existing virtual slugs, AND surviving data/ dir
 * names — so a deleted-then-recreated board cannot inherit stale task data.
 */
async function findUniqueVirtualProjectSlug(base: string): Promise<string> {
	const gitProjects = await rawLoadAllProjects({ strict: false });
	const gitDataDirs = new Set(gitProjects.map((p) => projectSlug(p.path)));
	const virtuals = await rawLoadAllVirtualProjects({ strict: false });
	const virtualSlugs = new Set(virtuals.map((p) => p.path.split("/").pop() || ""));
	let survivingDataDirs = new Set<string>();
	try {
		survivingDataDirs = new Set(await readdir(`${DEV3_HOME}/data`));
	} catch {
		// data/ may not exist yet — nothing survives
	}
	for (let suffix = 0; ; suffix++) {
		const candidate = suffix === 0 ? base : `${base}-${suffix + 1}`;
		const dataDirName = projectSlug(`${OPS_DIR}/${candidate}`);
		if (!virtualSlugs.has(candidate) && !gitDataDirs.has(dataDirName) && !survivingDataDirs.has(dataDirName)) {
			return candidate;
		}
	}
}

async function createVirtualProjectUnlocked(projects: Project[], name: string, builtin: boolean): Promise<Project> {
	const slug = await findUniqueVirtualProjectSlug(slugifyVirtualName(name));
	const project: Project = {
		id: crypto.randomUUID(),
		name,
		path: `${OPS_DIR}/${slug}`,
		kind: "virtual",
		builtin: builtin || undefined,
		setupScript: "",
		setupScriptLaunchMode: "parallel",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "",
		createdAt: new Date().toISOString(),
		labels: [],
		customColumns: [],
	};
	projects.push(project);
	await rawSaveVirtualProjects(projects);
	if (!builtin) recordProjectAdded();
	log.info("Virtual project added", { id: project.id, name, slug, builtin });
	return project;
}

export async function addVirtualProject(name: string): Promise<Project> {
	return withFileLock(VIRTUAL_PROJECTS_FILE, async () => {
		const projects = await rawLoadAllVirtualProjects({ strict: true });
		return createVirtualProjectUnlocked(projects, name, false);
	});
}

/**
 * Idempotently ensure the single built-in "Operations" board exists. Additive,
 * invariant-safe: only ever creates a new file/entry, never renames or moves.
 */
export async function ensureBuiltinOperationsBoard(name: string): Promise<Project> {
	return withFileLock(VIRTUAL_PROJECTS_FILE, async () => {
		const projects = await rawLoadAllVirtualProjects({ strict: true });
		const existing = projects.find((p) => p.builtin && !p.deleted);
		if (existing) return existing;
		return createVirtualProjectUnlocked(projects, name, true);
	});
}

/** True when the given id belongs to a virtual project (lives in virtual-projects.json). */
async function isVirtualProjectId(projectId: string): Promise<boolean> {
	const virtuals = await rawLoadAllVirtualProjects();
	return virtuals.some((p) => p.id === projectId);
}

export async function reorderProjects(projectIds: string[]): Promise<Project[]> {
	return withFileLock(PROJECTS_FILE, async () => {
		log.info("Reordering projects", { projectIds });
		const projects = await rawLoadAllProjects({ strict: true, persistMigrations: true });
		const seen = new Set<string>();
		const orderedActive: Project[] = [];

		for (const projectId of projectIds) {
			if (seen.has(projectId)) continue;
			const project = projects.find((candidate) => candidate.id === projectId && !candidate.deleted);
			if (!project) continue;
			orderedActive.push(project);
			seen.add(project.id);
		}

		for (const project of projects) {
			if (!project.deleted && !seen.has(project.id)) {
				orderedActive.push(project);
				seen.add(project.id);
			}
		}

		const deleted = projects.filter((project) => project.deleted);
		const reordered = [...orderedActive, ...deleted];
		await rawSaveProjects(reordered);
		log.info("Projects reordered", { count: orderedActive.length });
		return orderedActive;
	});
}

export async function addProject(
	path: string,
	name: string,
): Promise<Project> {
	return withFileLock(PROJECTS_FILE, async () => {
		log.info("Adding project", { name, path });
		const projects = await rawLoadAllProjects({ strict: true, persistMigrations: true });
		const normalizedPath = path.replace(/\/+$/, "");

		const existingIdx = projects.findIndex(
			(p) => p.path.replace(/\/+$/, "") === normalizedPath,
		);

		if (existingIdx !== -1) {
			const existing = projects[existingIdx];
			if (existing.deleted) {
				log.info("Reactivating soft-deleted project", {
					id: existing.id,
					path,
				});
				projects[existingIdx] = { ...existing, deleted: undefined, name };
				await rawSaveProjects(projects);
				return projects[existingIdx];
			}
			log.info("Project already exists, returning existing", {
				id: existing.id,
				path,
			});
			return existing;
		}

		const autoClonePaths = await detectClonePaths(path);
		const project: Project = {
			id: crypto.randomUUID(),
			name,
			path,
			setupScript: "",
			setupScriptLaunchMode: "parallel",
			devScript: "",
			cleanupScript: "",
			defaultBaseBranch: "main",
			clonePaths: autoClonePaths,
			createdAt: new Date().toISOString(),
			labels: [],
		};
		projects.push(project);
		await rawSaveProjects(projects);
		recordProjectAdded();
		log.info("Project added", { id: project.id, name });
		return project;
	});
}

export async function removeProject(projectId: string): Promise<void> {
	if (await isVirtualProjectId(projectId)) {
		return withFileLock(VIRTUAL_PROJECTS_FILE, async () => {
			log.info("Soft-deleting virtual project", { projectId });
			const projects = await rawLoadAllVirtualProjects({ strict: true });
			const idx = projects.findIndex((p) => p.id === projectId);
			if (idx === -1) {
				log.warn("Virtual project not found for soft-delete", { projectId });
				return;
			}
			// The built-in Operations board is a pinned system object. Deleting it
			// dead-ends ⌘0 (its lookup returns nothing) until the app restarts, and
			// because the slug dir survives, the next launch re-creates it under a
			// NEW slug/id — orphaning the old board's tasks. Refuse the deletion.
			if (projects[idx].builtin) {
				log.warn("Refusing to delete the built-in Operations board", { projectId });
				return;
			}
			projects[idx] = { ...projects[idx], deleted: true };
			await rawSaveVirtualProjects(projects);
		});
	}
	return withFileLock(PROJECTS_FILE, async () => {
		log.info("Soft-deleting project", { projectId });
		const projects = await rawLoadAllProjects({ strict: true, persistMigrations: true });
		const idx = projects.findIndex((p) => p.id === projectId);
		if (idx === -1) {
			log.warn("Project not found for soft-delete", { projectId });
			return;
		}
		projects[idx] = { ...projects[idx], deleted: true };
		await rawSaveProjects(projects);
	});
}

export async function updateProject(
	projectId: string,
	updates: ProjectUpdates,
): Promise<Project> {
	const { env, ...loggedUpdates } = updates;
	const logFields = {
		projectId,
		updates: loggedUpdates,
		envKeys: Object.keys(env ?? {}),
	};
	if (await isVirtualProjectId(projectId)) {
		return withFileLock(VIRTUAL_PROJECTS_FILE, async () => {
			log.info("Updating virtual project", logFields);
			const projects = await rawLoadAllVirtualProjects({ strict: true });
			const idx = projects.findIndex((p) => p.id === projectId);
			if (idx === -1) throw new Error(`Project not found: ${projectId}`);
			projects[idx] = { ...projects[idx], ...updates };
			await rawSaveVirtualProjects(projects);
			return projects[idx];
		});
	}
	return withFileLock(PROJECTS_FILE, async () => {
		log.info("Updating project", logFields);
		const projects = await rawLoadAllProjects({ strict: true, persistMigrations: true });
		const idx = projects.findIndex((p) => p.id === projectId);
		if (idx === -1) throw new Error(`Project not found: ${projectId}`);
		projects[idx] = { ...projects[idx], ...updates };
		await rawSaveProjects(projects);
		return projects[idx];
	});
}

export async function updateProjectWith<T>(
	projectId: string,
	mutator: (project: Project) => Promise<{ updates: ProjectUpdates; result: T }> | { updates: ProjectUpdates; result: T },
): Promise<{ project: Project; result: T }> {
	// Route virtual (Operations) projects to virtual-projects.json, exactly like
	// updateProject. Without this, labels and custom columns on the Operations
	// board throw "Project not found" (they go through this mutator helper).
	if (await isVirtualProjectId(projectId)) {
		return withFileLock(VIRTUAL_PROJECTS_FILE, async () => {
			log.info("Updating virtual project with mutator", { projectId });
			const projects = await rawLoadAllVirtualProjects({ strict: true });
			const idx = projects.findIndex((p) => p.id === projectId);
			if (idx === -1) throw new Error(`Project not found: ${projectId}`);
			const { updates, result } = await mutator(projects[idx]);
			if (Object.keys(updates).length === 0) return { project: projects[idx], result };
			projects[idx] = { ...projects[idx], ...updates };
			await rawSaveVirtualProjects(projects);
			return { project: projects[idx], result };
		});
	}
	return withFileLock(PROJECTS_FILE, async () => {
		log.info("Updating project with mutator", { projectId });
		const projects = await rawLoadAllProjects({ strict: true, persistMigrations: true });
		const idx = projects.findIndex((p) => p.id === projectId);
		if (idx === -1) throw new Error(`Project not found: ${projectId}`);
		// An empty patch skips the save, as a no-op task update does (2026-08-16 record).
		const { updates, result } = await mutator(projects[idx]);
		if (Object.keys(updates).length === 0) return { project: projects[idx], result };
		projects[idx] = { ...projects[idx], ...updates };
		await rawSaveProjects(projects);
		return { project: projects[idx], result };
	});
}

export async function getProject(projectId: string): Promise<Project> {
	const projects = await rawLoadAllProjects();
	let project = projects.find((p) => p.id === projectId);
	if (!project) {
		const virtuals = await rawLoadAllVirtualProjects();
		project = virtuals.find((p) => p.id === projectId);
	}
	if (!project) throw new Error(`Project not found: ${projectId}`);
	return project;
}

// ---- Tasks (raw internal helpers — no locking) ----

function nextSeq(tasks: Task[]): number {
	if (tasks.length === 0) return 1;
	let max = 0;
	for (const t of tasks) {
		if (t.seq > max) max = t.seq;
	}
	return max + 1;
}

/** Stamps the fields older records predate, in memory, and names the changes a mutator read persists. */
function backfillTaskFields(tasks: Task[]): string[] {
	let backfilledPriority = false;
	let backfilledRelations = false;
	let healedHibernated = false;
	for (const task of tasks) {
		// Older builds left `hibernated` on completed/cancelled tasks, which froze
		// them in that column: no drag, no reopen. The flag means nothing there.
		if (task.hibernated === true && (task.status === "completed" || task.status === "cancelled")) {
			task.hibernated = false;
			healedHibernated = true;
		}
		if ((task as any).description === undefined) {
			task.description = task.title;
		}
		// Priority migration: stamp the default onto tasks predating the field.
		// In-place content rewrite only — the file path is untouched, and older
		// app versions ignore the unknown field (frozen on-disk layout, AGENTS.md).
		if ((task as any).priority === undefined) {
			task.priority = DEFAULT_PRIORITY;
			backfilledPriority = true;
		}
		if ((task as any).groupId === undefined) task.groupId = null;
		if ((task as any).variantIndex === undefined) task.variantIndex = null;
		if ((task as any).agentId === undefined) task.agentId = null;
		if ((task as any).configId === undefined) task.configId = null;
		if ((task as any).labelIds === undefined) task.labelIds = [];
		if ((task as any).notes === undefined) task.notes = [];
		if ((task as any).customTitle === undefined) task.customTitle = null;
		if ((task as any).titleEditedByUser === undefined) task.titleEditedByUser = false;
		if ((task as any).customColumnId === undefined) task.customColumnId = null;
		if ((task as any).overview === undefined) task.overview = null;
		if ((task as any).userOverview === undefined) task.userOverview = null;
		if ((task as any).relations === undefined) {
			task.relations = [];
			backfilledRelations = true;
		}
		if ((task as any).history === undefined) task.history = [];
	}
	return [
		...(backfilledPriority ? ["Backfilled priority for tasks"] : []),
		...(backfilledRelations ? ["Backfilled relations for tasks"] : []),
		...(healedHibernated ? ["Cleared stale hibernated flag on finished tasks"] : []),
	];
}

/** Numbers tasks created before seq existed; variants of one group share theirs. */
function backfillSeq(tasks: Task[]): string[] {
	if (!tasks.some((t) => (t as any).seq === undefined)) return [];
	const groupSeqMap = new Map<string, number>();
	for (const t of tasks) {
		if ((t as any).seq !== undefined && t.groupId) {
			groupSeqMap.set(t.groupId, t.seq);
		}
	}

	let current = nextSeq(tasks.filter((t) => (t as any).seq !== undefined));
	for (const t of tasks) {
		if ((t as any).seq !== undefined) continue;
		if (t.groupId && groupSeqMap.has(t.groupId)) {
			t.seq = groupSeqMap.get(t.groupId)!;
		} else {
			t.seq = current;
			if (t.groupId) groupSeqMap.set(t.groupId, current);
			current++;
		}
	}
	return ["Backfilled seq for tasks"];
}

const normalizeTasks = (tasks: Task[]): string[] => [...backfillTaskFields(tasks), ...backfillSeq(tasks)];

/** One task file, parsed and backfilled in memory. `dirty` means a mutator read should persist it. */
async function readTaskFile(
	project: Project,
	options?: { strict?: boolean; persistMigrations?: boolean },
): Promise<{ tasks: readonly Task[]; dirty: boolean }> {
	const file = tasksFile(project);
	// Strict without migrations is a read-back of what is really on disk.
	const readBack = !!options?.strict && !options.persistMigrations;
	try {
		const { tasks, pending } = await readBoard(file, normalizeTasks, readBack);
		log.debug(`Loaded ${tasks.length} task(s)`, { projectId: project.id });
		// Persist content-only backfills together so one mutator read causes one write.
		// Pure reads never rewrite the file.
		if (!options?.persistMigrations) return { tasks, dirty: false };
		for (const message of pending) log.info(message, { projectId: project.id });
		return { tasks, dirty: pending.length > 0 };
	} catch (err: any) {
		if (err.code === "ENOENT") {
			log.debug("No tasks file yet", { projectId: project.id });
			return { tasks: [], dirty: false };
		}
		log.error("Failed to load tasks", { projectId: project.id, error: String(err) });
		if (options?.strict) {
			throw toDataFileReadError(file, "tasks", err);
		}
		return { tasks: [], dirty: false };
	}
}

/**
 * A legacy task's variant: the account its `composer.json` named (null: none), that account's label when it is a dev3
 * harness account, and its `configId`.
 */
export interface LegacyHarnessChoice {
	accountId: string | null;
	accountLabel?: string;
	configId: string;
}

/**
 * Reads legacy harness tasks' variants: the mode from the retired global approvals toggle, plus the account and model
 * of each `composer.json` (`<projectDataDir>/harness/<taskId>/composer.json`), which stays where it is. The toggle and
 * the account registry are read once per reader. A composer.json account the harness registry does not hold (a pi
 * account from before #2578) keeps its id but no label: the composer then says it is not a dev3 harness account.
 */
/** Labels of the registered harness accounts; an unreadable registry names none, and never stops the board loading. */
function harnessAccountLabels(): Map<string, string> {
	try {
		return new Map(listHarnessAccounts().accounts.map((account) => [account.id, account.label]));
	} catch (error) {
		log.warn("Could not read the harness accounts to label imported dev3 tasks", { error: String(error) });
		return new Map();
	}
}

function legacyHarnessChoiceReader(project: Project): (taskId: string) => LegacyHarnessChoice {
	let shared: { mode: Dev3Mode; labels: Map<string, string> } | null = null;
	const read = () => (shared ??= {
		mode: legacyHarnessApprovalsOn() ? DEV3_MODE_ASK_CHANGES : DEV3_MODE_NEVER_ASK,
		labels: harnessAccountLabels(),
	});
	return (taskId) => {
		const { mode, labels } = read();
		try {
			const raw = JSON.parse(readFileSync(`${liveProjectDataDir(project)}/harness/${taskId}/composer.json`, "utf8")) as {
				accountId?: unknown;
				model?: { provider?: unknown; id?: unknown } | null;
			};
			const { provider, id } = raw?.model ?? {};
			const model = typeof provider === "string" && provider && !provider.includes("/") && typeof id === "string" && id ? { provider, id } : null;
			const accountId = typeof raw?.accountId === "string" && raw.accountId ? raw.accountId : null;
			const accountLabel = accountId ? labels.get(accountId) : undefined;
			return { accountId, ...(accountLabel ? { accountLabel } : {}), configId: dev3ConfigId(mode, model) };
		} catch {
			return { accountId: null, configId: dev3ConfigId(mode, null) };
		}
	};
}

/** A dev3 row with no mode: imported or created before the variant carried one (review 2582 W1). */
function needsDev3ChoiceBackfill(task: Task): boolean {
	return isDev3Variant(task) && !parseDev3ConfigId(task.configId);
}

/** Replaces such rows by ones with the variant their legacy files describe; an account already on the task stays. */
function backfillDev3Choices(tasks: Task[], choiceOf: (taskId: string) => LegacyHarnessChoice): number {
	let count = 0;
	// A plain loop, as below: every change goes through all tasks here.
	for (let i = 0; i < tasks.length; i++) {
		const task = tasks[i];
		if (!needsDev3ChoiceBackfill(task)) continue;
		const { configId, accountId, accountLabel } = choiceOf(task.id);
		const takesAccount = !task.accountId && accountId;
		tasks[i] = { ...task, configId, ...(takesAccount ? { accountId, ...(accountLabel ? { accountLabel } : {}) } : {}) };
		count++;
	}
	return count;
}

/** A record of the legacy `harness-tasks.json`; `importedAt` marks one already copied into `tasks.json`. */
export type LegacyHarnessRecord = Task & { agentHost?: unknown; seqAliases?: unknown; importedAt?: string };

/**
 * The legacy harness records `tasks.json` does not hold yet, as dev3 tasks (`agentId: builtin-dev3`), and the ids still
 * to stamp `importedAt` on. A record keeps its id, worktree path and transcript folder; a seq another group already
 * holds gives way to the next free one (variants keep sharing theirs). Pure and deterministic, so a cached read and
 * the import that persists it agree (`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`, point 7).
 */
export function importLegacyHarnessRecords(
	board: readonly Task[],
	legacy: readonly LegacyHarnessRecord[],
	choiceOf: (taskId: string) => LegacyHarnessChoice | null = () => null,
): { imported: Task[]; toStamp: string[] } {
	const pending = legacy.filter((record) => record && typeof record.id === "string" && !record.importedAt);
	if (pending.length === 0) return { imported: [], toStamp: [] };
	const onBoard = new Set(board.map((task) => task.id));
	const groupsBySeq = new Map<number, Set<string | null>>();
	for (const task of board) groupsBySeq.set(task.seq, (groupsBySeq.get(task.seq) ?? new Set()).add(task.groupId ?? null));
	const fresh = pending.filter((record) => !onBoard.has(record.id)).sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
	let next = nextSeq([...board, ...fresh]);
	const reseqByGroup = new Map<string, number>();
	const imported = fresh.map((record) => {
		// A terminal agent's config or account stamped on it by an older start path means nothing to dev3.
		const { agentHost: _host, seqAliases: _aliases, importedAt: _at, accountId: _account, configId: _config, bedrockProfile: _bedrock, ...rest } = record;
		const choice = choiceOf(record.id);
		const task: Task = {
			...rest,
			agentId: DEV3_AGENT_ID,
			configId: choice?.configId ?? null,
			...(choice?.accountId ? { accountId: choice.accountId } : {}),
			...(choice?.accountLabel ? { accountLabel: choice.accountLabel } : {}),
		};
		const groups = groupsBySeq.get(task.seq);
		const clash = groups && !(task.groupId && groups.size === 1 && groups.has(task.groupId));
		if (clash) {
			const seq = task.groupId ? (reseqByGroup.get(task.groupId) ?? next) : next;
			if (task.groupId) reseqByGroup.set(task.groupId, seq);
			if (seq === next) next++;
			log.warn("Imported harness task's seq was taken; it gets a new one", { taskId: task.id.slice(0, 8), from: task.seq, to: seq });
			task.seq = seq;
		}
		return task;
	});
	return { imported, toStamp: pending.map((record) => record.id) };
}

/**
 * What the legacy harness file holds. Once imported it is rewritten in place as `{ importedInto, records }`: builds
 * from before the import iterate the file as an array, so they read it as unreadable and leave it alone instead of
 * showing every imported task twice (`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`, Risks).
 */
type LegacyHarnessFile = { records: LegacyHarnessRecord[]; needsEnvelope: boolean };
const LEGACY_HARNESS_IMPORTED_INTO = "tasks.json";

function parseLegacyHarnessFile(text: string): LegacyHarnessFile {
	const parsed = JSON.parse(text) as unknown;
	if (Array.isArray(parsed)) return { records: parsed as LegacyHarnessRecord[], needsEnvelope: true };
	const records = (parsed as { records?: unknown } | null)?.records;
	return { records: Array.isArray(records) ? (records as LegacyHarnessRecord[]) : [], needsEnvelope: false };
}

/** The legacy harness file, or null without one. Parsed once per state of the file: every board change asks for it. */
async function readLegacyHarnessFile(project: Project): Promise<LegacyHarnessFile | null> {
	const file = harnessTasksFile(project);
	const stat = await fileIdentity(file);
	if (!stat) return null;
	const known = legacyHarnessCache.get(file);
	if (known && sameFileIdentity(known, stat)) return known.legacy;
	try {
		const legacy = parseLegacyHarnessFile(await readFile(file, "utf8"));
		legacyHarnessCache.set(file, { ...stat, legacy });
		return legacy;
	} catch (err) {
		// Never imported, never rewritten: the file stays as it is for the user to repair.
		log.warn("The legacy harness tasks file cannot be read; nothing is imported from it", { projectId: project.id, error: String(err) });
		return null;
	}
}

/** Stamps `importedAt` on `ids` and writes the envelope: a content rewrite at the same path, never a move or a delete. */
async function stampLegacyHarnessRecords(project: Project, ids: readonly string[]): Promise<void> {
	const file = harnessTasksFile(project);
	const { records } = parseLegacyHarnessFile(await readFile(file, "utf8"));
	const stamp = new Set(ids);
	const at = new Date().toISOString();
	const stamped = records.map((record) => (stamp.has(record.id) && !record.importedAt ? { ...record, importedAt: at } : record));
	await atomicWriteFile(file, JSON.stringify({ importedInto: LEGACY_HARNESS_IMPORTED_INTO, records: stamped }));
	legacyHarnessCache.delete(file);
	log.info("Imported harness tasks into tasks.json", { projectId: project.id, count: ids.length });
}

/**
 * Every task record of a project, never filtered, legacy harness records not yet imported included. The setting's
 * filter sits in {@link loadTasks} and {@link getTask}; mutators read through here, so a hidden task is always
 * written back, and their read is what persists the import. The array is the caller's own, its tasks are the frozen
 * cached ones: a mutator puts a changed copy into the array.
 */
async function rawLoadTasks(
	project: Project,
	/** `unsaved`: a change of a shared write also sees what the changes before it did; everyone else reads the file. */
	options?: { strict?: boolean; persistMigrations?: boolean; unsaved?: UnsavedBoard },
): Promise<Task[]> {
	const unsaved = options?.unsaved;
	const board = unsaved?.tasks ? { tasks: unsaved.tasks, dirty: false } : await readTaskFile(project, options);
	const legacy = await readLegacyHarnessFile(project);
	const choiceOf = legacyHarnessChoiceReader(project);
	const { imported, toStamp } = legacy
		? importLegacyHarnessRecords(board.tasks, legacy.records, choiceOf)
		: { imported: [], toStamp: [] };
	backfillTaskFields(imported);
	const tasks = board.tasks.concat(imported);
	let dirty = board.dirty || (imported.length > 0 && !!options?.persistMigrations);
	// Persisted reads only: a pure read never transforms cached values. Done once, since a backfilled row parses.
	const columns = Array.isArray(project.customColumns) ? project.customColumns.map((column) => column.id) : null;
	const sound = imported.length === 0 && soundBoards.get(board.tasks) === String(columns);
	if (options?.persistMigrations && !sound) {
		const backfilled = backfillDev3Choices(tasks, choiceOf);
		if (backfilled > 0) {
			log.info("Gave dev3 tasks without a mode their legacy variant", { projectId: project.id, count: backfilled });
			dirty = true;
		}
	}

	// Heal dangling customColumnId — the task references a custom column that
	// no longer exists in this project. Reachable via the deleteCustomColumn
	// snapshot race, or a multi-instance / CLI write that stamped a column id
	// this instance never had. Clearing it to null (the documented "no custom
	// column" value, already produced by the backfill above) is a content-only
	// in-place rewrite — same shape as the legacy `say` cleanup migration — that
	// keeps the file fully loadable by older app versions. We only persist on
	// mutator reads (persistMigrations), which run under the file lock, so pure
	// reads never transform a value; the renderer falls
	// back defensively regardless. Guarded on a real customColumns array so a
	// partially-built project object can never wipe valid assignments.
	if (options?.persistMigrations && !sound && columns) {
		const validCustomColumnIds = new Set(columns);
		let danglingCount = 0;
		for (let i = 0; i < tasks.length; i++) {
			const t = tasks[i];
			if (t.customColumnId == null || validCustomColumnIds.has(t.customColumnId)) continue;
			tasks[i] = { ...t, customColumnId: null };
			danglingCount++;
		}
		if (danglingCount > 0) {
			log.info("Cleared dangling customColumnId on tasks", { projectId: project.id, count: danglingCount });
			dirty = true;
		}
	}

	if (dirty && options?.persistMigrations) await rawSaveTasks(project, tasks, unsaved);
	else if (options?.persistMigrations) soundBoards.set(board.tasks, String(columns));
	// tasks.json first: a crash in between finds the records already on the board and only stamps them.
	if ((toStamp.length > 0 || legacy?.needsEnvelope) && options?.persistMigrations) {
		await unsaved?.flush();
		await stampLegacyHarnessRecords(project, toStamp);
	}
	// What a shared write has not saved yet is remembered by the save.
	if (!unsaved?.tasks) rememberDev3Tasks(project, board.tasks, imported);
	return tasks;
}

function rememberDev3Tasks(project: Project, board: readonly Task[], imported: readonly Task[] = []): void {
	if (imported.length === 0 && rememberedBoards.get(project.id) === board) return;
	rememberHarnessTaskIds(project.id, [...board, ...imported].filter(isDev3Variant).map((task) => task.id));
	if (imported.length === 0) rememberedBoards.set(project.id, board);
	else rememberedBoards.delete(project.id);
}

function isSound(task: Task, columns: string): boolean {
	return !needsDev3ChoiceBackfill(task) && (task.customColumnId == null || columns.split(",").includes(task.customColumnId));
}

/** Notes who is on the board just saved, for the push seam, and answers the CLI's index of it. */
function taskIndex(project: Project, file: string, { tasks, changed }: WrittenBoard, before: readonly Task[] | undefined): Buffer {
	const known = indexedBoards.get(file);
	const same = known && known.tasks === before && changed?.every((i) => tasks[i].seq === known.tasks[i].seq && tasks[i].agentId === known.tasks[i].agentId);
	if (same && rememberedBoards.get(project.id) === before) rememberedBoards.set(project.id, tasks);
	else rememberDev3Tasks(project, tasks);
	const index = same ? known.index : taskIndexOf(tasks);
	indexedBoards.set(file, { tasks, index });
	return index;
}

async function rawSaveTasks(project: Project, tasks: Task[], unsaved?: UnsavedBoard): Promise<void> {
	if (!unsaved) return writeTasks(project, tasks);
	const saved = tasks.slice();
	unsaved.put(saved, () => writeTasks(project, saved));
}

async function writeTasks(project: Project, tasks: Task[]): Promise<void> {
	const file = tasksFile(project);
	log.debug("Saving tasks", { projectId: project.id, count: tasks.length });
	ensureDir(file);
	await writeHourlyTasksBackup(project, file, TASK_BACKUPS_DIR).catch((err) => {
		log.warn("Failed to write hourly tasks backup (non-fatal)", { projectId: project.id, err });
	});

	// Cold per-task payload goes to its sidecar BEFORE tasks.json loses it, so a
	// crash between the two writes duplicates data rather than dropping it.
	const known = tasksInMemory(file);
	const split = splitTaskBlobs(tasks, known && splitBoards.has(known) ? known : undefined);
	if (split.changed) await persistTaskBlobs(project, split.blobs);

	// Compact, not pretty-printed: indentation alone was 3.5 MB of the largest
	// 13.9 MB file. JSON.parse is indifferent to it, so every older app version
	// reads the file exactly as before.
	const written = await writeBoard(file, split.tasks, normalizeTasks);
	splitBoards.add(written.tasks);
	const columns = known && soundBoards.get(known);
	if (columns !== undefined && written.changed?.every((i) => isSound(written.tasks[i], columns))) soundBoards.set(written.tasks, columns);
	const index = taskIndex(project, file, written, known);
	// Publish under the same board lock. A crash or older writer leaves a stale
	// index that readers reject by file identity.
	try {
		if (written.identity) await atomicWriteFile(taskIndexPath(file), stampTaskIndex(index, written.identity));
	} catch (err) {
		log.warn("Could not refresh CLI task index", { projectId: project.id, err });
	}
	log.debug(`Saved ${tasks.length} task(s)`, { projectId: project.id });
	notifyBoardChanged(project.id);
}

/**
 * Persists the one-time import of the legacy harness file, and the variant of dev3 rows that have no mode, at boot,
 * whatever the setting says; a no-op once done.
 */
export async function importLegacyHarnessTasks(project: Project): Promise<void> {
	const legacy = await fileExists(harnessTasksFile(project));
	if (!legacy && !(await readTaskFile(project)).tasks.some(needsDev3ChoiceBackfill)) return;
	await withTasksLock(project, () => rawLoadTasks(project, { strict: true, persistMigrations: true }));
}

async function fileExists(file: string): Promise<boolean> {
	try {
		await stat(file);
		return true;
	} catch {
		return false;
	}
}

async function writeHourlyTasksBackup(project: Project, filePath: string, dirName: string): Promise<void> {
	await writeHourlySnapshot(filePath, `${liveProjectDataDir(project)}/${dirName}`, TASK_BACKUP_RETENTION_HOURS);
}

// ---- Tasks (public API — all mutators use file lock) ----

/**
 * The project's tasks as the user may see them: dev3 tasks are dropped while
 * `experimentalOwnHarness` is off. Every RPC list, socket command, poller and
 * scheduler reads here. A consumer that would lose data or mislead a decision by
 * not seeing a hidden task reads {@link loadTasksUnfiltered} instead.
 * The tasks are shared by all readers and frozen;
 * {@link getTask} returns a copy of its own.
 */
export async function loadTasks(project: Project): Promise<Task[]> {
	const tasks = await rawLoadTasks(project);
	return isOwnHarnessEnabled() ? tasks : tasks.filter((task) => !isHiddenHarnessTask(task));
}

/** Every task, hidden dev3 tasks included. Only for the consumers classified as unfiltered. */
export async function loadTasksUnfiltered(project: Project): Promise<Task[]> {
	return rawLoadTasks(project);
}

/** The project's dev3 tasks hidden right now — empty while the setting is on. */
export async function loadHiddenHarnessTasks(project: Project): Promise<Task[]> {
	return (await rawLoadTasks(project)).filter(isHiddenHarnessTask);
}

/**
 * Replace the board with `tasks`. A caller can only have read the visible tasks,
 * so the hidden dev3 tasks on disk are kept rather than erased.
 */
export async function saveTasks(
	project: Project,
	tasks: Task[],
): Promise<void> {
	await withTasksLock(project, async () => {
		const given = new Set(tasks.map((t) => t.id));
		const hidden = (await rawLoadTasks(project, { strict: true })).filter((t) => isHiddenHarnessTask(t) && !given.has(t.id));
		await rawSaveTasks(project, [...tasks, ...hidden]);
	});
}

/**
 * Write `tasks` as the whole board, but only while the board is empty — the
 * check and the write share one lock, so a task created in between makes this
 * return false instead of being overwritten. Used by the board-copy restore.
 */
export async function restoreTasksIntoEmptyBoard(project: Project, tasks: Task[]): Promise<boolean> {
	return withTasksLock(project, async () => {
		const existing = await rawLoadTasks(project, { strict: true });
		if (existing.length > 0) return false;
		await rawSaveTasks(project, tasks);
		return true;
	});
}

/**
 * The backend a NEWLY created task is stamped with, or `null` to leave the field
 * absent.
 *
 * Windows has no tmux, so an unmarked task there would resolve to the legacy
 * backend and fail every launch. The frozen resolver contract is untouched —
 * absent still means tmux everywhere — so the marker is written at creation
 * time instead, and only for new tasks. Existing unmarked tasks are never
 * backfilled, reinterpreted, or migrated: that is Seq 1296's call.
 *
 * `preference` is the machine-local `GlobalSettings.newTaskTerminalBackend`
 * opt-in. Only `native` produces a marker: choosing tmux — or leaving the
 * preference unset — keeps the record field-less, which is byte-identical to
 * what every previous build wrote and stays readable by them.
 */
export function newTaskTerminalBackend(
	platform: NodeJS.Platform = process.platform,
	preference?: TerminalBackendIdentity | null,
): TerminalBackendIdentity | null {
	if (platform === "win32") return "native";
	return preference === "native" ? "native" : null;
}

/** Counted here, after the read-back, so every insert counts once and a repeated intent does not count. */
function countCreatedTask(task: Task, extras: Parameters<typeof addTask>[3]): void {
	const variant = extras?.autoVariantIndex === true || (task.variantIndex ?? 0) > 1;
	// A variant inherits its source's origin, which says nothing about who asked for this copy.
	const origin = variant ? undefined : extras?.origin?.kind;
	recordTaskCreated(
		extras?.actor ?? (origin === "task" ? "agent" : origin === "automation" ? "automation" : "person"),
		extras?.createSource ?? (variant ? "variant"
			: origin === "import" ? "import"
			: task.automationId ? "automation"
			: task.draft ? "draft"
			: task.scratch ? "scratch"
			: task.coordinatorJob ? "coordinator"
			: "standard"),
	);
}

export async function addTask(
	project: Project,
	description: string,
	status: TaskStatus = "todo",
	extras?: {
		groupId?: string;
		variantIndex?: number;
		/**
		 * When true (and `groupId` is set), assign the next free variantIndex for
		 * the group by scanning the freshly-loaded task list INSIDE the file lock,
		 * instead of trusting a caller-precomputed `variantIndex`. This makes
		 * concurrent "add attempts" calls on one group race-safe: each addTask
		 * re-reads under the lock and increments atomically, so two callers can
		 * never hand out the same index. Ignored without a groupId.
		 */
		autoVariantIndex?: boolean;
		agentId?: string | null;
		configId?: string | null;
		accountId?: string | null;
		bedrockProfile?: string | null;
		harnessThinkingLevel?: string | null;
		harnessPayment?: Task["harnessPayment"];
		accountPick?: Task["accountPick"];
		seq?: number;
		/** Overrides the title derived from the description (blank-description drafts). */
		title?: string;
		existingBranch?: string;
		preparing?: boolean;
		preparingStage?: Task["preparingStage"];
		preparingProgress?: Task["preparingProgress"];
		preparingStartedAt?: Task["preparingStartedAt"];
		runtimeState?: Task["runtimeState"];
		watched?: boolean;
		scratch?: boolean;
		draft?: boolean;
		/** Marks a task started on a branch the user did not author — see Task.foreignCode. */
		foreignCode?: boolean;
		/** Behaviour-carrying task kind picked at creation — see Task.taskType. */
		taskType?: TaskType | null;
		reviewedPr?: Task["reviewedPr"];
		customTitle?: string | null;
		titleEditedByUser?: boolean;
		labelIds?: string[];
		userLabelIds?: string[];
		opsWorkDir?: string | null;
		/** Own worktree in a project with the git workflow off - see Task.ownWorktree. */
		ownWorktree?: boolean;
		/** See Task.coordinatorJob and Task.quietStart. */
		coordinatorJob?: boolean;
		quietStart?: boolean;
		attachedRepo?: string | null;
		opsWorktree?: boolean;
		notes?: Task["notes"];
		overview?: string | null;
		userOverview?: string | null;
		automationId?: string | null;
		/** See Task.selfCompletion. */
		selfCompletion?: boolean;
		priority?: TaskPriority;
		relations?: Task["relations"];
		/** Overrides the derived base branch — the imported conversation's own branch. */
		baseBranch?: string;
		createIntentId?: string;
		/** Who and what made this task, for the usage count; never stored. Only where the fields here cannot tell. */
		actor?: LaunchSource;
		createSource?: TaskSource;
		/** See Task.importedSessionId. */
		importedSessionId?: string;
		/** Who created the task; a user origin is stored as the absent field. See Task.origin. */
		origin?: TaskOrigin;
		/** See Task.epicId. */
		epicId?: string;
	},
): Promise<Task> {
	if (extras?.agentId === DEV3_AGENT_ID && !isOwnHarnessEnabled()) throw new Error(OWN_HARNESS_OFF_ERROR);
	return withTasksLock(project, async () => {
		const title = extras?.title?.trim() || titleFromDescription(description);
		log.info("Creating task", { projectId: project.id, title, status });
		const tasks = await rawLoadTasks(project, { strict: true, persistMigrations: true });
		// Check under the same file lock as insertion, including retries from another process.
		if (extras?.createIntentId) {
			const existing = tasks.find(task => task.createIntentId === extras.createIntentId);
			if (existing) return { ...existing };
		}
		const now = new Date().toISOString();
		// Race-safe variant index allocation — see `autoVariantIndex` above. The
		// scan runs against the under-lock snapshot, so it reflects any variants a
		// concurrent addTask already persisted for this group.
		let variantIndex = extras?.variantIndex ?? null;
		if (extras?.autoVariantIndex && extras.groupId) {
			let maxVariantIndex = 0;
			for (const t of tasks) {
				if (t.groupId === extras.groupId && typeof t.variantIndex === "number" && t.variantIndex > maxVariantIndex) {
					maxVariantIndex = t.variantIndex;
				}
			}
			variantIndex = maxVariantIndex + 1;
		}
		const hidden = extras?.groupId ? tasks.some((task) => task.groupId === extras.groupId && task.hidden) : false;
		const newBackend = newTaskTerminalBackend(process.platform, readNewTaskTerminalBackendPreference());
		const task: Task = {
			id: crypto.randomUUID(),
			seq: extras?.seq ?? nextSeq(tasks),
			projectId: project.id,
			title,
			description,
			status,
			priority: extras?.priority ?? DEFAULT_PRIORITY,
			baseBranch: extras?.baseBranch || deriveTaskBaseBranch(project, extras?.existingBranch),
			worktreePath: null,
			branchName: null,
			groupId: extras?.groupId ?? null,
			variantIndex,
			agentId: extras?.agentId ?? null,
			configId: extras && isDev3Variant(extras) && isCoordinatorTask(extras)
				? coordinatorDev3Config(extras.configId, loadSettingsSync(), extras.foreignCode)
				: extras?.configId ?? null,
			...(extras?.accountId !== undefined ? { accountId: extras.accountId } : {}),
			...(extras?.bedrockProfile !== undefined ? { bedrockProfile: extras.bedrockProfile } : {}),
			...(extras?.harnessThinkingLevel != null ? { harnessThinkingLevel: extras.harnessThinkingLevel } : {}),
			...(extras?.harnessPayment !== undefined ? { harnessPayment: extras.harnessPayment } : {}),
			...(extras?.accountPick ? { accountPick: extras.accountPick } : {}),
			// A variant starts as it is made; a To Do card takes the settings along as it starts.
			...(isDev3Variant(extras) && status !== "todo" ? { harnessSubscriptions: subscriptionsAtStart(extras ?? {}) } : {}),
			createdAt: now,
			updatedAt: now,
			...(status === "in-progress" ? { lifecycleStartedAt: now } : {}),
			statusEnteredAt: now,
			tmuxSocket: "dev3",
			labelIds: extras?.labelIds ?? [],
			userLabelIds: extras?.userLabelIds ?? [],
			relations: extras?.relations ?? [],
			...(extras?.existingBranch ? { existingBranch: extras.existingBranch } : {}),
			...(extras?.preparing ? { preparing: true } : {}),
			...(extras?.preparingStage ? { preparingStage: extras.preparingStage } : {}),
			...(typeof extras?.preparingProgress === "number" ? { preparingProgress: extras.preparingProgress } : {}),
			...(extras?.preparingStartedAt ? { preparingStartedAt: extras.preparingStartedAt } : {}),
			...(extras?.runtimeState ? { runtimeState: extras.runtimeState } : {}),
			...(extras?.watched ? { watched: true } : {}),
			...(extras?.createIntentId ? { createIntentId: extras.createIntentId } : {}),
			...(extras?.scratch ? { scratch: true } : {}),
			...(extras?.draft ? { draft: true } : {}),
			...(extras?.foreignCode ? { foreignCode: true } : {}),
			...(extras?.taskType ? { taskType: extras.taskType } : {}),
			...(extras?.reviewedPr ? { reviewedPr: extras.reviewedPr } : {}),
			...(extras?.importedSessionId ? { importedSessionId: extras.importedSessionId } : {}),
			...(extras?.customTitle ? { customTitle: extras.customTitle } : {}),
			...(extras?.titleEditedByUser ? { titleEditedByUser: true } : {}),
			...(extras?.opsWorkDir ? { opsWorkDir: extras.opsWorkDir } : {}),
			...(extras?.ownWorktree ? { ownWorktree: true } : {}),
			...(extras?.coordinatorJob ? { coordinatorJob: true } : {}),
			...(extras?.quietStart ? { quietStart: true } : {}),
			...(extras?.attachedRepo ? { attachedRepo: extras.attachedRepo } : {}),
			...(extras?.opsWorktree ? { opsWorktree: true } : {}),
			...(storesInProject(liveStorage(project)) ? { taskDirLocation: "project" as const } : {}),
			...(extras?.notes && extras.notes.length > 0 ? { notes: extras.notes } : {}),
			...(extras?.overview ? { overview: extras.overview } : {}),
			...(extras?.userOverview ? { userOverview: extras.userOverview } : {}),
			...(extras?.automationId ? { automationId: extras.automationId } : {}),
			...(extras?.selfCompletion === true ? { selfCompletion: true } : {}),
			...(extras?.origin && extras.origin.kind !== "user" ? { origin: extras.origin } : {}),
			...(extras?.epicId ? { epicId: extras.epicId } : {}),
			...(hidden ? { hidden: true } : {}),
			...(newBackend && extras?.agentId !== DEV3_AGENT_ID ? { [TERMINAL_BACKEND_FIELD]: newBackend } : {}),
		};
		task.history = [{ at: now, title: getTaskTitle(task), overview: getTaskOverview(task), changed: "created" }];
		task.movements = [{
			id: crypto.randomUUID(),
			at: now,
			kind: "created",
			to: task.status,
			toColumnId: task.customColumnId ?? null,
		}];
		tasks.push(task);
		await rawSaveTasks(project, tasks);

		// Verify the write actually landed before reporting success. atomicWriteFile
		// can report success while the new content never reaches disk — e.g. macOS
		// Full Disk Access / sandbox loss mid-write, or another running app instance
		// clobbering the file. Without this guard the CLI prints "Created task <id>"
		// (consuming a seq) for a task that is never queryable, which an agent then
		// trusts. Read the file back (strict compares its bytes with what we wrote) and fail loudly
		// instead of returning a ghost task. See decision 082.
		const persisted = await rawLoadTasks(project, { strict: true });
		if (!persisted.some((t) => t.id === task.id)) {
			log.error("Task create verification failed — write did not persist", { taskId: task.id, seq: task.seq });
			throw new Error(
				`Task ${task.id} failed to persist (verification read-back did not find it). ` +
				`The write reported success but the task is not on disk — likely macOS Full Disk Access loss ` +
				`or another running app instance clobbering ${tasksFile(project)}.`,
			);
		}

		log.info("Task created", { taskId: task.id, seq: task.seq, title });
		countCreatedTask(task, extras);
		return task;
	});
}

/**
 * Field names plus the status, never the values: a `prStatusCache` refresh alone
 * carried every CI check URL and was ~80% of each day's log.
 */
export function summarizeTaskUpdate(taskId: string, updates: Partial<Task>): Record<string, unknown> {
	return {
		taskId,
		fields: Object.keys(updates),
		...(updates.status !== undefined ? { status: updates.status } : {}),
	};
}

export async function updateTask(
	project: Project,
	taskId: string,
	updates: Partial<Task>,
	options?: {
		ifStatus?: string;
		ifStatusNot?: string;
		/** Asked under the lock, on the card as every write before this one left it. False writes nothing. */
		stillWanted?: (task: Task) => boolean;
		completedBy?: LaunchSource;
	},
): Promise<Task> {
	let completed = false;
	const saved = await withSharedTasksWrite(project, async (unsaved) => {
		log.info("Updating task", summarizeTaskUpdate(taskId, updates));
		const tasks = await rawLoadTasks(project, { strict: true, persistMigrations: true, unsaved });
		const idx = tasks.findIndex((t) => t.id === taskId);
		if (idx === -1) throw new Error(`Task not found: ${taskId}`);
		if (options?.stillWanted && !options.stillWanted(tasks[idx])) return { ...tasks[idx] };
		const previous = tasks[idx].status;
		const { task: updatedTask, changed } = applyTaskUpdate(tasks, idx, updates, options);
		completed = changed && previous !== "completed" && updatedTask.status === "completed";
		if (changed) await rawSaveTasks(project, tasks, unsaved);
		return updatedTask;
	});
	// Compare under the lock, count only after the shared write succeeds.
	if (completed) recordTaskCompleted(options?.completedBy ?? "person");
	return saved;
}

export async function updateTaskWith<T>(
	project: Project,
	taskId: string,
	/**
	 * Gets the target and the project's whole task list, both read under the lock. Synchronous: one that waited for
	 * something held by the caller of another change in the same write would wait for good.
	 */
	mutator: (task: Task, tasks?: readonly Task[]) => { updates: Partial<Task>; result: T },
	options?: {
		ifStatus?: string;
		ifStatusNot?: string;
		completedBy?: LaunchSource;
	},
): Promise<{ task: Task; result: T }> {
	let completed = false;
	const saved = await withSharedTasksWrite(project, async (unsaved) => {
		log.info("Updating task with mutator", { projectId: project.id, taskId });
		const tasks = await rawLoadTasks(project, { strict: true, persistMigrations: true, unsaved });
		const idx = tasks.findIndex((t) => t.id === taskId);
		if (idx === -1) throw new Error(`Task not found: ${taskId}`);
		const previous = tasks[idx].status;
		const { updates, result } = mutator(tasks[idx], tasks);
		const { task, changed } = applyTaskUpdate(tasks, idx, updates, options);
		completed = changed && previous !== "completed" && task.status === "completed";
		if (changed) await rawSaveTasks(project, tasks, unsaved);
		return { task, result };
	});
	if (completed) recordTaskCompleted(options?.completedBy ?? "person");
	return saved;
}

/**
 * Write one value under the tasks-file lock, either to the target alone or across
 * its whole variant group (`wholeGroup`). `op` names the write and its value for
 * the log — without it every caller's lines would be indistinguishable.
 */
async function updateTasks(
	project: Project,
	taskId: string,
	op: string,
	apply: (task: Task) => Task | null,
	wholeGroup: boolean,
): Promise<Task[]> {
	return withSharedTasksWrite(project, async (unsaved) => {
		log.info(`Setting task ${op}`, { taskId, projectId: project.id });
		const tasks = await rawLoadTasks(project, { strict: true, persistMigrations: true, unsaved });
		const target = tasks.find((task) => task.id === taskId);
		if (!target) throw new Error(`Task not found: ${taskId}`);

		const now = new Date().toISOString();
		const changed: Task[] = [];
		for (let i = 0; i < tasks.length; i++) {
			const task = tasks[i];
			const inGroup = wholeGroup && target.groupId ? task.groupId === target.groupId : task.id === target.id;
			if (!inGroup) continue;
			const updated = apply(task);
			if (!updated) continue;
			tasks[i] = { ...updated, updatedAt: now };
			changed.push(tasks[i]);
		}

		if (changed.length > 0) await rawSaveTasks(project, tasks, unsaved);
		log.info(`Task ${op} set`, { taskId, changed: changed.length, projectId: project.id });
		return changed;
	});
}

/**
 * Set ONE task's priority. Variants are independent attempts, so siblings keep
 * their own values — users rank the variant they prefer this way. Returns the
 * changed task (empty when the value already matched). Bumps `updatedAt` but never
 * `movedAt` — priority is orthogonal to the column/status move timeline.
 */
export function setTaskPriority(project: Project, taskId: string, priority: TaskPriority): Promise<Task[]> {
	const apply = (task: Task) => (task.priority === priority ? null : { ...task, priority });
	return updateTasks(project, taskId, `priority=${priority}`, apply, false);
}

/**
 * Hide or reveal a task in the Active Tasks sidebar. Visibility belongs to the
 * logical task, so this writes across the whole variant group. Reveal DELETES
 * the field rather than storing `false`, matching how `addTask` omits it — one
 * state, one representation on disk.
 */
export function setTaskHidden(project: Project, taskId: string, hidden: boolean): Promise<Task[]> {
	return updateTasks(project, taskId, `hidden=${hidden}`, (task) => {
		if (Boolean(task.hidden) === hidden) return null;
		if (hidden) return { ...task, hidden: true };
		const { hidden: _revealed, ...rest } = task;
		return rest;
	}, true);
}

/**
 * Read which backend runs a task's PRIMARY terminal, through the shared codec.
 * Pure: a legacy record (no field) reports effective `tmux` with
 * `present: false` and is never rewritten; an unrecognized stored value returns
 * a typed failure instead of guessing a backend. Other terminal kinds (project,
 * dev-server) are not covered by this field — see decision 165.
 */
export function readTaskTerminalBackend(task: Task): TerminalBackendDecodeResult {
	return decodeTerminalBackend(task);
}

/**
 * Persist an EXPLICIT terminal backend identity for a task's primary terminal.
 * The only writer of {@link TERMINAL_BACKEND_FIELD} — nothing else stamps it, so
 * records that never went through here stay field-less (effective tmux) and
 * remain readable by older app versions. Rejects unknown identities rather than
 * writing a value this build cannot decode. No-op (no write) when the stored
 * value already matches.
 */
export async function setTaskTerminalBackend(
	project: Project,
	taskId: string,
	backend: TerminalBackendIdentity,
): Promise<Task> {
	if (!isTerminalBackendIdentity(backend)) {
		throw new Error(`Unsupported terminal backend identity: ${String(backend)}`);
	}
	return withSharedTasksWrite(project, async (unsaved) => {
		log.info("Setting task terminal backend", { taskId, backend, projectId: project.id });
		const tasks = await rawLoadTasks(project, { strict: true, persistMigrations: true, unsaved });
		const idx = tasks.findIndex((t) => t.id === taskId);
		if (idx === -1) throw new Error(`Task not found: ${taskId}`);
		if (tasks[idx][TERMINAL_BACKEND_FIELD] === backend) return { ...tasks[idx] };
		const { task: updated, changed } = applyTaskUpdate(tasks, idx, { [TERMINAL_BACKEND_FIELD]: backend });
		if (changed) await rawSaveTasks(project, tasks, unsaved);
		return updated;
	});
}

export async function deleteTask(
	project: Project,
	taskId: string,
): Promise<void> {
	return withTasksLock(project, async () => {
		log.info("Deleting task", { taskId, projectId: project.id });
		const tasks = await rawLoadTasks(project, { strict: true, persistMigrations: true });
		const filtered = tasks.filter((t) => t.id !== taskId);
		await rawSaveTasks(project, filtered);
		// After the record: a crash in between leaves an orphan folder, never a task without its conversation.
		if (tasks.some((t) => t.id === taskId && (isDev3Variant(t) || t.harnessChats?.length))) await removeDev3TaskFolder(project, taskId);
	});
}

/** A dev3 task's conversation folder (D2): its pi session, run ledger and inbox. */
function dev3TaskFolder(project: Project, taskId: string): string {
	return `${liveProjectDataDir(project)}/harness/${taskId}`;
}

/** Part of the user's delete or move, like its worktree: the folder belongs to that task alone. */
async function removeDev3TaskFolder(project: Project, taskId: string): Promise<void> {
	await rm(dev3TaskFolder(project, taskId), { recursive: true, force: true }).catch((error) => {
		log.warn("Could not remove a dev3 task's conversation folder", { taskId: taskId.slice(0, 8), error: String(error) });
	});
}

/** One task as the disk holds it, null when no board has it. Throws when a board cannot be read: for a caller that acts on absence. */
export async function findTaskStrict(projectId: string, taskId: string): Promise<{ project: Project; task: Task } | null> {
	const projects = [...await rawLoadAllProjects({ strict: true }), ...await rawLoadAllVirtualProjects({ strict: true })];
	const project = projects.find((each) => each.id === projectId && !each.deleted);
	if (!project) return null;
	const task = (await rawLoadTasks(project, { strict: true })).find((each) => each.id === taskId);
	return task ? { project, task } : null;
}

export async function getTask(
	project: Project,
	taskId: string,
): Promise<Task> {
	const task = (await rawLoadTasks(project)).find((t) => t.id === taskId);
	if (!task || isHiddenHarnessTask(task)) throw new Error(`Task not found: ${taskId}`);
	return { ...task };
}

/**
 * Relocate a single **To Do** task to another project — a true move (same `id`,
 * disappears from the source board). This is the one decision-rich seam for the
 * feature; the RPC handler above it is pure wiring.
 *
 * Portable fields (title, description, overview, notes, history, priority,
 * `automationId`, `createdAt`, …) travel unchanged, except that a bare `seq:N` /
 * `pr:N` in the text gains the source project, as it did not name the target's, and a
 * relative path only the source holds becomes its `path:` token. Project-scoped fields are
 * re-derived: `projectId` → target, `seq` → next free target seq, `baseBranch`
 * → the target project's default. Labels match by NAME (attach the target
 * project's same-name label, else drop — never auto-create). `customColumnId`,
 * `opsWorkDir`, `attachedRepo`, `opsWorktree`, `scheduledLaunch`, `launchAfter` and the
 * `blocked-by` relations are cleared (target has different columns; a deferred launch carries
 * the old project's agent/branch config, and a dependency points at a task on the old board).
 *
 * Guards: only `status === "todo"` is movable; the target must be a different,
 * non-deleted project (cross-kind git↔virtual moves are allowed — a To Do task
 * has no git state).
 *
 * Crash safety: both projects' task files are locked (acquired in a canonical
 * sorted order so two opposite-direction moves cannot deadlock). We append to
 * the target and read-back-verify it landed (decision 082 pattern) BEFORE
 * removing from the source, so the worst crash outcome is a harmless duplicate,
 * never a lost task. Only file CONTENTS change — no path is renamed or moved
 * (frozen ~/.dev3.0 layout, AGENTS.md).
 */
export async function moveTaskToProject(
	sourceProject: Project,
	targetProject: Project,
	taskId: string,
): Promise<Task> {
	if (sourceProject.id === targetProject.id) {
		throw new Error("Cannot move a task to the project it is already in");
	}
	if (targetProject.deleted) {
		throw new Error("Cannot move a task to a deleted project");
	}

	const sourceFile = tasksFile(sourceProject);
	const targetFile = tasksFile(targetProject);
	// Canonical lock order (sorted paths) so concurrent A→B and B→A moves can
	// never deadlock — both acquire the lower path first.
	const [firstLock, secondLock] = [sourceFile, targetFile].sort();

	return withFileLock(firstLock, () =>
		withFileLock(secondLock, async () => {
			log.info("Moving task to project", { taskId, from: sourceProject.id, to: targetProject.id });
			const sourceTasks = await rawLoadTasks(sourceProject, { strict: true, persistMigrations: true });
			const source = sourceTasks.find((t) => t.id === taskId);
			if (!source) throw new Error(`Task not found: ${taskId}`);
			if (source.status !== "todo") {
				throw new Error(`Only To Do tasks can be moved between projects (task ${taskId} is ${source.status})`);
			}

			const targetTasks = await rawLoadTasks(targetProject, { strict: true, persistMigrations: true });

			// Labels: match by name, drop the rest. No labels are auto-created.
			const sourceLabelNameById = new Map((sourceProject.labels ?? []).map((l) => [l.id, l.name]));
			const targetLabelIdByName = new Map((targetProject.labels ?? []).map((l) => [l.name, l.id]));
			const remappedLabelIds: string[] = [];
			for (const id of source.labelIds ?? []) {
				const name = sourceLabelNameById.get(id);
				if (name === undefined) continue;
				const targetId = targetLabelIdByName.get(name);
				if (targetId) remappedLabelIds.push(targetId);
			}

			const now = new Date().toISOString();
			// Bare refs in the task's text named the source board's tasks, except its refs to
			// itself, which follow it to its new seq; plain paths named the source's files.
			const seq = nextSeq(targetTasks);
			const retargetTitle = (text: string) => renumberSelfRefs(qualifyRefsFor(text, sourceProject.id, targetProject.id), sourceProject, source.seq, seq);
			const sourceRoot = sourceProject.kind !== "virtual" ? sourceProject.path : "";
			const targetRoot = targetProject.kind !== "virtual" && targetProject.path ? targetProject.path : null;
			// One memo per move: the disk checks run under both locks, so their cap is per move.
			const sourceOnly = sourceRoot ? writerOnly(sourceRoot, targetRoot) : null;
			const retarget = (text: string) => {
				const refs = retargetTitle(text);
				if (!sourceOnly) return refs;
				try {
					return qualifyPathsFor(refs, sourceProject.id, targetProject.id, sourceOnly);
				} catch (err) {
					log.warn("Move: path qualification skipped", { taskId, error: String(err) });
					return refs;
				}
			};
			const optional = (fn: (text: string) => string) => (text: string | null | undefined) => (text ? fn(text) : text);
			const moved: Task = {
				...source,
				title: retargetTitle(source.title),
				description: retarget(source.description),
				customTitle: optional(retargetTitle)(source.customTitle),
				overview: optional(retarget)(source.overview),
				userOverview: optional(retarget)(source.userOverview),
				...(source.notes ? { notes: source.notes.map((note) => ({ ...note, content: retarget(note.content) })) } : {}),
				projectId: targetProject.id,
				seq,
				baseBranch: deriveTaskBaseBranch(targetProject),
				labelIds: remappedLabelIds,
				customColumnId: null,
				opsWorkDir: null,
				attachedRepo: null,
				opsWorktree: undefined,
				scheduledLaunch: null,
				launchAfter: null,
				relations: (source.relations ?? []).filter((r) => r.type !== "blocked-by"),
				taskDirLocation: storesInProject(liveStorage(targetProject)) ? "project" : undefined,
				updatedAt: now,
			};

			targetTasks.push(moved);

			// The conversation goes first: a crash after it leaves a copy behind, never a task without its conversation.
			const dev3Folder = (isDev3Variant(source) || source.harnessChats?.length) && existsSync(dev3TaskFolder(sourceProject, taskId));
			if (dev3Folder) await cp(dev3TaskFolder(sourceProject, taskId), dev3TaskFolder(targetProject, taskId), { recursive: true, force: false });
			await rawSaveTasks(targetProject, targetTasks);

			// Verify the append landed before removing the source copy — the same
			// read-back guard addTask uses (decision 082). If it did not persist we
			// throw WITHOUT touching the source, so the task is never lost.
			const persisted = await rawLoadTasks(targetProject, { strict: true });
			if (!persisted.some((t) => t.id === moved.id)) {
				log.error("Move verification failed — target write did not persist", { taskId, to: targetProject.id });
				throw new Error(
					`Task ${taskId} failed to persist in target project ${targetProject.id} ` +
					`(verification read-back did not find it). Source left untouched — no data lost.`,
				);
			}

			const remainingSource = sourceTasks.filter((t) => t.id !== taskId);
			await rawSaveTasks(sourceProject, remainingSource);
			if (dev3Folder) await removeDev3TaskFolder(sourceProject, taskId);

			log.info("Task moved to project", { taskId, seq: moved.seq, to: targetProject.id });
			return moved;
		}),
	);
}

const OWN_HARNESS_OFF_ERROR = `${OWN_AGENT_OFF}. Turn it on in Settings → Advanced Experience first.`;

/**
 * Apply `updates` to `tasks[idx]` in place. `changed` tells the caller whether the
 * array was touched at all, so a no-op never rewrites the file: on a big board
 * (the largest one measured runs a 14 MB tasks.json) an agent hook reporting an
 * already-recorded value used to burn a full parse+serialize+write per call, ~11
 * times a second, which pinned the event loop and froze the UI. See the
 * 2026-08-16 freeze record.
 */
function applyTaskUpdate(
	tasks: Task[],
	idx: number,
	updates: Partial<Task>,
	options?: {
		ifStatus?: string;
		ifStatusNot?: string;
	},
): { task: Task; changed: boolean } {
	const currentTask = tasks[idx];
	// Origin is a creation-time fact: no update path may set, change or clear it.
	if ("origin" in updates) {
		const { origin: _origin, ...rest } = updates;
		updates = rest;
	}
	// Bypass never carries over to code found to be someone else's later: only a launch or the person marks it.
	if (updates.foreignCode && !currentTask.foreignCode) {
		const { harnessChats } = currentTask;
		updates = {
			foreignBypass: undefined,
			...(harnessChats?.some((chat) => chat.foreignBypass) ? { harnessChats: harnessChats.map(({ foreignBypass: _mark, ...chat }) => chat) } : {}),
			...updates,
		};
	}
	// A started dev3 task stays one: a launch path that stamps a terminal agent's pick would turn its conversation into a
	// terminal task with no session. Unstarted, nothing runs yet, so the Launch dialog may pick any agent for it.
	if (isDev3Variant(currentTask) && !isUnstartedTask(currentTask) && "agentId" in updates && updates.agentId !== DEV3_AGENT_ID) {
		const { agentId: _agent, configId: _config, accountId: _account, bedrockProfile: _profile, ...rest } = updates;
		updates = rest;
	}
	// The other way is refused once the task has a workspace (its tmux session would be orphaned) or while the
	// setting is off (the card would vanish).
	if (!isDev3Variant(currentTask) && updates.agentId === DEV3_AGENT_ID) {
		if (!isUnstartedTask(currentTask)) throw new Error(`Task ${currentTask.seq} already ran in a terminal; it cannot move to ${OWN_AGENT_FULL_NAME.en}`);
		if (!isOwnHarnessEnabled()) throw new Error(OWN_HARNESS_OFF_ERROR);
	}
	// Authoritative guard check (runs inside the file lock).
	if (isStatusGuardBlocked(currentTask.status, options)) {
		return { task: { ...currentTask }, changed: false };
	}
	// An empty patch carries no information — bumping `updatedAt` for it would be
	// the only reason to write, and nothing displays a timestamp nobody changed.
	if (Object.keys(updates).length === 0) {
		return { task: { ...currentTask }, changed: false };
	}
	const now = new Date().toISOString();
	// A move to a different RENDERED column happens either when the builtin status
	// changes, or when only customColumnId changes (builtin <-> custom column that
	// share the same status). Both refresh `movedAt`; the card's position inside the
	// new column is derived from the sort setting, never persisted.
	const statusChanged = updates.status !== undefined && updates.status !== currentTask.status;
	const customColumnChanged =
		updates.customColumnId !== undefined && (updates.customColumnId ?? null) !== (currentTask.customColumnId ?? null);
	const renderedColumnChanged = statusChanged || customColumnChanged;
	const prevTitle = getTaskTitle(currentTask);
	const prevOverview = getTaskOverview(currentTask);

	const lifecycleStartedAt =
		statusChanged &&
		updates.status === "in-progress" &&
		(currentTask.status === "completed" || currentTask.status === "cancelled" || !currentTask.lifecycleStartedAt)
			? now
			: undefined;
	// A finished task has nobody left to message: its `dev3 pr watch` subscriptions end with it.
	const endsTask = statusChanged && (updates.status === "completed" || updates.status === "cancelled");
	const updatesWithLifecycle: Partial<Task> = {
		...(currentTask.usageLimit && (renderedColumnChanged || updates.hibernated) ? { usageLimit: undefined } : {}),
		...updates,
		...(lifecycleStartedAt ? { lifecycleStartedAt } : {}),
		...(endsTask ? { prWatches: null, ...(currentTask.awaitedApprovals ? { awaitedApprovals: null } : {}) } : {}),
	};

	// When the builtin status changes, finalize the wall-clock spent in the status
	// being left (credited to `statusDurations`) and stamp `statusEnteredAt` for the
	// new one. Custom-column-only moves keep the same status, so they don't finalize
	// a bucket — hence this is gated on `statusChanged`, not `renderedColumnChanged`.
	// See {@link Task.statusDurations} / the Productivity "Time invested" split.
	const statusTimePatch: Partial<Task> = statusChanged ? accumulateStatusDuration(currentTask, now) : {};

	if (renderedColumnChanged) {
		tasks[idx] = { ...tasks[idx], ...updatesWithLifecycle, ...statusTimePatch, movedAt: now, updatedAt: now };
	} else {
		tasks[idx] = { ...tasks[idx], ...updatesWithLifecycle, updatedAt: now };
	}

	recordTitleOverviewHistory(tasks, idx, prevTitle, prevOverview, now);
	if (renderedColumnChanged) {
		recordTaskMovement(tasks, idx, {
			id: crypto.randomUUID(),
			at: now,
			kind: statusChanged ? "status" : "column",
			from: currentTask.status,
			to: tasks[idx].status,
			fromColumnId: currentTask.customColumnId ?? null,
			toColumnId: tasks[idx].customColumnId ?? null,
		});
	}

	return { task: tasks[idx], changed: true };
}

/**
 * Append a movement to the task's log. Split out so both insert sites (creation
 * and every rendered-column change) go through one capped writer.
 */
function recordTaskMovement(tasks: Task[], idx: number, movement: TaskMovement): void {
	const { movements, dropped } = appendTaskMovement(tasks[idx].movements, movement);
	tasks[idx] = {
		...tasks[idx],
		movements,
		...(dropped > 0 ? { movementsDropped: (tasks[idx].movementsDropped ?? 0) + dropped } : {}),
	};
}

/**
 * Append a snapshot to the task's history when its effective (displayed) title
 * or overview changed. Each entry captures both values so it stands alone. No
 * entry is written when neither changed (e.g. status-only moves).
 */
function recordTitleOverviewHistory(
	tasks: Task[],
	idx: number,
	prevTitle: string,
	prevOverview: string | null,
	now: string,
): void {
	const nextTitle = getTaskTitle(tasks[idx]);
	const nextOverview = getTaskOverview(tasks[idx]);
	const titleChanged = nextTitle !== prevTitle;
	const overviewChanged = nextOverview !== prevOverview;
	if (!titleChanged && !overviewChanged) return;
	const changed: TaskHistoryChange = titleChanged && overviewChanged ? "both" : titleChanged ? "title" : "overview";
	const entry: TaskHistoryEntry = { at: now, title: nextTitle, overview: nextOverview, changed };
	tasks[idx] = { ...tasks[idx], history: [...(tasks[idx].history ?? []), entry] };
}

/**
 * Compute the {@link Task.statusDurations} + {@link Task.statusEnteredAt} patch for a
 * status transition: credit the wall-clock spent in the status being left, then
 * stamp the entry time of the new status. The reference for "when did we enter the
 * leaving status" is `statusEnteredAt`, falling back to `movedAt`/`createdAt` for
 * tasks that predate this tracking so their first tracked stint is a best-effort
 * estimate rather than zero.
 */
function accumulateStatusDuration(currentTask: Task, nowIso: string): Partial<Task> {
	const enteredIso = currentTask.statusEnteredAt ?? currentTask.movedAt ?? currentTask.createdAt;
	const delta = Date.parse(nowIso) - Date.parse(enteredIso);
	const durations: Partial<Record<TaskStatus, number>> = { ...(currentTask.statusDurations ?? {}) };
	if (Number.isFinite(delta) && delta > 0) {
		durations[currentTask.status] = (durations[currentTask.status] ?? 0) + delta;
	}
	return { statusDurations: durations, statusEnteredAt: nowIso };
}

/**
 * Add real UI attention time (ms) to a task's {@link Task.focusMs} — and its
 * per-hour split to {@link Task.focusByHour} — in place under the file lock. Deliberately minimal — it does NOT touch `updatedAt`, `movedAt`,
 * or the title/overview history, so the focus tracker's periodic flushes don't spam
 * board re-sorts or history entries. No-op for non-positive deltas or unknown ids.
 */
export async function addTaskFocusMs(
	project: Project,
	taskId: string,
	ms: number,
	byHour: Record<string, number> = {},
): Promise<void> {
	if (!(ms > 0)) return;
	return withSharedTasksWrite(project, async (unsaved) => {
		const tasks = await rawLoadTasks(project, { strict: true, persistMigrations: true, unsaved });
		const idx = tasks.findIndex((t) => t.id === taskId);
		if (idx === -1) return;
		const focusByHour = { ...(tasks[idx].focusByHour ?? {}) };
		for (const [hour, hourMs] of Object.entries(byHour)) {
			if (hourMs > 0) focusByHour[hour] = (focusByHour[hour] ?? 0) + Math.round(hourMs);
		}
		tasks[idx] = {
			...tasks[idx],
			focusMs: (tasks[idx].focusMs ?? 0) + Math.round(ms),
			...(Object.keys(focusByHour).length > 0 ? { focusByHour } : {}),
		};
		await rawSaveTasks(project, tasks, unsaved);
	});
}

/**
 * Attention spent on a project with no task open (board triage, project terminal,
 * settings), keyed by project id. Its own file so the flushes never rewrite
 * projects.json, and so the ever-growing hour map never rides on `Project`.
 */
const PROJECT_FOCUS_FILE = `${DEV3_HOME}/project-focus.json`;

const isObjectRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isPositiveMs = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Every installed version reads this file, so keep only what the readers can sum; null drops the entry. */
function normalizeProjectFocus(raw: unknown): ProjectFocus | null {
	if (!isObjectRecord(raw)) return null;
	const focusByHour: Record<string, number> = {};
	if (isObjectRecord(raw.focusByHour)) {
		for (const [hour, ms] of Object.entries(raw.focusByHour)) if (isPositiveMs(ms)) focusByHour[hour] = ms;
	}
	return { focusMs: isPositiveMs(raw.focusMs) ? raw.focusMs : 0, focusByHour };
}

/** `strict` (the write path) throws on anything but a missing file, so a failed read never rewrites the file as empty. */
async function rawLoadProjectFocus(strict = false): Promise<Record<string, ProjectFocus>> {
	try {
		const parsed = JSON.parse(await readFile(PROJECT_FOCUS_FILE, "utf8"));
		if (!isObjectRecord(parsed)) throw new Error("project-focus.json is not an object");
		const all: Record<string, ProjectFocus> = {};
		for (const [projectId, raw] of Object.entries(parsed)) {
			const entry = normalizeProjectFocus(raw);
			if (entry) all[projectId] = entry;
		}
		return all;
	} catch (err: any) {
		if (err?.code === "ENOENT") return {};
		if (strict) throw err;
		log.warn("Failed to read project focus (treated as empty)", { error: String(err) });
		return {};
	}
}

/** Board-level focus per project id; `{}` when none was recorded. */
export function loadProjectFocus(): Promise<Record<string, ProjectFocus>> {
	return rawLoadProjectFocus();
}

/** Add board-level attention to a project, like {@link addTaskFocusMs} does for a task. */
export async function addProjectFocusMs(projectId: string, ms: number, byHour: Record<string, number> = {}): Promise<void> {
	if (!(ms > 0)) return;
	await withFileLock(PROJECT_FOCUS_FILE, async () => {
		const all = await rawLoadProjectFocus(true);
		const entry = all[projectId] ?? { focusMs: 0, focusByHour: {} };
		for (const [hour, hourMs] of Object.entries(byHour)) {
			if (hourMs > 0) entry.focusByHour[hour] = (entry.focusByHour[hour] ?? 0) + Math.round(hourMs);
		}
		entry.focusMs += Math.round(ms);
		all[projectId] = entry;
		await atomicWriteFile(PROJECT_FOCUS_FILE, JSON.stringify(all));
	});
}

// ---- Preferences ----

const PREFERENCES_FILE = `${DEV3_HOME}/preferences.json`;

interface Preferences {
	lastPickedFolder?: string;
	/** Last AWS profile picked in a launch dialog, per project id (null = none). */
	bedrockProfileByProject?: Record<string, string | null>;
}

async function rawLoadPreferences(): Promise<Preferences> {
	try {
		return JSON.parse(await readFile(PREFERENCES_FILE, "utf8")) as Preferences;
	} catch (err: any) {
		if (err.code === "ENOENT") return {};
		return {};
	}
}

async function rawSavePreferences(prefs: Preferences): Promise<void> {
	ensureDir(PREFERENCES_FILE);
	await writeFile(PREFERENCES_FILE, JSON.stringify(prefs, null, 2));
}

export async function getLastPickedFolder(): Promise<string | undefined> {
	const prefs = await rawLoadPreferences();
	return prefs.lastPickedFolder;
}

export async function setLastPickedFolder(folder: string): Promise<void> {
	return withFileLock(PREFERENCES_FILE, async () => {
		const prefs = await rawLoadPreferences();
		prefs.lastPickedFolder = folder;
		await rawSavePreferences(prefs);
	});
}

/** The AWS profile the launch dialogs preselect for this project; undefined
 *  when the project never launched with an explicit pick. */
export async function getRememberedBedrockProfile(projectId: string): Promise<string | null | undefined> {
	const prefs = await rawLoadPreferences();
	const byProject = prefs.bedrockProfileByProject ?? {};
	return projectId in byProject ? byProject[projectId] : undefined;
}

/** Remember the last explicit AWS profile pick among `picks` (undefined = no pick). */
export async function rememberBedrockProfile(projectId: string, picks: Array<string | null | undefined>): Promise<void> {
	const explicit = picks.filter((pick): pick is string | null => pick !== undefined);
	if (explicit.length === 0) return;
	const pick = explicit[explicit.length - 1];
	return withFileLock(PREFERENCES_FILE, async () => {
		const prefs = await rawLoadPreferences();
		if (prefs.bedrockProfileByProject?.[projectId] === pick) return;
		prefs.bedrockProfileByProject = { ...prefs.bedrockProfileByProject, [projectId]: pick };
		await rawSavePreferences(prefs);
	});
}

// ---- Tip State ----

const TIP_STATE_FILE = `${DEV3_HOME}/tip-state.json`;

const DEFAULT_TIP_STATE: TipState = {
	snoozedUntil: 0,
	seen: {},
	rotationIndex: 0,
};

async function rawLoadTipState(): Promise<TipState> {
	try {
		const data = JSON.parse(await readFile(TIP_STATE_FILE, "utf8"));
		return { ...DEFAULT_TIP_STATE, ...data };
	} catch {
		return { ...DEFAULT_TIP_STATE };
	}
}

async function rawSaveTipState(state: TipState): Promise<void> {
	ensureDir(TIP_STATE_FILE);
	await Bun.write(TIP_STATE_FILE, JSON.stringify(state, null, 2));
}

export async function loadTipState(): Promise<TipState> {
	return rawLoadTipState();
}

export async function saveTipState(patch: Partial<TipState>): Promise<TipState> {
	return withFileLock(TIP_STATE_FILE, async () => {
		const current = await rawLoadTipState();
		const updated = { ...current, ...patch };
		if (patch.seen) {
			updated.seen = { ...current.seen, ...patch.seen };
		}
		await rawSaveTipState(updated);
		return updated;
	});
}

export async function resetTipState(): Promise<TipState> {
	return withFileLock(TIP_STATE_FILE, async () => {
		const fresh = { ...DEFAULT_TIP_STATE };
		await rawSaveTipState(fresh);
		return fresh;
	});
}

// ---- Last Route (persisted across every app restart: quit, reboot, update) ----
//
// The renderer persists the current route here (debounced on navigation) so the
// app reopens on the surface the user last had open, mirroring the window
// position restore. Unlike a one-shot update handoff, this file is NOT cleared
// on read — it always reflects the last known route until the next navigation
// overwrites it.

const LAST_ROUTE_FILE = `${DEV3_HOME}/last-route.json`;

export async function saveLastRoute(route: string): Promise<void> {
	ensureDir(LAST_ROUTE_FILE);
	await writeFile(LAST_ROUTE_FILE, route, "utf-8");
}

export async function loadLastRoute(): Promise<string | null> {
	try {
		const data = await readFile(LAST_ROUTE_FILE, "utf-8");
		return data || null;
	} catch {
		// Missing/unreadable file — no route to restore.
		return null;
	}
}
