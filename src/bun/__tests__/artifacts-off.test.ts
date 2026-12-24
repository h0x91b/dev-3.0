import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ARTIFACT_SKILL_NAMES, codexArtifactsOffArgs, isArtifactsOffEnv } from "../../shared/artifacts-switch";
import { AGENT_SKILL_BODY_LIMIT } from "../../shared/agent-command-line-budget";
import { ARTIFACTS_BY_ENV_NOTICE, harnessSkillBodyFor, skillBodyFor, type SkillFamily } from "../../shared/agent-skill-content";
import { artifactsDisabled, type CodingAgent } from "../../shared/types";
import { __setCodexProfileV2Override, resolveAgentCommand, type TemplateContext } from "../agents";
import { MANAGED_SKILL_FILES } from "../agent-skills";
import { getArtifactSkillContent, getShareArtifactSkillContent } from "../agent-skills";
import { buildClaudeManagedSettings, CLAUDE_NO_ARTIFACTS_SETTINGS_PATH, CLAUDE_STATUSLINE_SETTINGS_PATH, ensureClaudeStatusLineSettings } from "../rate-limit-monitor";

const FAMILIES: SkillFamily[] = ["claude", "codex", "omp", "pi", "agy", "generic"];
const MODES = ["worktree", "shared-folder"] as const;
const OFF_HEADING = "## dev3 artifacts are off";
const TEACHES_ARTIFACTS = /## dev3 HTML artifacts|DEV3_ARTIFACT_TEMPLATE|\/dev3-artifact|proactive `show-image` \/ `show-artifact`|show an HTML artifact/;

const CTX: TemplateContext = { taskTitle: "t", taskDescription: "Draft the summary", projectName: "p", projectPath: "/p", worktreePath: "/p/wt" };
const agent = (baseCommand: string): CodingAgent => ({ id: "a", name: "A", baseCommand, configurations: [], defaultConfigId: "d" });

afterEach(() => __setCodexProfileV2Override(null));

describe("dev3 artifacts turned off", () => {
	it("is a project choice first, then the global one, and the template modes never count as off", () => {
		expect(artifactsDisabled({}, null)).toBe(false);
		expect(artifactsDisabled({}, { artifactTemplate: "disabled" })).toBe(true);
		expect(artifactsDisabled({ artifactTemplate: "on" }, { artifactTemplate: "disabled" })).toBe(false);
		expect(artifactsDisabled({ artifactTemplate: "disabled" }, {})).toBe(true);
		expect(artifactsDisabled({ artifactTemplate: "off" }, {})).toBe(false);
		expect(isArtifactsOffEnv({ DEV3_ARTIFACT_TEMPLATE: "off" })).toBe(false);
	});

	it.each(FAMILIES.flatMap((family) => MODES.map((mode) => [family, mode] as const)))("%s %s: the protocol teaches no artifact, says why, and stays under the cap", (family, mode) => {
		const off = skillBodyFor(family, mode, true);
		expect(off).not.toMatch(TEACHES_ARTIFACTS);
		expect(off).toContain(OFF_HEADING);
		expect(off).toContain("`dev3 show-artifact --help`");
		expect(off.length).toBeLessThanOrEqual(AGENT_SKILL_BODY_LIMIT);
		expect(skillBodyFor(family, mode)).toMatch(TEACHES_ARTIFACTS);
		expect(skillBodyFor(family, mode)).not.toContain(OFF_HEADING);
	});

	it("a dev3 Agent chat keeps its report in the reply and its inline blocks", () => {
		for (const mode of MODES) {
			const off = harnessSkillBodyFor(mode, true);
			expect(off).not.toMatch(TEACHES_ARTIFACTS);
			expect(off).toContain("**Your reply is the report**");
			expect(off).toContain("dev3-ui-blocks");
			expect(off.length).toBeLessThanOrEqual(AGENT_SKILL_BODY_LIMIT);
		}
	});

	it("Claude gets the off protocol in its own file and settings that hide the skills but keep them typeable", async () => {
		const cmd = await resolveAgentCommand(agent("claude"), undefined, CTX, { artifactsOff: true });
		const file = cmd.match(/--append-system-prompt-file (?:'([^']+)'|(\S+))/)?.slice(1).find(Boolean) ?? "";
		expect(file).toMatch(/claude-no-artifacts\.md$/);
		expect(readFileSync(file, "utf-8")).toBe(skillBodyFor("claude", "worktree", true));

		const overrides = Object.fromEntries(ARTIFACT_SKILL_NAMES.map((name) => [name, "user-invocable-only"]));
		expect(buildClaudeManagedSettings("/bin/dev3", false, false, "usage", true)).toEqual({ skipDangerousModePermissionPrompt: true, skillOverrides: overrides });
		expect(buildClaudeManagedSettings("/bin/dev3", false)).not.toHaveProperty("skillOverrides");
		// Two projects run at once: each state has its own file, so neither launch rewrites the other's.
		expect(CLAUDE_NO_ARTIFACTS_SETTINGS_PATH).not.toBe(CLAUDE_STATUSLINE_SETTINGS_PATH);
		expect(ensureClaudeStatusLineSettings(false, false, "usage", true)).toBe(CLAUDE_NO_ARTIFACTS_SETTINGS_PATH);
		expect(ensureClaudeStatusLineSettings(false)).toBe(CLAUDE_STATUSLINE_SETTINGS_PATH);
		expect(JSON.parse(readFileSync(CLAUDE_STATUSLINE_SETTINGS_PATH, "utf-8"))).not.toHaveProperty("skillOverrides");
	});

	it("Codex hides the skills only where the version takes them by name; an older one would refuse to start", () => {
		expect(codexArtifactsOffArgs("codex-cli 0.177.1")).toEqual([
			"-c", 'skills.config=[{name="dev3-artifact",enabled=false},{name="dev3-share-artifact",enabled=false}]',
		]);
		expect(codexArtifactsOffArgs("codex-cli 0.115.0")).toEqual([]);
		expect(codexArtifactsOffArgs(null)).toEqual([]);
	});

	it.each(["codex", "agent", "opencode"])("%s carries the off protocol inline, on a resume too", async (command) => {
		__setCodexProfileV2Override(false);
		for (const extra of [{}, { resume: true, sessionId: "sid" }]) {
			const cmd = await resolveAgentCommand(agent(command), undefined, CTX, { artifactsOff: true, ...extra });
			if (command === "codex" || !("resume" in extra)) expect(cmd).toContain(OFF_HEADING);
			expect(cmd).not.toMatch(TEACHES_ARTIFACTS);
		}
	});

	it("an agent with no protocol channel gets the rule in its brief; Copilot hears it from its hook instead", async () => {
		expect(await resolveAgentCommand(agent("gemini"), undefined, CTX, { artifactsOff: true })).toContain(OFF_HEADING);
		expect(await resolveAgentCommand(agent("gemini"), undefined, CTX)).not.toContain(OFF_HEADING);
		expect(await resolveAgentCommand(agent("copilot"), undefined, CTX, { artifactsOff: true })).not.toContain(OFF_HEADING);
	});

	it("the installed skills, shared by every project, tell their reader to check its own env", () => {
		expect(MANAGED_SKILL_FILES.some((file) => file.includes("dev3-artifact"))).toBe(true);
		for (const skill of [getArtifactSkillContent(), getShareArtifactSkillContent()]) {
			expect(skill).toContain(ARTIFACTS_BY_ENV_NOTICE);
			expect(skill).toMatch(/^description: "Skip when \$DEV3_ARTIFACTS is off/m);
		}
	});
});
