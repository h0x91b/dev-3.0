import { describe, expect, it } from "vitest";
import { applyAgentEnvDefaults, PROJECT_CLAUDE_CONFIG_DIR_DEFAULT, usesProjectClaudeConfigDir } from "../../shared/agent-env-defaults";

const project = { path: "/src/acme", name: "acme" };
const defaults = { CLAUDE_CONFIG_DIR: PROJECT_CLAUDE_CONFIG_DIR_DEFAULT, OTHER: "{projectName}" };

describe("applyAgentEnvDefaults and the per-project Claude folder", () => {
	it("points Claude at the project's .claude when the host allows it", async () => {
		expect(await applyAgentEnvDefaults({}, defaults, project, "/home/u", async () => true)).toEqual({ CLAUDE_CONFIG_DIR: "/src/acme/.claude", OTHER: "acme" });
	});

	it("drops a project-relative default the host refuses, in any spelling", async () => {
		const seen: string[] = [];
		const refuse = async (dir: string) => (seen.push(dir), false);
		for (const value of [PROJECT_CLAUDE_CONFIG_DIR_DEFAULT, "{projectPath}/.claude/", "{projectPath}/cfg"]) {
			expect(await applyAgentEnvDefaults({}, { ...defaults, CLAUDE_CONFIG_DIR: value }, project, "/home/u", refuse)).toEqual({ OTHER: "acme" });
		}
		expect(seen).toEqual(["/src/acme/.claude", "/src/acme/.claude/", "/src/acme/cfg"]);
	});

	it("never asks about a CLAUDE_CONFIG_DIR default outside the project", async () => {
		const own = { CLAUDE_CONFIG_DIR: "{home}/.claude-projects/{projectName}" };
		expect(await applyAgentEnvDefaults({}, own, project, "/home/u", async () => false)).toEqual({ CLAUDE_CONFIG_DIR: "/home/u/.claude-projects/acme" });
	});

	it("never asks when the project sets CLAUDE_CONFIG_DIR itself", async () => {
		const env = { CLAUDE_CONFIG_DIR: "/own" };
		expect(await applyAgentEnvDefaults(env, defaults, project, "/home/u", async () => { throw new Error("asked"); })).toEqual({ ...env, OTHER: "acme" });
	});
});

describe("usesProjectClaudeConfigDir", () => {
	it("recognizes the default with trailing slashes, and nothing else", () => {
		for (const value of ["{projectPath}/.claude", "{projectPath}/.claude/"]) {
			expect(usesProjectClaudeConfigDir({ CLAUDE_CONFIG_DIR: value })).toBe(true);
		}
		expect(usesProjectClaudeConfigDir({ CLAUDE_CONFIG_DIR: "{projectPath}/.claude-x" })).toBe(false);
		expect(usesProjectClaudeConfigDir({ CLAUDE_CONFIG_DIR: "{projectPath}\\.claude" })).toBe(false);
		expect(usesProjectClaudeConfigDir(undefined)).toBe(false);
	});
});
