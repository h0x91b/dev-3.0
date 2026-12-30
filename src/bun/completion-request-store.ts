/**
 * Unanswered completion requests on disk, so a restart, usually an automatic update, does not drop them. One file per
 * request, named after the owning process; another dev3 takes it over only when that one is dead, by a rename.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
	/** The task's own agent asked, so it is the one a decline sends back to work. */
	ownAgentAsks: boolean;
}

const storeDir = () => join(DEV3_HOME, "completion-requests");
const ownerName = () => `${process.pid}-${DEV3_INSTANCE.slice(0, 8)}`;
const pathFor = (requestId: string) => join(storeDir(), `${requestId}.${ownerName()}.json`);
/** `<requestId>.<pid>-<instance>.json`; the id is UUID-shaped, so no name points outside the folder. */
const FILE_NAME = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(\d+)-[0-9a-f]{8}\.json$/i;

export function saveCompletionRequest(record: StoredCompletionRequest): void {
	const path = pathFor(record.requestId);
	try {
		mkdirSync(storeDir(), { recursive: true });
		writeFileSync(`${path}.tmp`, JSON.stringify({ version: 1, ...record }), { mode: 0o600 });
		renameSync(`${path}.tmp`, path);
	} catch (error) {
		log.warn("Could not keep a completion request; a restart would lose it", { requestId: record.requestId, error: String(error) });
	}
}

export function forgetCompletionRequest(requestId: string): void {
	try {
		rmSync(pathFor(requestId), { force: true });
	} catch (error) {
		log.warn("Could not remove a completion request; a restart may ask it again", { requestId, error: String(error) });
	}
}

function parseRecord(text: string, requestId: string): StoredCompletionRequest {
	const { version, ...record } = JSON.parse(text) as StoredCompletionRequest & { version: number };
	const complete = version === 1 && record.requestId === requestId
		&& typeof record.taskId === "string" && typeof record.projectId === "string" && typeof record.createdAt === "number"
		&& typeof record.dialog?.taskTitle === "string" && typeof record.dialog.subject === "object"
		&& typeof record.run === "object" && record.run !== null && typeof record.ownAgentAsks === "boolean";
	if (!complete) throw new Error("incomplete record");
	return record;
}

/** The stored requests this process now owns; a live dev3 keeps its own. */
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
		const [, requestId, pid] = FILE_NAME.exec(name) ?? [];
		if (!requestId || (Number(pid) !== process.pid && peerEndpointForPid(Number(pid)))) continue;
		try {
			const path = join(storeDir(), name);
			const record = parseRecord(readFileSync(path, "utf8"), requestId);
			renameSync(path, pathFor(requestId));
			owned.push(record);
		} catch (error) {
			log.warn("A stored completion request could not be loaded; its file stays", { name, error: String(error) });
		}
	}
	return owned;
}
