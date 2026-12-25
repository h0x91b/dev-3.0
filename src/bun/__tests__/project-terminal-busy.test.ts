import { parseCommandLines, parseProcessGroups, projectTerminalBusyCommands } from "../project-terminal-busy";

describe("projectTerminalBusyCommands", () => {
	const idle = (pid: number) => [pid, { pgid: pid, tpgid: pid }] as const;

	it("is empty when every pane sits at its own shell prompt", () => {
		const groups = new Map([idle(10), idle(20)]);
		expect(projectTerminalBusyCommands([{ panePid: 10, currentCommand: "zsh" }, { panePid: 20, currentCommand: "-zsh" }], groups)).toEqual([]);
	});

	it("names a non-shell foreground command", () => {
		expect(projectTerminalBusyCommands([{ panePid: 10, currentCommand: "vim" }], new Map())).toEqual(["vim"]);
	});

	it("counts a shell script or nested shell holding the foreground", () => {
		const groups = new Map([[10, { pgid: 10, tpgid: 42 }]]);
		expect(projectTerminalBusyCommands([{ panePid: 10, currentCommand: "bash" }], groups)).toEqual(["bash"]);
	});

	it("reports unknown when a shell pane has no process groups", () => {
		expect(projectTerminalBusyCommands([{ panePid: 10, currentCommand: "zsh" }], new Map())).toBeNull();
	});
});

describe("parseProcessGroups", () => {
	it("reads pid, pgid and tpgid, skipping junk", () => {
		const groups = parseProcessGroups(" 51650 51650 51776\n51636 51636    0\nnot a row\n");
		expect(groups.get(51650)).toEqual({ pgid: 51650, tpgid: 51776 });
		expect(groups.get(51636)).toEqual({ pgid: 51636, tpgid: 0 });
		expect(groups.size).toBe(2);
	});
});

describe("parseCommandLines", () => {
	it("drops the program's folder, keeps its arguments and cuts a long line", () => {
		const lines = parseCommandLines(`  80 /opt/homebrew/bin/bun test --watch\n81 vim\njunk\n82 node ${"x".repeat(200)}`);
		expect(lines.get(80)).toBe("bun test --watch");
		expect(lines.get(81)).toBe("vim");
		expect(lines.get(82)).toHaveLength(80);
		expect(lines.size).toBe(3);
	});
});
