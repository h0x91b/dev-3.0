/**
 * What a subagent that has not begun needs to begin later, in this process or the next dev3's: kept beside its session
 * while a restart holds it, and gone before it starts, so nothing can start it twice.
 * decisions/2026/12/23/manual-restart-parks-agents.md
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SubagentRoute } from "../../shared/harness-subagent-roles";
import type { SubagentSpawn } from "./subagent-routing";
import { syncFile } from "./planned-restart";
import { type HarnessTurnRequest, SUBAGENT_DIR } from "./protocol";

/** Env, paths, extensions and permissions are read again when it starts: never stored, as they may hold secrets or change. */
type HeldRequest = Omit<HarnessTurnRequest, "approvals" | "liveConfirmMs" | "taskEnv" | "taskEnvUnset" | "claudeDir" | "extensionPaths" | "trustedExtensions" | "cwd" | "sessionDir">;

export interface HeldSubagent {
	format: 1;
	/** What its route is settled from, when it had none yet. */
	spawn: SubagentSpawn;
	/** Settled already: no later setting moves it, and `request` runs on it. */
	route?: SubagentRoute;
	wallMs: number;
	taskTruncated: boolean;
	request: HeldRequest;
}

const heldFile = (dir: string, sessionId: string) => join(dir, SUBAGENT_DIR, `${sessionId}.held.json`);

export function storedRequest({ approvals: _a, liveConfirmMs: _l, taskEnv: _e, taskEnvUnset: _u, claudeDir: _f, extensionPaths: _p, trustedExtensions: _t, cwd: _c, sessionDir: _d, ...request }: HarnessTurnRequest): HeldRequest {
	return request;
}

export function holdSubagent(dir: string, child: Pick<HeldSubagent, "spawn" | "route"> & { wallMs: number; taskTruncated: boolean; request: HarnessTurnRequest }): void {
	const request = storedRequest(child.request);
	const held: HeldSubagent = { format: 1, spawn: child.spawn, ...(child.route ? { route: child.route } : {}), wallMs: child.wallMs, taskTruncated: child.taskTruncated, request };
	const file = heldFile(dir, request.sessionId);
	const temp = `${file}.${randomUUID()}.tmp`;
	mkdirSync(join(dir, SUBAGENT_DIR), { recursive: true });
	try {
		writeFileSync(temp, JSON.stringify(held), { mode: 0o600 });
		syncFile(temp);
		renameSync(temp, file);
	} finally {
		rmSync(temp, { force: true });
	}
}

export function isSubagentHeld(dir: string, sessionId: string): boolean {
	return existsSync(heldFile(dir, sessionId));
}

/** Null when it cannot be read, or a newer dev3 wrote it. */
export function readHeldSubagent(dir: string, sessionId: string): HeldSubagent | null {
	try {
		const held = JSON.parse(readFileSync(heldFile(dir, sessionId), "utf8")) as HeldSubagent;
		return held.format === 1 && held.request?.sessionId === sessionId && typeof held.spawn?.childId === "string" ? held : null;
	} catch {
		return null;
	}
}

export function dropHeldSubagent(dir: string, sessionId: string): void {
	rmSync(heldFile(dir, sessionId), { force: true });
}
