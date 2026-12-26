import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import type { Project, Task } from "../shared/types";
import { taskDir } from "./git";
import { folderWorkDir } from "./task-folder";
import { atomicWriteFile } from "./atomic-write";
import type { HandoffJob } from "./conversation-handoff-job";
import { runHandoffJob } from "./conversation-handoff-runner";
import { conversationDumpDir } from "./conversation-parse";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { traceJob } from "./stall-breadcrumbs";
import { taskSessionIds } from "./task-sessions";

/**
 * Archiving a task's conversations when the task reaches a terminal status.
 *
 * Two clocks make this the last chance: Claude Code prunes its own transcripts on
 * a retention window (~30 days by default), and dev3 nulls the worktree path the
 * store was keyed on the moment a task completes. A conversation dev3 never
 * copied is a conversation dev3 loses.
 *
 * Written exactly once per terminal transition, and deliberately NOT after every
 * agent reply: parsing is cheap (the largest transcript on this machine, 138 MB,
 * parses in ~190 ms) but writing is not — that same conversation projects to a
 * 4 MB dump, and the largest dump measured was 15 MB. A per-reply rewrite would
 * spend megabytes per turn to save milliseconds per read.
 */

const log = createLogger("conversation-archive");
/** The task's folder waits for its archive, so a worker that hangs must not keep it for good. */
const TIMEOUT_MS = 5 * 60_000;
let lastArchive: Promise<unknown> = Promise.resolve();

type ArchiveJob = Extract<HandoffJob, { kind: "archive" }>;

/** One at a time: each looks into every Codex session on the machine, and many tasks may end at once. */
function archive(job: ArchiveJob): Promise<string[]> {
	const archived = lastArchive.then(() => traceJob("conversation archive", () => runHandoffJob(job, { timeoutMs: TIMEOUT_MS })));
	lastArchive = archived.catch(() => {});
	return archived.then((result) => (result.kind === "archive" ? result.files : []));
}

/** An archive that failed, for the next starts: the agents' own transcripts outlive the worktree by weeks. */
interface PendingArchive {
	job: ArchiveJob;
	tries: number;
}
const PENDING_DIR = `${DEV3_HOME}/pending-archives`;
const MAX_TRIES = 5;

async function keepPending(taskId: string, job: ArchiveJob): Promise<void> {
	try {
		await mkdir(PENDING_DIR, { recursive: true });
		await atomicWriteFile(`${PENDING_DIR}/${taskId}.json`, JSON.stringify({ job, tries: 0 } satisfies PendingArchive));
	} catch (error) {
		log.error("Could not note a failed archive", { taskId: taskId.slice(0, 8), error: String(error) });
	}
}

/** Archives what failed before the last quit. Called once per start. */
export async function retryPendingArchives(dir = PENDING_DIR): Promise<void> {
	for (const name of (await readdir(dir).catch(() => [])).filter((each) => each.endsWith(".json"))) {
		const path = `${dir}/${name}`;
		try {
			const { job, tries } = JSON.parse(await readFile(path, "utf8")) as PendingArchive;
			// A deleted task's folder must not come back.
			if (existsSync(dirname(job.dir))) {
				try {
					log.info("Archived task conversations after an earlier failure", { taskId: name.slice(0, 8), files: (await archive(job)).length });
				} catch (error) {
					log.warn("Could not archive task conversations again", { taskId: name.slice(0, 8), tries: tries + 1, error: String(error) });
					if (tries + 1 < MAX_TRIES) {
						await atomicWriteFile(path, JSON.stringify({ job, tries: tries + 1 } satisfies PendingArchive));
						continue;
					}
				}
			}
			await rm(path, { force: true });
		} catch (error) {
			log.warn("Unreadable pending archive", { taskId: name.slice(0, 8), error: String(error) });
		}
	}
}

/**
 * Dump every parseable conversation of a task about to go terminal. Returns the
 * files written. Never throws: an archive is not worth failing a completion over.
 */
export async function dumpTerminalTaskConversations(
	project: Project,
	task: Task,
	derivedWorktreePath: string | null = null,
): Promise<string[]> {
	const workingDir = task.worktreePath
		?? derivedWorktreePath
		?? folderWorkDir(project, task);
	if (!workingDir) return [];

	let job: ArchiveJob | null = null;
	try {
		job = {
			kind: "archive",
			worktreePath: workingDir,
			home: homedir(),
			dir: conversationDumpDir(taskDir(project, task)),
			sessionIds: taskSessionIds(project, task, workingDir),
		};
		const written = await archive(job);
		if (written.length === 0) return [];
		log.info("Archived task conversations", {
			taskId: task.id.slice(0, 8),
			files: written.length,
		});
		return written;
	} catch (err) {
		log.warn("Could not archive task conversations; the next start tries again", { taskId: task.id.slice(0, 8), error: String(err) });
		if (job) await keepPending(task.id, job);
		return [];
	}
}
