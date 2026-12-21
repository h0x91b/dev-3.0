import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { harnessSkillsDir, listHarnessSkills } from "../skills";
import { harnessLoaderSources } from "../turn";
import { installHarnessSkills, MANAGED_SKILL_FILES } from "../../agent-skills";
import { HARNESS_UI_BLOCKS_SKILL_CONTENT } from "../../../shared/harness-ui-blocks-skill";
import { HARNESS_CHARTS_SKILL_CONTENT } from "../../../shared/harness-charts-skill";

function home(skills: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "harness-skills-"));
	for (const [name, frontmatter] of Object.entries(skills)) {
		mkdirSync(join(dir, ".agents", "skills", name), { recursive: true });
		writeFileSync(join(dir, ".agents", "skills", name, "SKILL.md"), `---\n${frontmatter}\n---\nBody\n`);
	}
	return dir;
}

describe("listHarnessSkills", () => {
	it("lists only the skills pi loads: a description is required, and the terminal-only skills are left out (review 2669 S2)", () => {
		const dir = home({
			tdd: "name: tdd\ndescription: Test first",
			"no-description": "name: no-description",
			blank: 'name: blank\ndescription: "  "',
			dev3: "name: dev3\ndescription: Task protocol",
			"dev3-tmux": "name: dev3-tmux\ndescription: tmux",
		});
		expect(listHarnessSkills(dir)).toEqual([{ name: "tdd", description: "Test first", source: "agents" }]);
	});

	it("is empty with no skills dir", () => {
		expect(listHarnessSkills(mkdtempSync(join(tmpdir(), "harness-skills-")))).toEqual([]);
	});
});

describe("the harness-only skill dir", () => {
	it("installs dev3-ui-blocks there and lists it first, over a same-named shared skill", () => {
		const dev3Home = mkdtempSync(join(tmpdir(), "harness-dev3-home-"));
		installHarnessSkills(dev3Home);
		const file = join(harnessSkillsDir(dev3Home), "dev3-ui-blocks", "SKILL.md");
		expect(readFileSync(file, "utf8")).toBe(HARNESS_UI_BLOCKS_SKILL_CONTENT);
		const dir = home({ "dev3-ui-blocks": "name: dev3-ui-blocks\ndescription: stale copy", tdd: "name: tdd\ndescription: Test first" });
		const listed = listHarnessSkills(dir, dev3Home);
		expect(listed.map((skill) => skill.name)).toEqual(["dev3-charts", "dev3-ui-blocks", "tdd"]);
		expect(listed.find((skill) => skill.name === "dev3-ui-blocks")?.description).toMatch(/inline UI blocks/);
	});

	it("installs dev3-charts beside it, and both list with their descriptions", () => {
		const dev3Home = mkdtempSync(join(tmpdir(), "harness-dev3-home-"));
		installHarnessSkills(dev3Home);
		expect(readFileSync(join(harnessSkillsDir(dev3Home), "dev3-charts", "SKILL.md"), "utf8")).toBe(HARNESS_CHARTS_SKILL_CONTENT);
		const listed = listHarnessSkills(mkdtempSync(join(tmpdir(), "harness-skills-")), dev3Home);
		expect(listed.map((skill) => skill.name).sort()).toEqual(["dev3-charts", "dev3-ui-blocks"]);
		expect(listed.find((skill) => skill.name === "dev3-charts")?.description).toMatch(/mermaid.*echarts/i);
	});

	it("is never written into a terminal agent's skill dir", () => {
		expect(MANAGED_SKILL_FILES.some((file) => file.includes("dev3-ui-blocks") || file.includes("dev3-charts"))).toBe(false);
	});

	it("reaches the turn's loader only when the dir exists, ahead of ~/.agents/skills", () => {
		const dev3Home = mkdtempSync(join(tmpdir(), "harness-dev3-home-"));
		const dir = home({ tdd: "name: tdd\ndescription: Test first" });
		const skills = harnessSkillsDir(dev3Home);
		expect(harnessLoaderSources([], [skills], dir).additionalSkillPaths).toEqual([join(dir, ".agents", "skills")]);
		installHarnessSkills(dev3Home);
		expect(harnessLoaderSources([], [skills], dir).additionalSkillPaths).toEqual([skills, join(dir, ".agents", "skills")]);
	});
});
