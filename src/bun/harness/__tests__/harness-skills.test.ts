import { chmodSync, cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HARNESS_CHARTS_SKILL_CONTENT } from "../../../shared/harness-charts-skill";
import { HARNESS_UI_BLOCKS_SKILL_CONTENT } from "../../../shared/harness-ui-blocks-skill";
import { installHarnessSkills, MANAGED_SKILL_FILES } from "../../agent-skills";
import { buildSkillTree, writeSkill as skill } from "./fixtures/skill-tree";
import { CLAUDE_APP_ONLY_SKILLS, type HarnessSkillPolicy, harnessSkillCatalog, harnessSkillRows, harnessSkillsDir, loaderSkills, resolveSkill, skillScope, turnSkills } from "../skill-catalog";
import { subagentRequest } from "../subagents";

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

describe("the user's and dev3's own skills", () => {
	it("lists only what pi loads: a description is required, and the terminal-only skills are left out (review 2669 S2)", () => {
		skill(shared(), "tdd");
		skill(shared(), "no-description", "name: no-description");
		skill(shared(), "blank", 'name: blank\ndescription: "  "');
		skill(shared(), "dev3");
		skill(shared(), "dev3-tmux");
		expect(harnessSkillRows(catalog().skills)).toEqual([{ name: "tdd", description: "About tdd", source: "global" }]);
	});

	it("is empty with no skill folder and no worktree", () => {
		expect(catalog({ worktree: null })).toEqual({ skills: [], unreadable: [], invalid: [], claudeAppOnly: [] });
	});

	it("installs the harness-only skills in their own folder and lists them first, over a same-named shared copy", () => {
		const dev3Home = join(base, "dev3");
		installHarnessSkills(dev3Home);
		const dir = harnessSkillsDir(dev3Home);
		expect(readFileSync(join(dir, "dev3-ui-blocks", "SKILL.md"), "utf8")).toBe(HARNESS_UI_BLOCKS_SKILL_CONTENT);
		expect(readFileSync(join(dir, "dev3-charts", "SKILL.md"), "utf8")).toBe(HARNESS_CHARTS_SKILL_CONTENT);
		skill(shared(), "dev3-ui-blocks", "name: dev3-ui-blocks\ndescription: stale copy");
		skill(shared(), "aaa");
		const { skills } = catalog({ dev3Dirs: [dir] });
		expect(skills.map((each) => [each.name, each.source])).toEqual([["dev3-charts", "dev3"], ["dev3-ui-blocks", "dev3"], ["aaa", "global"]]);
		expect(skills[0].description).toMatch(/mermaid.*echarts/i);
		// The listing is all that is left of an unloaded skill, so it says when to draw, not only what.
		expect(skills[0].description).toMatch(/trend, a comparison across categories, a distribution, proportions, progress/);
		expect(skills[1].description).toMatch(/inline UI blocks/);
		expect(MANAGED_SKILL_FILES.some((file) => file.includes("dev3-ui-blocks") || file.includes("dev3-charts"))).toBe(false);
	});

	it("adds the Claude folder's skills after ~/.agents/skills, under the project's, and names the folder in the scope", () => {
		const claudeDir = join(home, ".claude");
		skill(shared(), "tdd", "name: tdd\ndescription: Shared copy");
		skill(join(claudeDir, "skills"), "tdd", "name: tdd\ndescription: Claude copy");
		skill(join(claudeDir, "skills"), "personal");
		skill(join(claudeDir, "skills"), "dev3-tmux");
		skill(own(), "personal", "name: personal\ndescription: Project copy");
		const rows = harnessSkillRows(catalog({ claudeDir }).skills).map((row) => `${row.source}:${row.name}: ${row.description}${row.shadowed ? " (shadowed)" : ""}`);
		expect(rows).toEqual(["project:personal: Project copy", "global:personal: About personal (shadowed)", "global:tdd: Shared copy"]);
		expect(names({ claudeDir, foreignCode: true })).toEqual(["personal", "tdd"]);
		expect(names({ worktree: null })).toEqual(["tdd"]);
		expect(skillScope({ worktree, foreignCode: false, claudeDir })).not.toBe(skillScope({ worktree, foreignCode: false, claudeDir: join(base, "pinned") }));
	});

	/** `project-skills` in `harness-contract.test.ts` compares the same tree with pi's own scan. */
	it("keeps pi's scan rules: nested folders, root files, ignore files, YAML, links, and one skill per folder", () => {
		buildSkillTree(shared(), join(base, "elsewhere"));
		const { skills, invalid } = catalog();
		expect(invalid).toEqual([join(shared(), "bad-yaml", "SKILL.md")]);
		expect(skills.map((each) => each.name)).toEqual(["folded", "ignored-kept", "linked", "nested", "plain", "quoted", "root-note"]);
		expect(skills.find((each) => each.name === "folded")?.description).toBe("a long plain scalar");
		expect(skills.find((each) => each.name === "quoted")).toMatchObject({ description: "two\nlines\n", disableModelInvocation: true });
	});
});

