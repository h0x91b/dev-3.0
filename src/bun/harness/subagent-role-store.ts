/**
 * Who does each subagent role in every dev3 chat, in a file of its own: an older dev3 drops keys it does not know from
 * `settings.json`. A chat's exceptions live on its task or chat record.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseRoleChoices, type SubagentRoleChoices } from "../../shared/harness-subagent-roles";
import { withFileLock } from "../file-lock";
import { DEV3_HOME } from "../paths";

export const SUBAGENT_ROLES_FILE = "harness-subagent-roles.json";
const defaultFile = () => join(DEV3_HOME, SUBAGENT_ROLES_FILE);

/** The file as stored, so a role a newer dev3 knows survives this one's write; missing or damaged reads as empty. */
function readStored(file: string): Record<string, unknown> {
	try {
		const roles = (JSON.parse(readFileSync(file, "utf8")) as { roles?: unknown } | null)?.roles;
		return roles && typeof roles === "object" && !Array.isArray(roles) ? (roles as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

export function readSharedRoles(file = defaultFile()): SubagentRoleChoices {
	return parseRoleChoices(readStored(file));
}

/** Changes only the roles `change` names, whatever another dev3 saved for the others meanwhile; null clears one. */
export async function saveSharedRoles(change: { [Role in keyof SubagentRoleChoices]: SubagentRoleChoices[Role] | null }, file = defaultFile()): Promise<SubagentRoleChoices> {
	mkdirSync(dirname(file), { recursive: true });
	return withFileLock(file, async () => {
		const roles = Object.fromEntries(Object.entries({ ...readStored(file), ...change }).filter(([, choice]) => choice !== null));
		const temp = `${file}.${randomUUID()}.tmp`;
		try {
			writeFileSync(temp, JSON.stringify({ roles }, null, 2), { mode: 0o600 });
			renameSync(temp, file);
		} catch (error) {
			rmSync(temp, { force: true });
			throw error;
		}
		return parseRoleChoices(roles);
	});
}
