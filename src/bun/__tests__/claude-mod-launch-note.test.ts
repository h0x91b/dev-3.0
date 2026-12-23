import { rmSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const home = vi.hoisted(() => `${process.env.TMPDIR ?? "/tmp"}/claude-note-home-${process.pid}-${Date.now()}`);
// A home of its own: suites running beside this one share the sandbox's.
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
import { carryClaudeModLaunch, claudeSessionIdInCommand, commandLoadsClaudeMod, noteClaudeModLaunch, claudeModPresence } from "../claude-mod-launch";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MOD = "/Users/Jo Doe/.dev3.0/data/agent-hooks/claude-mod-0123456789ab";

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("commandLoadsClaudeMod", () => {
	it.each([
		[`claude --plugin-dir ${MOD} --session-id ${A}`, true],
		[`claude --plugin-dir '${MOD}' --resume ${A}`, true],
		[`claude.exe --plugin-dir "C:\\Users\\jo\\.dev3.0\\data\\agent-hooks\\claude-mod-0123456789ab"`, true],
		[`claude --session-id ${A} -- why is there a claude-mod- folder in agent-hooks?`, false],
		["claude --plugin-dir /my/own/plugin", false],
	])("%s", (command, expected) => expect(commandLoadsClaudeMod(command)).toBe(expected));

	it("finds the session a launch names", () => {
		expect(claudeSessionIdInCommand(`claude --resume '${A}' -- hi`)).toBe(A);
		expect(claudeSessionIdInCommand("claude --continue")).toBeNull();
	});
});

describe("claudeModPresence", () => {
	it("believes the live process over any note", () => {
		noteClaudeModLaunch(`claude --plugin-dir ${MOD} --session-id ${A}`);
		expect(claudeModPresence(`claude --resume ${A}`, A)).toBe("none");
	});

	it("falls back to the launch note where the process cannot be read, across /clear", () => {
		expect(claudeModPresence(null, A)).toBe("none");
		noteClaudeModLaunch(`claude --plugin-dir ${MOD} --session-id ${A}`);
		carryClaudeModLaunch(A, B);
		expect([A, B].map((id) => claudeModPresence(null, id))).toEqual(["loaded", "loaded"]);
	});

	it.each(["policy", "cli", "broken", "unknown"] as const)("tells a Claude that failed to get the mod (%s) from an older one, until it starts again otherwise", (why) => {
		const command = `claude --session-id ${A}`;
		noteClaudeModLaunch(command, why);
		carryClaudeModLaunch(A, B);
		expect([claudeModPresence(command, A), claudeModPresence(null, A), claudeModPresence(command, B)]).toEqual([why, why, why]);
		noteClaudeModLaunch(command, "unsupported");
		expect(claudeModPresence(command, A)).toBe("none");
	});


	it("forgets the note when the session starts again without the mod", () => {
		noteClaudeModLaunch(`claude --plugin-dir ${MOD} --session-id ${A}`);
		noteClaudeModLaunch(`claude --resume ${A}`);
		expect(claudeModPresence(null, A)).toBe("none");
	});

});