describe("skills only the Claude apps can use", () => {
	const HIDDEN = ["built-in-browser", "chrome-browser", "computer-use", "docs", "google-workspace", "import-memory", "morning"];
	const KEPT = ["base-artifacts", "deep-research", "docx", "pdf", "pptx", "skill-creator", "xlsx"];
	const sync = (claudeDir: string, account = "account_1") => {
		for (const name of [...HIDDEN, ...KEPT]) skill(join(claudeDir, "skills", "synced", account), name);
	};

	it.each([".claude", "pinned-account"])("leaves the synced copies in %s out of the list and the turn, and names each once", (folder) => {
		expect([...CLAUDE_APP_ONLY_SKILLS].sort()).toEqual(HIDDEN);
		const claudeDir = join(home, folder);
		sync(claudeDir);
		sync(claudeDir, "account_2");
		expect(names({ claudeDir })).toEqual(KEPT);
		expect(catalog({ claudeDir }).claudeAppOnly).toEqual(HIDDEN.map((name) => ({ name, path: join(claudeDir, "skills", "synced", "account_1", name, "SKILL.md") })));
		let leftOut: string[] = [];
		const loader = turnSkills({ cwd: worktree, foreignCode: false }, [], home, claudeDir, (skills) => { leftOut = skills.map((each) => each.name); });
		expect(HIDDEN.flatMap((name) => [resolveSkill(loader, name), resolveSkill(loader, `global:${name}`)]).filter(Boolean)).toEqual([]);
		expect(leftOut).toEqual(HIDDEN);
	});

	it("leaves them out of a subagent's turn too, under the parent's Claude folder", () => {
		const claudeDir = join(home, "pinned-account");
		sync(claudeDir);
		const parent = { runId: "r", taskId: "t", cwd: worktree, sessionDir: join(base, "s"), sessionId: "s", prompt: "p", foreignCode: false, taskEnv: {}, claudeDir };
		const child = subagentRequest(parent, "1", { task: "t", role: "scout" }, undefined);
		expect(turnSkills(child, [], home, child.claudeDir).filter((each) => !each.disableModelInvocation).map((each) => each.name)).toEqual(KEPT);
	});

	it("keeps the user's and the project's own skills of the same names", () => {
		const claudeDir = join(home, ".claude");
		sync(claudeDir);
		skill(own(), "docs", "name: docs\ndescription: Project docs");
		skill(shared(), "morning", "name: morning\ndescription: My morning");
		skill(join(claudeDir, "skills"), "computer-use", "name: computer-use\ndescription: My computer");
		const found = catalog({ claudeDir }).skills.filter((each) => HIDDEN.includes(each.name)).map((each) => `${each.source}:${each.name}: ${each.description}`);
		expect(found).toEqual(["project:docs: Project docs", "global:computer-use: My computer", "global:morning: My morning"]);
	});

	it("knows a synced copy reached through a link, also with another account pinned", () => {
		sync(join(home, ".claude"));
		link(join(home, ".claude", "skills"), shared());
		expect(names({ claudeDir: join(home, "pinned-account") })).toEqual(KEPT);
	});
});

