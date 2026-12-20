/**
 * The skills a harness turn loads: `~/.agents/skills` (HOME as pi reads it, `harnessLoaderSources`), minus the
 * terminal-only ones, whose protocol would contradict the harness body (no panes, turns own the status).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentSkillInfo } from "../../shared/types";
import { listSkillsIn } from "../skills-catalog";

export const TERMINAL_ONLY_SKILLS: ReadonlySet<string> = new Set(["dev3", "dev3-tmux"]);

export function withoutTerminalSkills<T extends { skills: { name: string }[] }>(base: T): T {
	return { ...base, skills: base.skills.filter((skill) => !TERMINAL_ONLY_SKILLS.has(skill.name)) };
}

/**
 * What the composer offers after `/skill:`: exactly the skills a turn of this dev3 loads. pi skips a skill with no
 * description (`loadSkillFromFile`), so listing one would offer a command that expands to nothing (review 2669 S2).
 */
export function listHarnessSkills(home: string = process.env.HOME || homedir()): AgentSkillInfo[] {
	return listSkillsIn(join(home, ".agents", "skills"), "agents").filter((skill) => !TERMINAL_ONLY_SKILLS.has(skill.name) && skill.description.trim() !== "");
}
