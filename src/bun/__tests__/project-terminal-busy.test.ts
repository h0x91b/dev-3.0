import { projectTerminalBusyCommands } from "../project-terminal-busy";

describe("projectTerminalBusyCommands", () => {
	const idle = (pid: number) => [pid, { pgid: pid, tpgid: pid }] as const;

	it("is empty when every pane sits at its own shell prompt", () => {
		const groups = new Map([idle(10), idle(20)]);
		expect(projectTerminalBusyCommands([{ panePid: 10, currentCommand: "zsh" }, { panePid: 20, currentCommand: "-zsh" }], groups)).toEqual([]);
	});

	it("names a non-shell foreground command", () => {
		expect(projectTerminalBusyCommands([{ panePid: 10, currentCommand: "vim" }], new Map())).toEqual(["vim"]);
	});
});

