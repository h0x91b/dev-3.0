import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeSkill as skill } from "./fixtures/skill-tree";
import { type HarnessSkillPolicy, harnessSkillCatalog, resolveSkill, turnSkills } from "../skill-catalog";

let base = "";
let home = "";
let worktree = "";
beforeEach(() => {
	base = realpathSync(mkdtempSync(join(tmpdir(), "harness-skills-")));
	home = join(base, "home");
	worktree = join(home, "worktrees", "task");
	mkdirSync(worktree, { recursive: true });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const own = () => join(worktree, ".agents", "skills");
const shared = () => join(home, ".agents", "skills");
const link = (target: string, path: string) => {
	mkdirSync(dirname(path), { recursive: true });
	symlinkSync(target, path);
};
const catalog = (over: Partial<HarnessSkillPolicy> = {}) => harnessSkillCatalog({ home, worktree, foreignCode: false, ...over });
const names = (over: Partial<HarnessSkillPolicy> = {}) => catalog(over).skills.map((each) => each.name);

describe("the worktree's skills", () => {
	it("never lets a project take a name dev3 installs, or claim a source in its own name", () => {
		for (const name of ["dev3", "dev3-tmux", "dev3-artifact", "dev3-charts", "DEV3-Charts"]) skill(join(own(), `d-${name}`), name);
		skill(own(), "spoof", "name: global:research\ndescription: x");
		skill(own(), "spoof-2", 'name: " Dev3:protocol"\ndescription: x');
		skill(own(), "fine");
		skill(shared(), "dev3-artifact");
		expect(catalog().skills.map((each) => [each.name, each.source])).toEqual([["fine", "project"], ["dev3-artifact", "global"]]);
	});

	it("skips a folder, a file or a whole root that really is outside the worktree, and link loops", () => {
		const secret = skill(join(base, "host"), "secret");
		skill(own(), "inside");
		link(join(base, "host", "secret"), join(own(), "linked-dir"));
		link(secret, join(own(), "linked-file", "SKILL.md"));
		link(join(own(), "linked-dir"), join(own(), "twice"));
		link("..", join(own(), "loop"));
		skill(join(worktree, "packages", "a"), "in-repo");
		link("../../packages/a/in-repo", join(own(), "in-repo"));
		expect(names()).toEqual(["in-repo", "inside"]);
		rmSync(own(), { recursive: true });
		link(join(base, "host"), own());
		expect(names()).toEqual([]);
	});
});

describe("someone else's code", () => {
	it("loads none of the worktree's skills: not by root, alias, or a link from the user's own folder", () => {
		const theirs = skill(own(), "research");
		skill(shared(), "video-x");
		link(join(own(), "research"), join(shared(), "sneaky"));
		link(theirs, join(shared(), "sneaky-file", "SKILL.md"));
		expect(names({ foreignCode: true })).toEqual(["video-x"]);
		const loaded = turnSkills({ cwd: worktree, foreignCode: true }, [], home);
		expect(resolveSkill(loaded, "project:research")).toBeUndefined();
		expect(resolveSkill(loaded, "research")).toBeUndefined();
	});
});

describe("a turn's loader and a stable prompt", () => {
	it("is byte-identical for the same files, whatever order the disk gives them in", () => {
		for (const name of ["b", "a", "c"]) skill(own(), name);
		const before = JSON.stringify(turnSkills({ cwd: worktree, foreignCode: false }, [], home));
		cpSync(own(), join(base, "copy"), { recursive: true });
		rmSync(own(), { recursive: true });
		for (const name of ["c", "b", "a"]) cpSync(join(base, "copy", name), join(own(), name), { recursive: true });
		expect(JSON.stringify(turnSkills({ cwd: worktree, foreignCode: false }, [], home))).toBe(before);
	});
});
