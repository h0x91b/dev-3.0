import { describe, expect, it } from "vitest";
import { agentCommandExecutable } from "../../shared/agent-command-executable";

const posix = (command: string) => agentCommandExecutable(command, "linux");
const windows = (command: string) => agentCommandExecutable(command, "win32");
const name = (value: string) => ({ kind: "name", name: value });
const path = (value: string) => ({ kind: "path", path: value });

describe("agentCommandExecutable (posix shell text)", () => {
	it("reads the first word as a PATH name, ignoring the subcommand, arguments and later operators", () => {
		expect(posix("claude")).toEqual(name("claude"));
		expect(posix("opencode mini")).toEqual(name("opencode"));
		expect(posix("npx claude --verbose")).toEqual(name("npx"));
		expect(posix("opencode mini | tee log")).toEqual(name("opencode"));
	});
});

describe("agentCommandExecutable (windows)", () => {
	it("treats an absolute path as the whole command, else reads the first word without posix-only syntax", () => {
		expect(windows("C:\\Program Files\\Claude\\claude.exe")).toEqual(path("C:\\Program Files\\Claude\\claude.exe"));

		expect(windows("npx claude")).toEqual(name("npx"));
		expect(windows("opencode.cmd mini")).toEqual(name("opencode.cmd"));
		expect(windows("env opencode mini"), "no env look-through").toEqual(name("env"));
	});
});

