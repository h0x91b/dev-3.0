import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listAgentSkills } from "../skills-catalog";

describe("listAgentSkills", () => {
	let home: string;
	let project: string;

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "dev3-skills-test-"));
		project = mkdtempSync(join(tmpdir(), "dev3-skills-proj-"));
	});

	afterEach(() => {
		rmSync(home, { recursive: true, force: true });
		rmSync(project, { recursive: true, force: true });
	});

	function addSkillIn(base: string, dir: string, slug: string, frontmatter: string | null) {
		const skillDir = join(base, dir, slug);
		mkdirSync(skillDir, { recursive: true });
		if (frontmatter !== null) {
			writeFileSync(join(skillDir, "SKILL.md"), frontmatter);
		}
	}

	function addSkill(dir: string, slug: string, frontmatter: string | null) {
		addSkillIn(home, dir, slug, frontmatter);
	}

	function addProjectSkill(dir: string, slug: string, frontmatter: string | null) {
		addSkillIn(project, dir, slug, frontmatter);
	}

	it("collects skills from all three sources, sorted by name", () => {
		addSkill(".agents/skills", "zeta", "---\nname: zeta\ndescription: Z\n---\n");
		addSkill(".claude/skills", "alpha", "---\nname: alpha\ndescription: A\n---\n");
		addSkill(".codex/skills", "mid", "---\nname: mid\ndescription: M\n---\n");
		expect(listAgentSkills(home)).toEqual([
			{ name: "alpha", description: "A", source: "claude" },
			{ name: "mid", description: "M", source: "codex" },
			{ name: "zeta", description: "Z", source: "agents" },
		]);
	});

	it("prefers a project-local skill over a same-named global one", () => {
		addSkill(".claude/skills", "shared", "---\nname: shared\ndescription: from global\n---\n");
		addProjectSkill(".claude/skills", "shared", "---\nname: shared\ndescription: from project\n---\n");
		const result = listAgentSkills(home, project);
		expect(result).toHaveLength(1);
		expect(result[0]).toEqual({ name: "shared", description: "from project", source: "claude" });
	});
});
