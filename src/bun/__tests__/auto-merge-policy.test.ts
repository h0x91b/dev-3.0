/**
 * One explicit word to ship arms auto-merge while CI runs; opening a PR never does.
 * decisions/2026/12/22/authorized-work-ships-with-auto-merge.md
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { SkillFamily } from "../../shared/agent-skill-content";
import { COORDINATOR_PROMPT, GITLESS_COORDINATOR_PROMPT } from "../../shared/types";
import { getAskDev3SkillContent } from "../agent-skills";

const FAMILIES: SkillFamily[] = ["claude", "codex", "omp", "pi", "agy", "generic"];
const MODES = ["worktree", "shared-folder"] as const;
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

afterEach(() => {
	Object.defineProperty(process, "platform", realPlatform);
});

/** Every protocol text dev3 can hand an agent on one platform; bodies are composed at module load. */
async function shippedBodies(platform: NodeJS.Platform): Promise<Array<[string, string]>> {
	Object.defineProperty(process, "platform", { value: platform, configurable: true });
	vi.resetModules();
	const skill = await import("../../shared/agent-skill-content");
	return MODES.flatMap((mode) => [
		...FAMILIES.flatMap((family): Array<[string, string]> => [
			[`${family} ${mode}`, skill.skillBodyFor(family, mode)],
			[`${family} lean ${mode}`, skill.leanSkillBodyFor(family, mode)],
		]),
		[`harness ${mode}`, skill.harnessSkillBodyFor(mode)] as [string, string],
	]);
}

describe("auto-merge policy in the shipped protocol", () => {
	it.each(["darwin", "win32"] as const)("every body on %s arms it on an explicit word only, with the guarded fallback", async (platform) => {
		const bodies = await shippedBodies(platform);
		expect(bodies).toHaveLength(26);
		for (const [name, body] of bodies) {
			expect(body, name).toContain("explicit word to ship or merge this work**, for this PR only");
			expect(body, name).toContain('"open a PR" or "push" is not it, and a hold (leave open, draft, manual, review) wins');
			expect(body, name).toContain("Check the base first. It has required checks → arm auto-merge at once, CI pending: `--auto-merge` (squash), or `dev3 pr auto-merge`");
			expect(body, name).toContain("None, unsure (`--auto` would merge instantly) or auto-merge refused → wait for green on the exact head");
			expect(body, name).toContain("`gh pr merge --squash --match-head-commit <SHA>`, never `--admin`");
			expect(body.match(/explicit word to ship or merge/g), name).toHaveLength(1);
			// A CI watch spends a turn on green, so no body recommends the combined one.
			expect(body, name).not.toContain("--until ci,merged");
		}
	});

	it("states the rule in the coordinator brief too, but not in a project without pull requests", () => {
		expect(COORDINATOR_PROMPT).toContain("MERGE AUTHORIZED? Base requires checks: child arms auto-merge at once, else waits for green. Respect holds, no re-ask.");
		expect(COORDINATOR_PROMPT).toContain("A launch approval grants nothing");
		expect(GITLESS_COORDINATOR_PROMPT).not.toContain("auto-merge");
	});

	it("ask-dev3 teaches the same rule", () => {
		expect(getAskDev3SkillContent()).toContain("where the base branch requires checks, it arms auto-merge right away, while CI still runs");
		expect(getAskDev3SkillContent()).toContain("asking only for a PR leaves it open");
		expect(getAskDev3SkillContent()).not.toContain("--until ci,merged");
	});
});

describe("auto-merge policy in this repository", () => {
	const agents = readFileSync(fileURLToPath(new URL("../../../AGENTS.md", import.meta.url)), "utf8");
	const start = agents.indexOf("### Shipping authorized work");
	const policy = agents.slice(start, agents.indexOf("\n### ", start + 1));

	it("states the word, the hold, the scope and the fallback", () => {
		expect(start).toBeGreaterThan(0);
		expect(policy).toContain("with CI still pending");
		expect(policy).toContain("not permission to merge it");
		expect(policy).toContain("A hold wins");
		expect(policy).toContain("never another PR");
		expect(policy).toContain("--match-head-commit");
		expect(policy).toContain("Never `--admin`");
	});

	it("no longer makes green CI a condition for arming it", () => {
		expect(agents).not.toMatch(/before (?:merging or )?enabling auto-merge/i);
	});
});