describe("a skill file read before", () => {
	const listed = () => catalog().skills.map(({ name, description, disableModelInvocation }) => [name, description, disableModelInvocation]);

	it("is read again after an edit, also one that keeps its length, and is gone once deleted", () => {
		skill(shared(), "tdd", "name: tdd\ndescription: First");
		expect(listed()).toEqual([["tdd", "First", false]]);
		skill(shared(), "tdd", "name: tdd\ndescription: Again");
		expect(listed()).toEqual([["tdd", "Again", false]]);
		skill(shared(), "tdd", "name: tdd\ndescription: Again\ndisable-model-invocation: true");
		expect(listed()).toEqual([["tdd", "Again", true]]);
		rmSync(join(shared(), "tdd"), { recursive: true });
		expect(listed()).toEqual([]);
	});

	it("follows a link that now leads to another file", () => {
		const other = join(base, "elsewhere");
		skill(other, "one", "name: linked\ndescription: One");
		skill(other, "two", "name: linked\ndescription: Two");
		link(join(other, "one"), join(shared(), "linked"));
		expect(listed()).toEqual([["linked", "One", false]]);
		rmSync(join(shared(), "linked"));
		link(join(other, "two"), join(shared(), "linked"));
		expect(listed()).toEqual([["linked", "Two", false]]);
	});

	it("is reported as invalid every time, and never listed", () => {
		skill(shared(), "broken", "name: broken\ndescription: a: b: c");
		const path = join(shared(), "broken", "SKILL.md");
		for (let i = 0; i < 2; i++) expect(catalog()).toMatchObject({ skills: [], invalid: [path] });
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("is left out once it may not be read", () => {
		skill(shared(), "tdd");
		expect(names()).toEqual(["tdd"]);
		const path = join(shared(), "tdd", "SKILL.md");
		chmodSync(path, 0o000);
		expect(names()).toEqual([]);
		chmodSync(path, 0o644);
		expect(names()).toEqual(["tdd"]);
	});
});

describe("the worktree's skills", () => {
	it("loads .agents and .claude skills, one entry each when .claude/skills is a link to .agents/skills", () => {
		for (const name of ["research", "ideation-2", "ideation"]) skill(own(), name);
		link("../.agents/skills", join(worktree, ".claude", "skills"));
		skill(shared(), "video-x");
		expect(catalog().skills.map((each) => [each.name, each.source])).toEqual([["ideation", "project"], ["ideation-2", "project"], ["research", "project"], ["video-x", "global"]]);
		rmSync(join(worktree, ".claude", "skills"));
		skill(join(worktree, ".claude", "skills"), "claude-only");
		skill(join(worktree, ".claude", "skills"), "research", "name: research\ndescription: the other one");
		expect(names()).toEqual(["claude-only", "ideation", "ideation-2", "research", "video-x"]);
		expect(catalog().skills.find((each) => each.name === "research")?.description).toBe("About research");
	});

	it("gives a shared name to the project, and keeps both reachable by source", () => {
		const mine = skill(own(), "research", "name: research\ndescription: project");
		const users = skill(shared(), "research", "name: research\ndescription: global");
		skill(own(), "ideation");
		const { skills } = catalog();
		expect(harnessSkillRows(skills).map((row) => [row.name, row.source, row.shadowed])).toEqual([["ideation", "project", undefined], ["research", "project", undefined], ["research", "global", true]]);
		const loaded = loaderSkills(skills);
		const path = (name: string) => resolveSkill(loaded, name)?.filePath;
		expect([path("research"), path("project:research"), path("global:research"), path("global:ideation"), path("nope")]).toEqual([mine, mine, users, undefined, undefined]);
		expect(loaded.filter((each) => !each.disableModelInvocation).map((each) => each.name)).toEqual(["ideation", "research"]);
		expect(new Set(loaded.map((each) => each.name)).size).toBe(loaded.length);
		expect(resolveSkill(loaded, "project:research")).toMatchObject({ name: "research", declaredName: "research" });
	});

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

	it("does not mistake a sibling folder with the same prefix for the worktree", () => {
		skill(`${worktree}-other`, "sibling");
		link(join(`${worktree}-other`, "sibling"), join(own(), "sibling"));
		expect(names()).toEqual([]);
	});

	it("treats a task that works in HOME as having no project skills", () => {
		skill(shared(), "mine");
		skill(join(home, ".claude", "skills"), "claude-user");
		expect(catalog({ worktree: home }).skills.map((each) => [each.name, each.source])).toEqual([["mine", "global"]]);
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

	it("follows a trust change on the next call, both ways, and moves the scope with it", () => {
		skill(own(), "research", "name: research\ndescription: project");
		skill(shared(), "research", "name: research\ndescription: global");
		const at = (foreignCode: boolean) => harnessSkillRows(catalog({ foreignCode }).skills).map((row) => `${row.source}:${row.name}${row.shadowed ? " shadowed" : ""}`);
		const both = ["project:research", "global:research shadowed"];
		expect([at(false), at(true), at(false)]).toEqual([both, ["global:research"], both]);
		expect(skillScope({ worktree, foreignCode: true })).not.toBe(skillScope({ worktree, foreignCode: false }));
	});

	it("keeps two tasks apart", () => {
		const other = join(home, "worktrees", "other");
		skill(own(), "a");
		skill(join(other, ".agents", "skills"), "b");
		expect([names(), names({ worktree: other }), names()]).toEqual([["a"], ["b"], ["a"]]);
		expect(skillScope({ worktree, foreignCode: false })).not.toBe(skillScope({ worktree: other, foreignCode: false }));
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

	it("keeps an extension's skill, but not over the catalog's or a reserved name", () => {
		skill(own(), "a");
		const extra = [{ name: "a" }, { name: "dev3" }, { name: "project:x" }, { name: "from-extension" }];
		expect(turnSkills({ cwd: worktree, foreignCode: false }, extra, home).map((each) => each.name)).toEqual(["a", "project:a", "from-extension"]);
	});

	it("leaves the artifact skills to the user alone when the task's env has dev3 artifacts off", () => {
		for (const name of ["dev3-artifact", "dev3-share-artifact", "tdd"]) skill(shared(), name);
		const hiddenIn = (taskEnv?: Record<string, string>) =>
			turnSkills({ cwd: worktree, foreignCode: false, taskEnv }, [], home).filter((each) => each.disableModelInvocation && !each.name.includes(":")).map((each) => each.name);
		expect(hiddenIn({ DEV3_ARTIFACTS: "off" })).toEqual(["dev3-artifact", "dev3-share-artifact"]);
		expect(hiddenIn({ DEV3_ARTIFACT_TEMPLATE: "off" })).toEqual([]);
		expect(hiddenIn()).toEqual([]);
	});

	it("takes a missing folder or a broken link as absent, not as a failed read", () => {
		link(join(base, "gone"), join(own(), "broken"));
		expect(catalog()).toEqual({ skills: [], unreadable: [], invalid: [], claudeAppOnly: [] });
	});

	it("loads a hard-linked file once", () => {
		const file = skill(own(), "a");
		mkdirSync(join(own(), "z"));
		linkSync(file, join(own(), "z", "SKILL.md"));
		expect(names()).toEqual(["a"]);
	});
});
