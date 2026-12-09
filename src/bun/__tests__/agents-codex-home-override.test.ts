import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ agentsLayoutRevision: 10, agentBinaryPaths: {}, agentCustomBinaryPaths: {} })),
	loadSettingsSync: vi.fn(() => ({ agentsLayoutRevision: 10, agentBinaryPaths: {}, agentCustomBinaryPaths: {} })),
	saveSettings: vi.fn(async () => undefined),
}));
vi.mock("../agent-accounts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../agent-accounts")>()),
	getActiveCodexSessionEnv: vi.fn(async () => ({})),
}));

import { getActiveCodexSessionEnv } from "../agent-accounts";
import { getAllAgents, resolveCommandForAgent } from "../agents";
import * as codexRules from "../codex-rules";
import { DEV3_HOME } from "../paths";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { CODEX_DEV3_RULES_HEADER } from "../../shared/codex-exec-policy";

const tempDir = () => mkdtempSync(join(tmpdir(), "dev3-codex-home-override-"));
const rulesFile = (home: string) => join(home, "rules", "dev3.rules");
const SEEDED = `${CODEX_DEV3_RULES_HEADER}# seeded by the test\n`;

function seedRules(home: string): void {
	mkdirSync(join(home, "rules"), { recursive: true });
	writeFileSync(rulesFile(home), SEEDED);
}

/** The sync removes the file on macOS and rewrites it elsewhere, so "synced" is platform-aware. */
function expectSynced(home: string): void {
	if (process.platform === "darwin") expect(existsSync(rulesFile(home))).toBe(false);
	else expect(readFileSync(rulesFile(home), "utf-8")).toContain('"pane", "run"');
}

const expectUntouched = (home: string) => expect(readFileSync(rulesFile(home), "utf-8")).toBe(SEEDED);

async function launch(worktreePath: string, presetHome: string | undefined, projectEnv: Record<string, string> = {}) {
	const agents = await getAllAgents();
	const codex = agents.find((agent) => agent.id === "builtin-codex")!;
	codex.configurations[0].envVars = presetHome ? { CODEX_HOME: presetHome } : {};
	writeFileSync(join(DEV3_HOME, "agents.json"), JSON.stringify(agents));
	const ctx = { taskTitle: "t", taskDescription: "d", projectName: "p", projectPath: "/p", worktreePath };
	return resolveCommandForAgent("builtin-codex", codex.configurations[0].id, ctx, { projectEnv });
}

beforeAll(() => mkdirSync(DEV3_HOME, { recursive: true }));
afterEach(() => vi.restoreAllMocks());

describe("a Codex preset with its own CODEX_HOME", () => {
	it("gets dev3's rules synced into that home at launch", async () => {
		const home = tempDir();
		seedRules(home);
		await launch(tempDir(), home);
		expectSynced(home);
	});

	it("syncs a relative CODEX_HOME against the worktree, and passes the value to Codex unchanged", async () => {
		const worktree = tempDir();
		const home = join(worktree, ".codex-local");
		seedRules(home);
		const resolved = await launch(worktree, ".codex-local");
		expectSynced(home);
		expect(resolved.extraEnv.CODEX_HOME).toBe(".codex-local");
	});

	it("syncs the project's CODEX_HOME, resolved against the worktree, when the preset has none", async () => {
		const worktree = tempDir();
		const home = join(worktree, ".project-codex");
		seedRules(home);
		const resolved = await launch(worktree, undefined, { CODEX_HOME: ".project-codex" });
		expectSynced(home);
		expect(resolved.extraEnv.CODEX_HOME).toBeUndefined();
	});

	it("syncs only the preset's CODEX_HOME when the project sets one too, as the preset wins at launch", async () => {
		const presetHome = tempDir();
		const projectHome = tempDir();
		seedRules(presetHome);
		seedRules(projectHome);
		await launch(tempDir(), presetHome, { CODEX_HOME: projectHome });
		expectSynced(presetHome);
		expectUntouched(projectHome);
	});

	it("leaves the project's CODEX_HOME alone when an account home is injected, as the account wins at launch", async () => {
		const projectHome = tempDir();
		seedRules(projectHome);
		vi.mocked(getActiveCodexSessionEnv).mockResolvedValueOnce({ CODEX_HOME: "/account-home" });
		const resolved = await launch(tempDir(), undefined, { CODEX_HOME: projectHome });
		expectUntouched(projectHome);
		expect(resolved.extraEnv.CODEX_HOME).toBe("/account-home");
	});

	it.each([
		["the preset", ENV_UNSET, {}],
		["the project", undefined, { CODEX_HOME: ENV_UNSET }],
	])("never syncs the unset marker as a path when %s carries it", async (_who, presetHome, projectEnv) => {
		const sync = vi.spyOn(codexRules, "syncCodexDev3Rules");
		await launch(tempDir(), presetHome, projectEnv);
		expect(sync).not.toHaveBeenCalled();
	});
});
