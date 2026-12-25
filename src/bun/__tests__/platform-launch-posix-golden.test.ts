import { describe, it, expect, afterEach } from "vitest";
import { buildCmdScript } from "../rpc-handlers/shared-pure";

const SHELL = "/bin/zsh";

const TTY_SAVE = "__TTY=$(stty -g 2>/dev/null)";
const TTY_RESTORE = [
	'if [ -n "$__TTY" ]; then stty "$__TTY" 2>/dev/null; fi',
	"printf '\\033[?1000l\\033[?1002l\\033[?1003l\\033[?1005l\\033[?1006l\\033[?1015l\\033[?2004l\\033[?1004l\\033[<99u\\033[>4;0m\\033[?1l\\033>\\033[?1049h\\033[<99u\\033[?1049l\\033[<99u\\033[0m\\033[0 q\\033[?25h'",
];

const RUN_WRAPPER_KEEP_SHELL = [
	"#!/bin/bash",
	"printf '\\033]2;Agent\\033\\\\'",
	"export FOO='bar baz'",
	TTY_SAVE,
	"echo \"Starting: claude 'Fix bug'\" && claude 'Fix bug'",
	"__EC=$?",
	...TTY_RESTORE,
	"if [ $__EC -ne 0 ]; then",
	"  printf '\\n\\033[1;31m✗ Process exited with code %s\\033[0m\\n' \"$__EC\"",
	"else",
	"  printf '\\n\\033[2mAgent session ended (exit 0). You are in the worktree shell.\\033[0m\\n'",
	"fi",
	"exec '/bin/zsh'",
].join("\n") + "\n";

describe("POSIX run wrapper (buildCmdScript)", () => {
	const originalShell = process.env.SHELL;
	afterEach(() => {
		if (originalShell === undefined) delete process.env.SHELL;
		else process.env.SHELL = originalShell;
	});

	it("renders the keep-shell flavour byte-identically", () => {
		expect(
			buildCmdScript("claude 'Fix bug'", { FOO: "bar baz" }, { keepShell: true, shellPath: SHELL, paneTitle: "Agent" }),
		).toBe(RUN_WRAPPER_KEEP_SHELL);
	});

	it("reports the agent's exit, code included, before either arm runs (#2034)", () => {
		const script = buildCmdScript("claude", undefined, {
			keepShell: true,
			shellPath: SHELL,
			exitReport: ["/h/.dev3.0/bin/dev3", "hook", "agent-exited", "--task", "T", "--session", "S"],
		});
		expect(script).toContain("__EC=$?\n" + TTY_RESTORE.join("\n") + "\n'/h/.dev3.0/bin/dev3' 'hook' 'agent-exited' '--task' 'T' '--session' 'S' \"$__EC\"\nif [ $__EC -ne 0 ]; then");
	});

	// Shift-select quoting pastes only while this flag is "1". It must go up before the agent
	// starts and come down right after it exits, then pending input is drained before the
	// shell (which may run `> word` as a redirect) can read it. The live test proves the effect.
	it("holds the agent-live flag exactly around the agent and drains input after it", () => {
		const script = buildCmdScript("claude", undefined, {
			keepShell: true,
			shellPath: SHELL,
			agentLiveFlag: { tmuxBinary: "/opt/tmux bin/tmux", option: "@dev3_agent_live" },
		});
		const set = script.indexOf(`then '/opt/tmux bin/tmux' set-option -p -t "$TMUX_PANE" @dev3_agent_live 1 2>/dev/null; fi`);
		const agent = script.indexOf('echo "Starting: claude"');
		const capture = script.indexOf("__EC=$?");
		const unset = script.indexOf(`then '/opt/tmux bin/tmux' set-option -p -t "$TMUX_PANE" -u @dev3_agent_live 2>/dev/null; fi`);
		const drain = script.indexOf("if [ -t 0 ] && stty -icanon min 0 time 0 2>/dev/null; then cat >/dev/null 2>&1; fi");
		const restore = script.indexOf('stty "$__TTY"');
		const shell = script.lastIndexOf("exec ");
		expect(set).toBeGreaterThan(-1);
		expect(set).toBeLessThan(agent);
		expect(capture).toBeLessThan(unset);
		expect(unset).toBeLessThan(drain);
		expect(drain).toBeLessThan(restore);
		expect(restore).toBeLessThan(shell);
		expect(script).toContain('if [ -n "$TMUX_PANE" ]; then');
	});
});

