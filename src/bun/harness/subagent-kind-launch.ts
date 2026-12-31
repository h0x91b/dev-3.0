/**
 * Turns the name a parent gives as `role` into a built-in role, or into one of the user's own subagents: the role its
 * access names, with the user's instructions. What a child started with is kept beside its session, so a Restart still
 * has it after the user deleted the definition.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findKind, isKnownKind, KIND_ACCESS_ROLE, kindNameKey, kindsForProject, parseStoredKind, type SubagentKind, type SubagentKindList } from "../../shared/harness-subagent-kinds";
import { type HarnessSubagentRole, isSubagentRole, REVIEWER_TOOL_ROLE, roleToolName, SUBAGENT_ROLES } from "../../shared/harness-subagent-roles";
import { SUBAGENT_DIR } from "./protocol";

export type NamedSubagent = { ok: true; role: HarnessSubagentRole; kind?: SubagentKind } | { ok: false; error: string };

const MAX_SHOWN_NAME = 64;
const shownName = (name: string) => JSON.stringify(name.length > MAX_SHOWN_NAME ? `${name.slice(0, MAX_SHOWN_NAME)}…` : name);

/**
 * `before`: the definition a failed child started with, when this call goes on for one. A changed definition wins over
 * it, since the user may have changed it for that very reason; a deleted one lives on for this attempt alone.
 */
export function namedSubagent(name: string, { list, projectId, before }: { list: () => SubagentKindList; projectId: string; before?: SubagentKind | null }): NamedSubagent {
	const key = kindNameKey(name);
	if (key === REVIEWER_TOOL_ROLE) return { ok: true, role: "reviewer" };
	if (isSubagentRole(key) && key !== "reviewer") return { ok: true, role: key };
	const read = list();
	const kinds = read.status === "ok" ? kindsForProject(read.kinds, projectId) : [];
	const isBefore = !!before && kindNameKey(before.name) === key;
	const kind = (isBefore ? kinds.find((each) => each.id === before.id) : null) ?? findKind(kinds, name) ?? (isBefore ? before : null);
	if (kind) return { ok: true, role: KIND_ACCESS_ROLE[kind.access], kind };
	if (read.status === "damaged" && key === "reviewer") return { ok: false, error: "Cannot check for a custom Reviewer. Use builtin:reviewer for the built-in role." };
	if (read.status === "damaged") return { ok: false, error: `not started: dev3 cannot read the user's own subagents now, so only ${SUBAGENT_ROLES.map(roleToolName).join(", ")} work. Tell the user to look in Settings → Agents` };
	if (read.unknown.some((each) => kindNameKey(each.name) === key)) return { ok: false, error: `not started: ${shownName(name)} was made with a newer dev3, and this one cannot run it` };
	if (key === "reviewer") return { ok: true, role: "reviewer" };
	const known = [...SUBAGENT_ROLES.map(roleToolName), ...kinds.map((each) => each.name)].join(", ");
	return { ok: false, error: `not started: there is no subagent called ${shownName(name)}. There are: ${known}. If the user named one that is missing, tell them which you used instead` };
}

const kindFile = (dir: string, sessionId: string) => join(dir, SUBAGENT_DIR, `${sessionId}.kind.json`);

/** `dir`: the chat's data folder. */
export function keepStartedKind(dir: string, sessionId: string, kind: SubagentKind): void {
	mkdirSync(join(dir, SUBAGENT_DIR), { recursive: true });
	const file = kindFile(dir, sessionId);
	const temp = `${file}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify(kind), { mode: 0o600 });
		renameSync(temp, file);
	} finally {
		rmSync(temp, { force: true });
	}
}

/** Null when the child was a built-in's, or its copy cannot be read. */
export function readStartedKind(dir: string, sessionId: string): SubagentKind | null {
	try {
		const kind = parseStoredKind(JSON.parse(readFileSync(kindFile(dir, sessionId), "utf8")));
		return isKnownKind(kind) ? kind : null;
	} catch {
		return null;
	}
}

/** What the child is told after dev3's own rules for subagents; null when the user wrote none. */
export function userInstructions({ name, instructions }: { name: string; instructions?: string }): string | null {
	return instructions ? `The user set you up as their subagent "${name}". Their instructions for every task you get:\n\n${instructions}` : null;
}
