import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Worker } from "node:worker_threads";
import { formatBytes } from "../cli/commands/doctor-worktrees";
import { harnessTaskDataDir } from "../shared/project-storage";
import { withFileLock } from "./file-lock";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { loadSettings } from "./settings";
import type { WorktreeCleanupResult } from "./worktree-cleanup-job";
import { type ChatImageRetentionDeps, runChatImageRetention } from "./chat-image-retention";
import { runSharedMediaRetention, tombstonePrunedClips, type SharedMediaRetentionDeps } from "./shared-media-retention";

const log = createLogger("worktree-cleanup");

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Never right after launch: startup is busy enough, and a restart loop must not re-run it. */
export const INITIAL_DELAY_MS = HOUR_MS;
const CHECK_INTERVAL_MS = HOUR_MS;
const WORKER_TIMEOUT_MS = 2 * HOUR_MS;

/**
 * Shared by every installed version on the machine. `lastStartedAt` is written
 * BEFORE the run, under a file lock, so a second version (or a crash loop) sees
 * the claim and skips instead of pruning the same tree concurrently.
 */
export interface WorktreeCleanupState {
	lastStartedAt?: string;
	lastFinishedAt?: string;
	lastResult?: { freedBytes: number; removedDirs: number; removedMediaFiles?: number; failed: number; scannedDirs: number };
	lastError?: string;
	/** First shared-media retention run on this machine; starts the rollout grace (additive field). */
	retentionStartedAt?: string;
	/** The same for chat images, which came later. */
	chatImagesStartedAt?: string;
	/** Everything the chat image pass removed so far, for `dev3 doctor`. */
	chatImagesRemoved?: { files: number; bytes: number };
}

export interface WorktreeCleanupDeps {
	now: () => number;
	enabled: () => Promise<boolean>;
	/** False when the worker bundle is missing — the scan must never run on the host thread. */
	canRun: () => boolean;
	/** Atomically read-modify-write the shared state; returns what `fn` returned. */
	withState: <T>(fn: (state: WorktreeCleanupState) => { next?: WorktreeCleanupState; result: T }) => Promise<T>;
	run: () => Promise<WorktreeCleanupResult>;
}

export function cleanupDue(state: WorktreeCleanupState, now: number): boolean {
	const last = state.lastStartedAt ? Date.parse(state.lastStartedAt) : Number.NaN;
	if (!Number.isFinite(last)) return true;
	// A stamp from the future (clock moved back) must not block cleanup forever.
	return now - last >= DAY_MS || last - now > DAY_MS;
}

/** One check: run the cleanup when it is enabled and no version ran it in the last 24 h. */
export async function checkWorktreeCleanup(deps: WorktreeCleanupDeps): Promise<"ran" | "not-due" | "disabled" | "unavailable" | "failed"> {
	if (!(await deps.enabled())) return "disabled";
	if (!deps.canRun()) return "unavailable";
	const startedAt = deps.now();
	const claimed = await deps.withState((state) =>
		cleanupDue(state, startedAt)
			? { next: { ...state, lastStartedAt: new Date(startedAt).toISOString() }, result: true }
			: { result: false },
	);
	if (!claimed) return "not-due";

	try {
		const result = await deps.run();
		const finishedAt = deps.now();
		await deps.withState((state) => ({
			next: {
				...state,
				lastFinishedAt: new Date(finishedAt).toISOString(),
				lastResult: {
					freedBytes: result.freedBytes,
					removedDirs: result.removedDirs,
					removedMediaFiles: result.removedMediaFiles,
					failed: result.failed,
					scannedDirs: result.scannedDirs,
				},
				lastError: undefined,
			},
			result: undefined,
		}));
		log.info("Daily worktree cleanup finished", {
			freed: formatBytes(result.freedBytes),
			removedDirs: result.removedDirs,
			removedMediaFiles: result.removedMediaFiles,
			failed: result.failed,
			skipped: result.skipped,
			scannedDirs: result.scannedDirs,
			onDiskBefore: formatBytes(result.bytesBefore),
			durationMs: finishedAt - startedAt,
			gzipDiffs: result.afterPrune,
			removed: result.outcomes.map((o) => `${o.projectName ?? "?"}/${o.shortId} ${o.action} ${formatBytes(o.freedBytes)}`),
		});
		return "ran";
	} catch (err) {
		log.error("Daily worktree cleanup failed", { error: String(err) });
		await deps.withState((state) => ({ next: { ...state, lastError: String(err) }, result: undefined })).catch(() => {});
		return "failed";
	}
}

