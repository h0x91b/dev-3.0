import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AGENT_COMMAND_LINE_RESERVE,
	AGENT_SKILL_BODY_LIMIT,
	COORDINATOR_PROMPT_LIMIT,
	WINDOWS_COMMAND_LINE_LIMIT,
} from "../../shared/agent-command-line-budget";
import { AGY_SKILL_BODY, CLAUDE_SKILL_BODY, CODEX_SKILL_BODY, GENERIC_SKILL_BODY, OMP_SKILL_BODY, PI_SKILL_BODY, type SkillFamily } from "../../shared/agent-skill-content";
import { BOARD_CLEANUP_PROMPT, COORDINATOR_PROMPT } from "../../shared/types";
import { PROFILE_SECTION_LIMIT } from "../../shared/user-profile";
import { __setCodexProfileV2Override, resolveAgentCommand, type TemplateContext } from "../agents";
import type { CodingAgent } from "../../shared/types";

// ---------------------------------------------------------------------------
// A Windows command line stops at 32 767 characters, and the dev3 protocol
// travels ON it for every agent but Claude. Past the ceiling `CreateProcess`
// refuses with an error naming neither the length nor the argument, so the only
// symptom is "no agent starts on Windows" — which is exactly how it shipped
// (Seq 1737).
//
// Nothing about writing prose in `agent-skill-content.ts` hints at a length
// budget, and POSIX has no comparable limit, so an author on macOS gets no
// signal at all. This file IS that signal. It is a budget guard, not a
// characterization test: if it fails, the prompt got longer, and the fix is to
// cut prose — never to raise the cap.
// ---------------------------------------------------------------------------

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function asPlatform(value: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value, configurable: true });
}

afterEach(() => {
	if (realPlatform) Object.defineProperty(process, "platform", realPlatform);
});

const BODIES: Array<[name: string, body: string]> = [
	["claude", CLAUDE_SKILL_BODY],
	["codex", CODEX_SKILL_BODY],
	["omp", OMP_SKILL_BODY],
	["pi", PI_SKILL_BODY],
	["agy", AGY_SKILL_BODY],
	["generic", GENERIC_SKILL_BODY],
];

/**
 * Every agent dev3 can launch, spelled the way its adapter is keyed: the Cursor
 * adapter answers to `agent`, and an unknown command exercises the generic one.
 * A new adapter belongs on this list — an agent nobody measures is an agent that
 * breaks on Windows silently.
 */
const AGENT_COMMANDS = ["claude", "codex", "gemini", "agent", "opencode", "copilot", "omp", "pi", "agy", "some-custom-agent"];

const agent = (baseCommand: string): CodingAgent => ({
	id: "a",
	name: "A",
	baseCommand,
	configurations: [],
	defaultConfigId: "d",
});

/**
 * A task the user really could write: a long description AND a long append
 * prompt, together filling the reserve exactly. This is the worst case the
 * budget promises to survive, so it is what gets measured — a launch measured
 * with "Fix bug" as its description proves nothing about a real board.
 */
function fullSizeContext(): TemplateContext {
	const half = Math.floor(AGENT_COMMAND_LINE_RESERVE / 2);
	return {
		taskTitle: "Fix the Windows launch",
		taskDescription: "x".repeat(half),
		projectName: "dev-3.0",
		projectPath: "C:\\Users\\John Smith\\src\\dev-3.0",
		worktreePath: "C:\\Users\\John Smith\\.dev3.0\\worktrees\\dev-3.0\\abcd1234\\worktree",
	};
}

