import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function writeSkill(dir: string, name: string, frontmatter = `name: ${name}\ndescription: About ${name}`, body = "Body"): string {
	const file = join(dir, name, "SKILL.md");
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `---\n${frontmatter}\n---\n${body}\n`);
	return file;
}

/** One of every case pi's scan treats specially, for the unit test and the comparison with pi itself. */
export function buildSkillTree(root: string, elsewhere: string): void {
	writeSkill(root, "plain");
	writeSkill(join(root, "group", "deep"), "nested");
	writeSkill(root, "quoted", 'name: "quoted"\ndescription: |\n  two\n  lines\ndisable-model-invocation: true');
	writeSkill(root, "folded", "description: a long\n  plain scalar # comment");
	writeSkill(root, "bad-yaml", "name: [\ndescription: x");
	writeSkill(root, "ignored");
	writeSkill(root, "ignored-kept");
	writeSkill(join(root, "node_modules"), "dependency");
	writeSkill(join(root, "plain", "inner"), "never");
	writeFileSync(join(root, ".gitignore"), "ignored*\n!ignored-kept\n# note\n");
	writeFileSync(join(root, "root-note.md"), "---\nname: root-note\ndescription: A root file\n---\nhi\n");
	writeFileSync(join(root, "README.md"), "# no frontmatter\n");
	writeSkill(elsewhere, "linked");
	symlinkSync(join(elsewhere, "linked"), join(root, "linked"));
	symlinkSync(join(elsewhere, "gone"), join(root, "broken"));
}
