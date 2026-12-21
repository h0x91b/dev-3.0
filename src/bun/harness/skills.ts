/**
 * The skills a harness turn loads: `~/.agents/skills` (HOME as pi reads it, `harnessLoaderSources`), minus the
 * terminal-only ones, whose protocol would contradict the harness body (no panes, turns own the status), plus
 * dev3's harness-only skills from `<dev3 home>/harness-skills`, which only the harness can act on.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentSkillInfo } from "../../shared/types";
import { listSkillsIn } from "../skills-catalog";

/** Where dev3 installs the skills only its own harness reads (`dev3-ui-blocks`, `dev3-charts`); terminal agents never see it. */
export const harnessSkillsDir = (dev3Home: string): string => join(dev3Home, "harness-skills");

export const TERMINAL_ONLY_SKILLS: ReadonlySet<string> = new Set(["dev3", "dev3-tmux"]);

export function withoutTerminalSkills<T extends { skills: { name: string }[] }>(base: T): T {
	return { ...base, skills: base.skills.filter((skill) => !TERMINAL_ONLY_SKILLS.has(skill.name)) };
}

/**
 * What the composer offers after `/skill:`: exactly the skills a turn of this dev3 loads. pi skips a skill with no
 * description (`loadSkillFromFile`), so listing one would offer a command that expands to nothing (review 2669 S2).
 */
export function listHarnessSkills(home: string = process.env.HOME || homedir(), dev3Home?: string): AgentSkillInfo[] {
	const shared = listSkillsIn(join(home, ".agents", "skills"), "agents").filter((skill) => !TERMINAL_ONLY_SKILLS.has(skill.name));
	const own = dev3Home ? listSkillsIn(harnessSkillsDir(dev3Home), "agents") : [];
	const names = new Set(own.map((skill) => skill.name));
	return [...own, ...shared.filter((skill) => !names.has(skill.name))].filter((skill) => skill.description.trim() !== "");
}