const STATE_FILE = `${DEV3_HOME}/worktree-cleanup.json`;
let workerPath: string | null = null;
let initialTimer: ReturnType<typeof setTimeout> | null = null;
let interval: ReturnType<typeof setInterval> | null = null;
let checkInFlight = false;

export function configureWorktreeCleanupWorker(path: string | null): void {
	workerPath = path;
}

function readState(): WorktreeCleanupState {
	try {
		const parsed = JSON.parse(readFileSync(STATE_FILE, "utf8"));
		return parsed && typeof parsed === "object" ? (parsed as WorktreeCleanupState) : {};
	} catch {
		return {};
	}
}

function runInWorker(path: string): Promise<WorktreeCleanupResult> {
	return new Promise((resolve, reject) => {
		const worker = new Worker(path, { name: "dev3-wt-cleanup", workerData: { dev3Home: DEV3_HOME } });
		let settled = false;
		const finish = (settle: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			void worker.terminate().catch(() => {});
			settle();
		};
		const timer = setTimeout(() => finish(() => reject(new Error("worktree cleanup timed out"))), WORKER_TIMEOUT_MS);
		worker.on("message", (message: { ok: boolean; result?: WorktreeCleanupResult; error?: string }) => {
			finish(() => (message.ok && message.result ? resolve(message.result) : reject(new Error(message.error ?? "worktree cleanup worker failed"))));
		});
		worker.on("error", (error) => finish(() => reject(error)));
		worker.on("exit", (code) => finish(() => reject(new Error(`worktree cleanup worker exited with code ${code}`))));
	});
}

