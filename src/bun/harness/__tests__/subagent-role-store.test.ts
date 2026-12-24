import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readSharedRoles, readSubagentAccounts, saveSharedRoles, saveSubagentAccounts } from "../subagent-role-store";

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "roles-"));
	file = join(dir, "roles.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const choice = (accountId: string) => ({ accountId, model: { provider: "openai", id: "terra" }, thinkingLevel: null, payment: "subscription" as const });

it("changes one role and keeps the others", async () => {
	await saveSharedRoles({ worker: choice("a") }, file);
	await saveSharedRoles({ scout: choice("b") }, file);
	await saveSharedRoles({ worker: null }, file);
	expect(readSharedRoles(file)).toEqual({ scout: choice("b") });
});

it("loses nothing when two roles are saved at once", async () => {
	await Promise.all([saveSharedRoles({ worker: choice("a") }, file), saveSharedRoles({ vision: choice("b") }, file)]);
	expect(Object.keys(readSharedRoles(file)).sort()).toEqual(["vision", "worker"]);
});

it("reads a missing or damaged file as nothing chosen", () => {
	expect(readSharedRoles(file)).toEqual({});
	writeFileSync(file, "{");
	expect(readSharedRoles(file)).toEqual({});
});

it("keeps a role this version does not know", async () => {
	writeFileSync(file, JSON.stringify({ roles: { painter: { any: 1 }, scout: { broken: true } } }));
	expect(readSharedRoles(file)).toEqual({});
	await saveSharedRoles({ worker: choice("a") }, file);
	expect(JSON.parse(readFileSync(file, "utf8")).roles.painter).toEqual({ any: 1 });
});

it("keeps the accounts by provider beside the roles, and drops a damaged one", async () => {
	await saveSubagentAccounts({ openai: { accountId: "a", payment: "subscription" } }, file);
	await saveSubagentAccounts({ anthropic: { accountId: "b", payment: "api" } }, file);
	expect(Object.keys(readSubagentAccounts(file))).toEqual(["openai", "anthropic"]);
	writeFileSync(file, JSON.stringify({ accounts: { openai: { accountId: "a" }, anthropic: { accountId: "b", payment: "api" } } }));
	expect(readSubagentAccounts(file)).toEqual({ anthropic: { accountId: "b", payment: "api" } });
});

it("loses the new form's mark when an older dev3 rewrites the role, so that choice is read as its own again", () => {
	writeFileSync(file, JSON.stringify({ roles: { worker: { ...choice("a"), byProvider: true }, scout: choice("a") } }));
	expect(readSharedRoles(file)).toEqual({ worker: { ...choice("a"), byProvider: true }, scout: choice("a") });
});
