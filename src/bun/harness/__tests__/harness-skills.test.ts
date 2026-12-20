import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listHarnessSkills } from "../skills";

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