const realDeps: WorktreeCleanupDeps = {
	now: () => Date.now(),
	enabled: async () => (await loadSettings()).autoCleanupTaskHistory !== false,
	canRun: () => workerPath !== null && existsSync(workerPath),
	withState: (fn) =>
		withFileLock(STATE_FILE, async () => {
			const { next, result } = fn(readState());
			if (next) {
				mkdirSync(dirname(STATE_FILE), { recursive: true });
				writeFileSync(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`);
			}
			return result;
		}),
	run: async () => {
		const retentionDeps = await claimRetentionStart(realDeps).then(realRetentionDeps).catch((err) => {
			log.error("Shared media retention unavailable", { error: String(err) });
			return null;
		});
		const retention = retentionDeps
			? await runSharedMediaRetention(retentionDeps).catch((err) => {
				log.error("Shared media retention failed", { error: String(err) });
				return null;
			})
			: null;
		const chatImages = await cleanChatImages(realDeps, realChatImageDeps).catch((err) => {
			log.error("Chat image retention failed", { error: String(err) });
			return null;
		});
		const { removedMediaPaths = [], ...result } = await runInWorker(workerPath!);
		const tombstoned = retentionDeps
			? await tombstonePrunedClips(retentionDeps, removedMediaPaths).catch((err) => {
				log.error("Tombstoning pruned clips failed", { error: String(err) });
				return 0;
			})
			: 0;
		log.info("Shared media retention finished", { removed: retention?.removed ?? 0, freed: formatBytes(retention?.freedBytes ?? 0), skipped: retention?.skipped ?? 0, failed: retention?.failed ?? 0, tombstoned });
		return {
			...result,
			freedBytes: result.freedBytes + (retention?.freedBytes ?? 0) + (chatImages?.freedBytes ?? 0),
			removedMediaFiles: result.removedMediaFiles + (retention?.removed ?? 0),
			failed: result.failed + (retention?.failed ?? 0) + (chatImages?.failed ?? 0),
		};
	},
};

/** The first retention run's time, recorded once and shared by every installed version. */
export async function claimRetentionStart(deps: Pick<WorktreeCleanupDeps, "now" | "withState">, field: "retentionStartedAt" | "chatImagesStartedAt" = "retentionStartedAt"): Promise<number> {
	return deps.withState((state) => {
		const recorded = state[field] ? Date.parse(state[field]) : Number.NaN;
		if (Number.isFinite(recorded)) return { result: recorded };
		const now = deps.now();
		return { next: { ...state, [field]: new Date(now).toISOString() }, result: now };
	});
}

/** The chat image pass, and what it removed added to the total `dev3 doctor` shows. */
export async function cleanChatImages(state: Pick<WorktreeCleanupDeps, "now" | "withState">, depsFor: (startedAt: number) => Promise<ChatImageRetentionDeps>) {
	const result = await runChatImageRetention(await depsFor(await claimRetentionStart(state, "chatImagesStartedAt")));
	if (result.removed > 0 || result.freedBytes > 0) {
		await state.withState((current) => ({
			next: { ...current, chatImagesRemoved: { files: (current.chatImagesRemoved?.files ?? 0) + result.removed, bytes: (current.chatImagesRemoved?.bytes ?? 0) + result.freedBytes } },
			result: undefined,
		}));
	}
	log.info("Chat image retention finished", { ...result, freed: formatBytes(result.freedBytes) });
	return result;
}

async function realChatImageDeps(startedAt: number): Promise<ChatImageRetentionDeps> {
	const { loadProjects, loadTasks, now, updateTaskWith } = await realRetentionDeps(startedAt);
	const { liveStorage } = await import("./project-storage-live");
	return { loadProjects, loadTasks, now, updateTaskWith, startedAt, taskDir: (project, taskId) => harnessTaskDataDir(DEV3_HOME, liveStorage(project), taskId) };
}

/** The host's own data layer: retention writes tombstones under the tasks lock, which the worker cannot. */
async function realRetentionDeps(retentionStartedAt: number): Promise<SharedMediaRetentionDeps> {
	const data = await import("./data");
	const { getPushMessage } = await import("./rpc-handlers/shared");
	return {
		now: () => Date.now(),
		retentionStartedAt,
		loadProjects: async () => [...(await data.loadProjects()), ...(await data.loadVirtualProjects())],
		loadTasks: data.loadTasksUnfiltered,
		updateTaskWith: data.updateTaskWith,
		onTaskUpdated: (project, task) => getPushMessage()?.("taskUpdated", { projectId: project.id, task }),
	};
}

async function tick(deps: WorktreeCleanupDeps): Promise<void> {
	if (checkInFlight) return;
	checkInFlight = true;
	try {
		const outcome = await checkWorktreeCleanup(deps);
		if (outcome === "unavailable") log.warn("Worktree cleanup worker missing; skipping daily cleanup", { workerPath });
	} catch (err) {
		log.error("Worktree cleanup check failed", { error: String(err) });
	} finally {
		checkInFlight = false;
	}
}

/**
 * Daily `dev3 doctor --worktrees --prune-older-than 14d`, never at launch: the first
 * check waits {@link INITIAL_DELAY_MS}, later ones run hourly against the persisted
 * last run. Sanctioned in decisions/2026/10/28/daily-worktree-cleanup.md.
 */
export function startWorktreeCleanupScheduler(deps: WorktreeCleanupDeps = realDeps): void {
	if (initialTimer || interval) return;
	log.info("Worktree cleanup scheduler started", { initialDelayMs: INITIAL_DELAY_MS, checkMs: CHECK_INTERVAL_MS });
	initialTimer = setTimeout(() => {
		initialTimer = null;
		void tick(deps);
		interval = setInterval(() => void tick(deps), CHECK_INTERVAL_MS);
	}, INITIAL_DELAY_MS);
}

export function stopWorktreeCleanupScheduler(): void {
	if (initialTimer) clearTimeout(initialTimer);
	if (interval) clearInterval(interval);
	initialTimer = null;
	interval = null;
}
