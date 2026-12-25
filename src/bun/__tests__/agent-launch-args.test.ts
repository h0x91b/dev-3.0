import { afterEach, describe, expect, it } from "vitest";
import { powerShellNativeArg } from "../../shared/platform-launch";
import { resolveAgentCommand, DEV3_SYSTEM_PROMPT, type TemplateContext } from "../agents";
import type { CodingAgent } from "../../shared/types";
import { WINDOWS_COMMAND_LINE_LIMIT } from "../../shared/agent-command-line-budget";

// ---------------------------------------------------------------------------
// The agent command line is TEXT that a generated wrapper script re-parses
// (`Invoke-Expression` on Windows, the shell body on POSIX). It was always
// POSIX-quoted, so on Windows an apostrophe in the dev3 system prompt — "the
// task's title" — arrived as `'\''`, where `\` ends the PowerShell literal and
// the rest of the prompt is parsed as code. Every Claude launch on Windows died
// with a ParserError before the binary was looked up (Seq 1737).
//
// What the argument then does inside the callee is proved by executing it:
// `agent-launch-args.bun-e2e.ts` runs the real wrapper on the real platform.
// This file pins the spelling on both dialects from one machine, and covers the
// CALL SITE — `resolveAgentCommand`, which an E2E calling the helper cannot.
// ---------------------------------------------------------------------------

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function asPlatform(value: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value, configurable: true });
}

afterEach(() => {
	if (realPlatform) Object.defineProperty(process, "platform", realPlatform);
});

const CTX: TemplateContext = {
	taskTitle: "Fix bug",
	taskDescription: "Fix the login bug",
	projectName: "my-project",
	projectPath: "/path/to/project",
	worktreePath: "/path/to/worktree",
};

const agent = (baseCommand: string): CodingAgent => ({
	id: "a",
	name: "A",
	baseCommand,
	configurations: [],
	defaultConfigId: "d",
});

describe("powerShellNativeArg", () => {
	it("doubles the apostrophe instead of writing the POSIX escape", () => {
		expect(powerShellNativeArg("the task's title")).toBe("'the task''s title'");
		expect(powerShellNativeArg("the task's title")).not.toContain("\\'");
	});

	it("escapes a double quote for the callee's C runtime, doubling the backslashes it would otherwise halve", () => {
		expect(powerShellNativeArg('he said "no"')).toBe("'he said \\\"no\\\"'");
		expect(powerShellNativeArg('a\\"b'), "backslash before a quote").toBe("'a\\\\\\\"b'");
	});
});

describe("the launch call site", () => {
	it("resolveAgentCommand emits no POSIX escape on Windows", async () => {
		// Not a synthetic string: this is the prompt every Claude launch carries,
		// and the apostrophes in it are what killed the .ps1 parse. On Windows it
		// now travels as a file (the ceiling below), so what must be gone from the
		// command line is the POSIX escape — in the prompt and everywhere else.
		expect(DEV3_SYSTEM_PROMPT).toContain("'");
		asPlatform("win32");
		const cmd = await resolveAgentCommand(agent("claude"), undefined, CTX);
		expect(cmd).toContain("--append-system-prompt-file");
		expect(cmd).not.toContain("'\\''");
		expect(cmd).toContain(powerShellNativeArg("Fix the login bug"));
	});
});

describe("the command-line ceiling", () => {
	it("every platform gets the file — the ceiling on Windows, argv exposure everywhere", async () => {
		for (const platform of ["win32", "darwin", "linux"] as const) {
			asPlatform(platform);
			const cmd = await resolveAgentCommand(agent("claude"), undefined, CTX);
			expect(cmd, platform).toContain("--append-system-prompt-file");
			expect(cmd.length, platform).toBeLessThan(WINDOWS_COMMAND_LINE_LIMIT);
		}
	});
});

