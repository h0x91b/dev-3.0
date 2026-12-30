/**
 * Unanswered completion requests on disk, so a restart, usually an automatic update, does not drop them. One file per
 * request, named after the owning process; another dev3 takes it over only when that one is dead, by a rename.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TaskResetConsent } from "../shared/types";
import type { AgentRequestDialog } from "./agent-requests";
import { DEV3_INSTANCE } from "./harness/lock";
import { createLogger } from "./logger";
import { peerEndpointForPid } from "./native-pane-owner";
import { DEV3_HOME } from "./paths";

const log = createLogger("completion-request-store");

export interface StoredCompletionRequest {
	requestId: string;
	taskId: string;
	projectId: string;
	createdAt: number;
	dialog: AgentRequestDialog;
	/** The run the request is about: a later run of the task is not completed on it. */
	run: TaskResetConsent;
	/** The task went to Has Questions for this request, so a decline moves it back out. */
	parked: boolean;
}

const storeDir = () => join(DEV3_HOME, "completion-requests");
const pathFor = (requestId: string, taskId: string) => join(storeDir(), `${requestId}.${taskId}.${process.pid}-${DEV3_INSTANCE.slice(0, 8)}.json`);
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
/** `<requestId>.<taskId>.<pid>-<instance>.json`; both ids are UUID-shaped, so no name points outside the folder. */
const FILE_NAME = new RegExp(`^(${UUID})\\.(${UUID})\\.(\\d+)-[0-9a-f]{8}\\.json$`, "i");

export function saveCompletionRequest(record: StoredCompletionRequest): void {
	const path = pathFor(record.requestId, record.taskId);
	try {
		mkdirSync(storeDir(), { recursive: true });
		writeFileSync(`${path}.tmp`, JSON.stringify({ version: 1, ...record }), { mode: 0o600 });
		renameSync(`${path}.tmp`, path);
	} catch (error) {
		log.warn("Could not keep a completion request; a restart would lose it", { requestId: record.requestId, error: String(error) });
	}
}

/** Deleting needs a writable folder, emptying only a writable file; an empty one is skipped at start as damaged. */
function removeFile(path: string): void {
	try {
		rmSync(path, { force: true });
	} catch {
		try {
			if (existsSync(path)) writeFileSync(path, "");
		} catch (error) {
			log.warn("Could not remove a completion request; a restart may ask it again", { path, error: String(error) });
		}
	}
}

export function forgetCompletionRequest(requestId: string, taskId: string): void {
	removeFile(pathFor(requestId, taskId));
}

/** New work or the run's end outdates the task's request for every dev3, so every owner's file goes. */
export function forgetCompletionRequestsOfTask(taskId: string): void {
	try {
		// Twice: a dev3 starting now may rename a file between the listing and its delete.
		for (let pass = 0; pass < 2; pass++) {
			for (const name of readdirSync(storeDir())) {
				if (FILE_NAME.exec(name)?.[2] === taskId) removeFile(join(storeDir(), name));
			}
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") log.warn("Could not list a task's completion requests; a restart may ask them again", { taskId: taskId.slice(0, 8), error: String(error) });
	}
}

function parseRecord(text: string, requestId: string, taskId: string): StoredCompletionRequest {
	const { version, ...record } = JSON.parse(text) as StoredCompletionRequest & { version: number };
	const complete = version === 1 && record.requestId === requestId
		&& record.taskId === taskId && typeof record.projectId === "string" && typeof record.createdAt === "number"
		&& typeof record.dialog?.taskTitle === "string" && !!record.dialog.subject
		&& typeof record.run === "object" && record.run !== null && typeof record.parked === "boolean";
	if (!complete) throw new Error("incomplete record");
	return record;
}

/** The stored requests this process now owns, newest first; a live dev3 keeps its own. */
export function adoptCompletionRequests(): StoredCompletionRequest[] {
	let names: string[];
	try {
		names = readdirSync(storeDir());
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") log.warn("Could not list the completion requests", { error: String(error) });
		return [];
	}
	const owned: StoredCompletionRequest[] = [];
	for (const name of names) {
		const [, requestId, taskId, pid] = FILE_NAME.exec(name) ?? [];
		if (!requestId || (Number(pid) !== process.pid && peerEndpointForPid(Number(pid)))) continue;
		try {
			const path = join(storeDir(), name);
			const record = parseRecord(readFileSync(path, "utf8"), requestId, taskId);
			renameSync(path, pathFor(requestId, taskId));
			owned.push(record);
		} catch (error) {
			log.warn("A stored completion request could not be loaded; its file stays", { name, error: String(error) });
		}
	}
	return owned.sort((a, b) => b.createdAt - a.createdAt);
}
