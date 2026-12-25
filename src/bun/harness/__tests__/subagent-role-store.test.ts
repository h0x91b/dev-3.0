import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readSharedRoles, saveSharedRoles } from "../subagent-role-store";

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "roles-"));
	file = join(dir, "roles.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const choice = (accountId: string) => ({ accountId, model: { provider: "openai", id: "terra" }, thinkingLevel: null, payment: "subscription" as const });

it("loses nothing when two roles are saved at once", async () => {
	await Promise.all([saveSharedRoles({ worker: choice("a") }, file), saveSharedRoles({ vision: choice("b") }, file)]);
	expect(Object.keys(readSharedRoles(file)).sort()).toEqual(["vision", "worker"]);
});

it("loses the new form's mark when an older dev3 rewrites the role, so that choice is read as its own again", () => {
	writeFileSync(file, JSON.stringify({ roles: { worker: { ...choice("a"), byProvider: true }, scout: choice("a") } }));
	expect(readSharedRoles(file)).toEqual({ worker: { ...choice("a"), byProvider: true }, scout: choice("a") });
});
