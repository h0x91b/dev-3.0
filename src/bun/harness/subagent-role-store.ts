/**
 * Who does each subagent role in every dev3 chat, and the account per provider, each in a file of its own: an older dev3
 * drops keys it does not know from `settings.json` and from the roles file. A chat's exceptions live on its record.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { KIND_INSTRUCTIONS_MAX } from "../../shared/harness-subagent-kinds";
import { SUBAGENT_ROLES, type RoleInstructions, parseRoleChoices, parseSubagentAccounts, type SubagentAccounts, type SubagentRoleChoices } from "../../shared/harness-subagent-roles";
import { withFileLock } from "../file-lock";
import { DEV3_HOME } from "../paths";

export const SUBAGENT_ROLES_FILE = "harness-subagent-roles.json";
export const SUBAGENT_ACCOUNTS_FILE = "harness-subagent-accounts.json";

/** One object under one key of a file. */
function keyedFile<T>(name: string, field: string, parse: (value: unknown) => T) {
	const defaultFile = () => join(DEV3_HOME, name);
	/** As stored, so an entry a newer dev3 knows survives this one's write; missing or damaged reads as empty. */
	const stored = (file: string): Record<string, unknown> => {
		try {
			const value = (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null)?.[field];
			return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
		} catch {
			return {};
		}
	};
	return {
		read: (file = defaultFile()): T => parse(stored(file)),
		/** Changes only the entries `change` names, whatever another dev3 saved for the others meanwhile; null clears one. */
		save: async (change: { [Key in keyof T]?: T[Key] | null }, file = defaultFile()): Promise<T> => {
			mkdirSync(dirname(file), { recursive: true });
			return withFileLock(file, async () => {
				const next = Object.fromEntries(Object.entries({ ...stored(file), ...change }).filter(([, entry]) => entry !== null));
				const temp = `${file}.${randomUUID()}.tmp`;
				try {
					writeFileSync(temp, JSON.stringify({ [field]: next }, null, 2), { mode: 0o600 });
					renameSync(temp, file);
				} catch (error) {
					rmSync(temp, { force: true });
					throw error;
				}
				return parse(next);
			});
		},
	};
}

export const { read: readSharedRoles, save: saveSharedRoles } = keyedFile<SubagentRoleChoices>(SUBAGENT_ROLES_FILE, "roles", parseRoleChoices);
export const { read: readSubagentAccounts, save: saveSubagentAccounts } = keyedFile<SubagentAccounts>(SUBAGENT_ACCOUNTS_FILE, "accounts", parseSubagentAccounts);

export const SUBAGENT_INSTRUCTIONS_FILE = "harness-subagent-instructions.json";
export const { read: readRoleInstructions, save: saveRoleInstructions } = keyedFile<RoleInstructions>(SUBAGENT_INSTRUCTIONS_FILE, "instructions", (value) => {
	const result: RoleInstructions = {};
	for (const role of SUBAGENT_ROLES) {
		const text = (value as Record<string, unknown>)[role];
		if (typeof text === "string" && text.length <= KIND_INSTRUCTIONS_MAX) result[role] = text;
	}
	return result;
});