describe("the protocol body fits the budget", () => {
	// Both platforms, because the body is not platform-invariant: the PR-footer
	// section is rewritten where `dev3://` is not registered, and the Windows
	// wording is the LONGER one — measuring only on the dev machine reads a
	// number no Windows user ever gets.
	for (const platform of ["darwin", "win32"] as const) {
		for (const [name, ,] of BODIES) {
			it(`${name} on ${platform}`, async () => {
				asPlatform(platform);
				// Re-evaluated per platform: the bodies are composed at module load,
				// and `skillPrLinkInstruction` branches on the platform.
				vi.resetModules();
				const mod = await import("../../shared/agent-skill-content");
				const body = (mod as unknown as Record<string, string>)[`${name.toUpperCase()}_SKILL_BODY`] ?? "";
				expect(body.length).toBeGreaterThan(0);
				expect(body.length + (name === "claude" ? mod.CLAUDE_MESSAGE_RULE.length : 0)).toBeLessThanOrEqual(AGENT_SKILL_BODY_LIMIT);
			});
			it(`${name} shared-folder on ${platform}`, async () => {
				asPlatform(platform);
				vi.resetModules();
				const mod = await import("../../shared/agent-skill-content");
				const body = mod.skillBodyFor(name as SkillFamily, "shared-folder");
				expect(body.length).toBeGreaterThan(0);
				expect(body.length).toBeLessThanOrEqual(AGENT_SKILL_BODY_LIMIT);
			});
		}
		// dev3's own harness takes it as a system prompt over its worker pipe, not a command line: held to the same cap
		// so no section grows here that could not ship to a terminal agent.
		it(`the dev3 harness body on ${platform}`, async () => {
			asPlatform(platform);
			vi.resetModules();
			const mod = await import("../../shared/agent-skill-content");
			for (const mode of ["worktree", "shared-folder"] as const) {
				const body = mod.harnessSkillBodyFor(mode);
				expect(body.length).toBeGreaterThan(0);
				expect(body.length).toBeLessThanOrEqual(AGENT_SKILL_BODY_LIMIT);
			}
		});
	}
});

// Claude's protocol reaches it as a FILE on Windows, and that is an
// optimisation which can fail (an unwritable `~/.dev3.0`), in which case the
// launch falls back to the inline body. Mocking the write away measures that
// fallback — the worst case — and keeps the test from writing into the real
// `~/.dev3.0` of whoever runs it.
vi.mock("../agent-system-prompt-file", async () => {
	const actual = await vi.importActual<typeof import("../agent-system-prompt-file")>("../agent-system-prompt-file");
	return { ...actual, ensureAgentSystemPromptFile: () => null };
});

// Path tokens gain their absolute path in the launch prompt. A worst-case resolver
// (a long Windows path for every token) shows the capped annotation still fits.
vi.mock("../path-refs-agent", async () => {
	const refs = await vi.importActual<typeof import("../../shared/path-refs")>("../../shared/path-refs");
	return {
		withAbsolutePaths: async (text: string, maxAdded?: number) => refs.annotatePathRefs(text, () => `C:\\Users\\${"x".repeat(180)}\\file.md`, maxAdded),
	};
});

