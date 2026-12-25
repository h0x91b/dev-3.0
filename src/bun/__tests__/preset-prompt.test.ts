import { describe, it, expect } from "vitest";
import { BOARD_CLEANUP_PROMPT, presetPromptForTaskType, COORDINATOR_PROMPT, GITLESS_COORDINATOR_PROMPT, resolvePresetPrompt } from "../../shared/types";
import { COORDINATOR_PROMPT_LIMIT } from "../../shared/agent-command-line-budget";

const BUILTIN = "Review the code changes on this branch.";

describe("resolvePresetPrompt", () => {
	it("falls back built-in → global → project, the most specific layer winning", () => {
		expect(resolvePresetPrompt(undefined, undefined, BUILTIN)).toBe(BUILTIN);
		expect(resolvePresetPrompt(undefined, "Global.", BUILTIN)).toBe("Global.");
		expect(resolvePresetPrompt("Project.", "Global.", BUILTIN)).toBe("Project.");
	});
});

describe("COORDINATOR_PROMPT", () => {
	// Variants of one task exist to produce results nobody cross-contaminated, and
	// the coordinator is the only party with the standing to leak between them: it
	// alone knows the group exists. Each assertion pins one half of the isolation —
	// nothing about siblings goes IN, and comparisons only come OUT to the user.
	// The two rules that would otherwise read as permission: facts travel between
	// children, and overlaps get resolved by talking to both. Both are for
	// independent tasks, and a coordinator that applies them to a variant group
	// destroys the experiment while following the letter of its brief.
	it("keeps variants isolated: nothing about a sibling reaches a variant, comparisons go to the user only", () => {
		expect(COORDINATOR_PROMPT).toContain("== VARIANTS ==");
		expect(COORDINATOR_PROMPT).toContain("NEVER TELL A VARIANT THAT A SIBLING EXISTS");
		expect(COORDINATOR_PROMPT).toMatch(/findings, hypotheses, progress, artefacts, transcript or recommendation/);
		expect(COORDINATOR_PROMPT).toMatch(/no invitation to inspect or work with one/);

		expect(COORDINATOR_PROMPT).toMatch(/never to or between variants of one task/);
		expect(COORDINATOR_PROMPT).toContain("MESSAGE EACH VARIANT PRIVATELY, never one summary to several");

		expect(COORDINATOR_PROMPT).toContain("COMPARE THEIR RESULTS FOR THE USER");
		expect(COORDINATOR_PROMPT).toMatch(/never back into a running variant/);
		expect(COORDINATOR_PROMPT).toMatch(/no sibling named as source/);
		expect(COORDINATOR_PROMPT).toMatch(/consolidate only on the user's word/);
	});

	// This preamble is prepended to a coordinator task's DESCRIPTION, which travels
	// on the command line for every agent that does not get a prompt file, so its
	// length is launch capacity spent (`agent-command-line-budget.ts`) — and it is
	// already over the 5 000-character reserve, which nothing enforces on input.
	//
	// This preamble is prepended to a coordinator task's DESCRIPTION, which travels
	// on the command line for every agent that does not get a prompt file, so its
	// length is launch capacity spent (`agent-command-line-budget.ts`) — and it is
	// already over the 5 000-character reserve, which nothing enforces on input.
	//
	// COORDINATOR_PROMPT_LIMIT is a ratchet, not an OS ceiling: raising it shrinks every coordinator
	// task's description room by the same amount, and the Windows launch-room test is re-baselined with
	// it (decisions/2026/11/08/coordinator-prompt-cap-6700-for-any-git-flow.md). Headroom, not an invitation to pad.
	it("stays within the coordinator prompt cap", () => {
		expect(COORDINATOR_PROMPT.length).toBeLessThanOrEqual(COORDINATOR_PROMPT_LIMIT);
		expect(GITLESS_COORDINATOR_PROMPT.length).toBeLessThanOrEqual(COORDINATOR_PROMPT_LIMIT);
	});
});

// A gitless project's tasks may share one folder: there is no rebase, the second
// writer overwrites the first, and done is a commit, not a merged PR.
describe("GITLESS_COORDINATOR_PROMPT", () => {
	it("is the built-in brief only without the git workflow, and never replaces a configured prompt", () => {
		expect(presetPromptForTaskType("coordinator", { gitWorkflow: false }, null)).toBe(GITLESS_COORDINATOR_PROMPT);
		expect(presetPromptForTaskType("coordinator", { kind: "virtual" }, null)).toBe(GITLESS_COORDINATOR_PROMPT);
		expect(presetPromptForTaskType("coordinator", {}, null)).toBe(COORDINATOR_PROMPT);

		expect(presetPromptForTaskType("coordinator", { gitWorkflow: false }, { coordinatorPrompt: "Mine." })).toBe("Mine.");
	});
});

describe("board cleanup brief", () => {
	it("keeps inspection passive and evidence-driven, with exact chat approval before destructive dialogs", () => {
		expect(BOARD_CLEANUP_PROMPT).toContain("Scope: this project; all projects ONLY on explicit request");
		expect(BOARD_CLEANUP_PROMPT).toContain("Operations alone grants no wider scope");
		expect(BOARD_CLEANUP_PROMPT).toContain("Audit is read-only: no waking, starting, resuming, spawning, messaging, interrupting or mutating other agents/tasks");
		expect(BOARD_CLEANUP_PROMPT).toContain("Page EVERY open task");
		for (const action of ["COMPLETE:", "CANCEL:", "KEEP:", "INVESTIGATE:"]) expect(BOARD_CLEANUP_PROMPT).toContain(action);
		expect(BOARD_CLEANUP_PROMPT).toContain("Age, silence, review status, local commits, tests and open PRs prove nothing");
		expect(BOARD_CLEANUP_PROMPT).toContain("code PRs merged, no remaining scope/unique work");

		expect(BOARD_CLEANUP_PROMPT).toContain("Get exact task/action approval in chat BEFORE destructive requests");
		expect(BOARD_CLEANUP_PROMPT).toContain("Re-read selected targets, re-check preservation/runtime");
		expect(BOARD_CLEANUP_PROMPT).toContain("stop if changed");
		expect(BOARD_CLEANUP_PROMPT).toContain("Give the report + own durable");
	});
});