describe("the whole Windows command line fits", () => {
	for (const command of AGENT_COMMANDS) {
		for (const protocolMode of ["worktree", "shared-folder"] as const) {
			it(`${command} launches inside the ceiling with a full-size ${protocolMode} task`, async () => {
				asPlatform("win32");
				__setCodexProfileV2Override(false);
				try {
					const cmd = await resolveAgentCommand(agent(command), undefined, fullSizeContext(), { protocolMode });
					expect(cmd.length).toBeLessThan(WINDOWS_COMMAND_LINE_LIMIT);
				} finally {
					__setCodexProfileV2Override(null);
				}
			});
		}
	}

	it.each(AGENT_COMMANDS)("%s starts with the largest user profile, or without it when the brief needs the room", async (command) => {
		asPlatform("win32");
		__setCodexProfileV2Override(false);
		try {
			const userProfile = "p".repeat(PROFILE_SECTION_LIMIT);
			const launch = (taskDescription: string) => resolveAgentCommand(agent(command), undefined, { ...fullSizeContext(), taskDescription }, { userProfile });
			expect((await launch(fullSizeContext().taskDescription)).length).toBeLessThan(WINDOWS_COMMAND_LINE_LIMIT);
			const long = "x".repeat(Math.floor(AGENT_COMMAND_LINE_RESERVE * 0.8));
			const without = await resolveAgentCommand(agent(command), undefined, { ...fullSizeContext(), taskDescription: long });
			const cmd = await launch(long);
			expect(cmd.length).toBeLessThan(Math.max(WINDOWS_COMMAND_LINE_LIMIT, without.length + 1));
		} finally {
			__setCodexProfileV2Override(null);
		}
	});

	it.each(AGENT_COMMANDS)("%s fits a full-size task dense with path tokens", async (command) => {
		asPlatform("win32");
		__setCodexProfileV2Override(false);
		try {
			const tokens = Array.from({ length: 40 }, (_, i) => `path:a1c9fe4e/docs/f${i}.md`).join(" ");
			const base = fullSizeContext();
			const taskDescription = `${base.taskDescription.slice(0, base.taskDescription.length - tokens.length - 1)} ${tokens}`;
			const cmd = await resolveAgentCommand(agent(command), undefined, { ...base, taskDescription });
			expect(cmd.length).toBeLessThan(WINDOWS_COMMAND_LINE_LIMIT);
		} finally {
			__setCodexProfileV2Override(null);
		}
	});

	it.each(["codex", "agent", "opencode"])("cleanup leaves room for a user brief on Windows: %s", async (command) => {
		asPlatform("win32");
		vi.resetModules();
		const launch = await import("../agents");
		launch.__setCodexProfileV2Override(false);
		try {
			const cmd = await launch.resolveAgentCommand(agent(command), undefined, {
				...fullSizeContext(), taskDescription: BOARD_CLEANUP_PROMPT + "\n\n---\n\n" + "x".repeat(2500),
			});
			expect(cmd.length).toBeLessThan(WINDOWS_COMMAND_LINE_LIMIT - 150);
		} finally {
			launch.__setCodexProfileV2Override(null);
		}
	});

	// A preset preamble (`COORDINATOR_PROMPT`) is prepended to the task DESCRIPTION,
	// so it spends the same line the protocol body does — and nothing enforces the
	// reserve on input: no validation or truncation exists on `--description`, and
	// the RPC handler only measures its length for telemetry. Adding the events
	// block to that preamble therefore had to be paid for by condensing it, and this
	// is the property that proves it was: on the agents that carry no protocol body
	// inline, a coordinator task keeps AT LEAST the description room it had before.
	//
	// Measured with the preamble padded to COORDINATOR_PROMPT_LIMIT. At the cap it fits 26 037 (gemini) /
	// 26 026 (custom); the floors sit ~37 lower so a prompt gaining a few escaped quotes or backticks still
	// passes below the cap (decisions/2026/11/08/coordinator-prompt-cap-6700-for-any-git-flow.md).
	it("a coordinator task at the prompt cap keeps its baselined launch room", async () => {
		asPlatform("win32");
		const coordinator = (brief: number) => ({
			...fullSizeContext(),
			taskDescription: `${COORDINATOR_PROMPT.padEnd(COORDINATOR_PROMPT_LIMIT, "x")}\n\n${"x".repeat(brief)}`,
		});
		const fits = async (command: string, brief: number) =>
			(await resolveAgentCommand(agent(command), undefined, coordinator(brief))).length < WINDOWS_COMMAND_LINE_LIMIT;
		expect(await fits("gemini", 26000)).toBe(true);
		expect(await fits("some-custom-agent", 25990)).toBe(true);
	});

	it("the reserve is real: a task text this long is what the budget is for", () => {
		expect(fullSizeContext().taskDescription.length * 2).toBeLessThanOrEqual(AGENT_COMMAND_LINE_RESERVE);
		expect(AGENT_SKILL_BODY_LIMIT + AGENT_COMMAND_LINE_RESERVE).toBe(WINDOWS_COMMAND_LINE_LIMIT);
	});
});
