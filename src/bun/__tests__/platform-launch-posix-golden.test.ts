/**
 * POSIX byte-identity golden test for the platform launch dialect.
 *
 * Every wrapper script dev3 generates on macOS/Linux is pinned here as the
 * literal text the pre-dialect code produced. The dialect refactor is only
 * correct if these strings do not move: a diff means every existing task
 * terminal changes behaviour on the next launch.
 *
 * Regenerate by hand ONLY together with a deliberate, reviewed change to what
 * the user sees in the terminal.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import {
	buildAgentRetryWrapper,
	buildCmdScript,
	buildModelVersionGateWrapper,
	buildEnvExports,
	buildScriptRunnerCommand,
	buildSetupStartupWrapper,
	portableReadKey,
} from "../rpc-handlers/shared-pure";
import { ENV_UNSET } from "../../shared/agent-accounts";

const SHELL = "/bin/zsh";
const SETUP_PATH = "/tmp/dev3-T-setup.sh";
const CMD_PATH = "/tmp/dev3-T-cmd.sh";
const SETUP_EXIT_PATH = "/tmp/dev3-T-setup-exit";
const ORIGINAL_CMD_PATH = "/tmp/dev3-T-original-cmd.sh";
const WORKTREE = "/w/t";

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

const RUN_WRAPPER_NO_KEEP_SHELL = [
	"#!/bin/bash",
	"export FOO='bar baz'",
	TTY_SAVE,
	"echo \"Starting: claude 'Fix bug'\" && claude 'Fix bug'",
	"__EC=$?",
	...TTY_RESTORE,
	"if [ $__EC -ne 0 ]; then",
	"  printf '\\n\\033[1;31m✗ Process exited with code %s\\033[0m\\n' \"$__EC\"",
	"  exec '/bin/zsh'",
	"else",
	"echo bye",
	"fi",
].join("\n") + "\n";

const RUN_WRAPPER_DEFAULT_SHELL = [
	"#!/bin/bash",
	TTY_SAVE,
	"echo \"Starting: claude\" && claude",
	"__EC=$?",
	...TTY_RESTORE,
	"if [ $__EC -ne 0 ]; then",
	"  printf '\\n\\033[1;31m✗ Process exited with code %s\\033[0m\\n' \"$__EC\"",
	"  exec '/bin/bash'",
	"fi",
].join("\n") + "\n";

const AGENT_RETRY_WRAPPER = [
	"#!/bin/bash",
	"",
	"check_and_run() {",
	"  if command -v 'claude' >/dev/null 2>&1; then",
	"    printf '\\n\\033[1;32m✓ Found %s\\033[0m\\n\\n' 'claude'",
	"    exec '/bin/zsh' '/tmp/dev3-T-original-cmd.sh'",
	"  fi",
	"}",
	"",
	"while true; do",
	"  printf '\\033[1;31m✗ Agent not found: %s\\033[0m\\n\\n' 'claude'",
	"  printf '\\033[1mInstall:\\033[0m %s\\n' 'npm i -g claude'",
	"  printf '\\033[2mAfter installing, run \"%s\" once in a terminal to log in.\\033[0m\\n' 'claude'",
	"  printf '\\033[2mInstallation and setup are not managed by dev-3.0.\\033[0m\\n\\n'",
	"  printf 'Press \\033[1mEnter\\033[0m to retry...\\n'",
	"  read -r",
	"  check_and_run",
	"done",
].join("\n") + "\n";

const STARTUP_WRAPPER_NATIVE = [
	"#!/bin/bash",
	"'/bin/zsh' '/tmp/dev3-T-setup.sh'",
	"S=$?",
	"if [ $S -ne 0 ]; then",
	"  printf '\\033[1;31m✗ Setup failed (exit %s)\\033[0m\\n' \"$S\"",
	"  printf '%s' \"$S\" > '/tmp/dev3-T-setup-exit'",
	"  exec '/bin/zsh'",
	"fi",
	"printf '\\033[1;32m✓ Setup done\\033[0m\\n'",
	"exec '/bin/zsh' '/tmp/dev3-T-cmd.sh'",
].join("\n") + "\n";

const STARTUP_WRAPPER_TMUX_PARALLEL = [
	"#!/bin/bash",
	"tmux split-window -d -v -b -c \"/w/t\" \"'/bin/zsh' '/tmp/dev3-T-cmd.sh'\" \\; select-pane -U \\; set-option -w @dev3_main_half_layout pending",
	"'/bin/zsh' '/tmp/dev3-T-setup.sh'",
	"S=$?",
	"if [ $S -ne 0 ]; then",
	"  printf '\\033[1;31m✗ Setup failed (exit %s)\\033[0m\\n' \"$S\"",
	"  printf '%s' \"$S\" > '/tmp/dev3-T-setup-exit'",
	"  exec '/bin/zsh'",
	"fi",
	"printf '\\033[1;32m✓ Setup done\\033[0m\\n'",
	"printf '\\033[2mClosing in 15s — press any key to close now\\033[0m\\n'",
	"if [ -n \"$ZSH_VERSION\" ]; then read -t 15 -k 1 -s; elif [ -n \"$BASH_VERSION\" ]; then read -t 15 -n 1 -s; else sleep 15; fi",
	"exit 0",
].join("\n") + "\n";

const STARTUP_WRAPPER_TMUX_BLOCKING = [
	"#!/bin/bash",
	"'/bin/zsh' '/tmp/dev3-T-setup.sh'",
	"S=$?",
	"if [ $S -ne 0 ]; then",
	"  printf '\\033[1;31m✗ Setup failed (exit %s)\\033[0m\\n' \"$S\"",
	"  printf '%s' \"$S\" > '/tmp/dev3-T-setup-exit'",
	"  exec '/bin/zsh'",
	"fi",
	"tmux split-window -d -v -b -c \"/w/t\" \"'/bin/zsh' '/tmp/dev3-T-cmd.sh'\" \\; select-pane -U \\; set-option -w @dev3_main_half_layout pending",
	"printf '\\033[1;32m✓ Setup done\\033[0m\\n'",
	"printf '\\033[2mClosing in 15s — press any key to close now\\033[0m\\n'",
	"if [ -n \"$ZSH_VERSION\" ]; then read -t 15 -k 1 -s; elif [ -n \"$BASH_VERSION\" ]; then read -t 15 -n 1 -s; else sleep 15; fi",
	"exit 0",
].join("\n") + "\n";

const startupWrapper = (overrides: { nativeBackend: boolean; launchMode: "parallel" | "blocking" }) =>
	buildSetupStartupWrapper({
		setupPath: SETUP_PATH,
		cmdPath: CMD_PATH,
		worktreePath: WORKTREE,
		shellPath: SHELL,
		setupExitPath: SETUP_EXIT_PATH,
		...overrides,
	});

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

	it("renders the exit-on-success flavour byte-identically", () => {
		expect(
			buildCmdScript("claude 'Fix bug'", { FOO: "bar baz" }, { keepShell: false, shellPath: SHELL, onExitCommand: "echo bye" }),
		).toBe(RUN_WRAPPER_NO_KEEP_SHELL);
	});

	it("reports the agent's exit, code included, before either arm runs (#2034)", () => {
		const script = buildCmdScript("claude", undefined, {
			keepShell: true,
			shellPath: SHELL,
			exitReport: ["/h/.dev3.0/bin/dev3", "hook", "agent-exited", "--task", "T", "--session", "S"],
		});
		expect(script).toContain("__EC=$?\n" + TTY_RESTORE.join("\n") + "\n'/h/.dev3.0/bin/dev3' 'hook' 'agent-exited' '--task' 'T' '--session' 'S' \"$__EC\"\nif [ $__EC -ne 0 ]; then");
	});

	it("saves the tty before the agent and restores the terminal right after its exit code is captured", () => {
		const script = buildCmdScript("claude", undefined, {
			keepShell: true,
			shellPath: SHELL,
			exitReport: ["/h/.dev3.0/bin/dev3", "hook", "agent-exited"],
		});
		const save = script.indexOf("__TTY=$(stty -g");
		const agent = script.indexOf('echo "Starting: claude"');
		const capture = script.indexOf("__EC=$?");
		const restore = script.indexOf('stty "$__TTY"');
		const reset = script.indexOf("printf '\\033[?1000l");
		const report = script.indexOf("hook' 'agent-exited'");
		expect(save).toBeGreaterThan(-1);
		expect(save).toBeLessThan(agent);
		expect(capture).toBeLessThan(restore);
		expect(restore).toBeLessThan(reset);
		expect(reset).toBeLessThan(report);
		for (const part of ["[?1003l", "[?1006l", "[?2004l", "[<99u", "[>4;0m", "[?1049h", "[?1049l", "[0m", "[0 q", "[?25h"]) {
			expect(script).toContain(`\\033${part}`);
		}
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

	it("touches no tmux flag and drains nothing without agentLiveFlag", () => {
		const script = buildCmdScript("claude", undefined, { keepShell: true, shellPath: SHELL });
		expect(script).not.toContain("@dev3_agent_live");
		expect(script).not.toContain("min 0 time 0");
	});

	it.skipIf(process.platform === "win32")("runs the report with the real exit code and still hands over to the shell", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-exit-report-"));
		try {
			const cli = join(dir, "fake-dev3");
			writeFileSync(cli, `#!/bin/sh\necho "$@" > ${join(dir, "argv")}\n`, { mode: 0o755 });
			const script = join(dir, "run.sh");
			writeFileSync(script, buildCmdScript("sh -c 'exit 3'", undefined, {
				keepShell: true,
				shellPath: "/usr/bin/true",
				exitReport: [cli, "hook", "agent-exited", "--task", "T", "--session", "S"],
			}));
			const run = spawnSync("/bin/bash", [script], { encoding: "utf-8" });

			expect(run.status).toBe(0);
			expect(readFileSync(join(dir, "argv"), "utf-8").trim()).toBe("hook agent-exited --task T --session S 3");
			expect(run.stdout).toContain("Process exited with code 3");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("falls back to $SHELL when no shell path is given", () => {
		process.env.SHELL = "/bin/bash";
		expect(buildCmdScript("claude")).toBe(RUN_WRAPPER_DEFAULT_SHELL);
	});
});

describe("POSIX agent-not-found retry wrapper", () => {
	it("renders byte-identically", () => {
		expect(
			buildAgentRetryWrapper({
				binaryName: "claude",
				installCmd: "npm i -g claude",
				originalCmdPath: ORIGINAL_CMD_PATH,
				shellPath: SHELL,
			}),
		).toBe(AGENT_RETRY_WRAPPER);
	});
});

const MODEL_VERSION_GATE_WRAPPER = [
	"#!/bin/bash",
	"",
	"printf '\\n\\033[1;31m✗ %s %s is too old for model %s\\033[0m\\n' 'codex' '0.144.4' 'gpt-6-astra'",
	"printf '\\033[2mThat model needs %s or newer. Older versions reach the API and are\\033[0m\\n' '0.153.1'",
	"printf '\\033[2mrefused with a 400 that mentions neither dev-3.0 nor this preset.\\033[0m\\n\\n'",
	"printf '\\033[1mUpgrade:\\033[0m %s\\n' 'brew upgrade codex'",
	"printf '\\033[2m%s\\033[0m\\n' 'Or pick a preset on an older model.'",
	"printf '\\n\\033[2mStarting anyway in %ss — press any key to start now.\\033[0m\\n\\n' '20'",
	'if [ -n "$ZSH_VERSION" ]; then read -t 20 -k 1 -s; elif [ -n "$BASH_VERSION" ]; then read -t 20 -n 1 -s; else sleep 20; fi',
	"exec codex --model gpt-6-astra",
	"",
].join("\n");

describe("POSIX model/CLI version notice (issue #1667)", () => {
	it("renders the notice and then execs the launch unchanged", () => {
		expect(
			buildModelVersionGateWrapper({
				model: "gpt-6-astra",
				installedVersion: "0.144.4",
				requiredVersion: "0.153.1",
				binaryName: "codex",
				upgradeCmd: "brew upgrade codex",
				alternativeHint: "Or pick a preset on an older model.",
				command: "codex --model gpt-6-astra",
			}),
		).toBe(MODEL_VERSION_GATE_WRAPPER);
	});

	it("omits the alternatives line when there is none", () => {
		const script = buildModelVersionGateWrapper({
			model: "gpt-6-astra",
			installedVersion: "0.144.4",
			requiredVersion: "0.153.1",
			binaryName: "codex",
			upgradeCmd: "brew upgrade codex",
			command: "codex",
		});
		expect(script).not.toContain("Or pick a preset");
		// The launch itself always survives — this is a notice, never a block.
		expect(script).toContain("exec codex");
	});
});

describe("POSIX setup/startup wrapper", () => {
	it("renders the native flavour byte-identically", () => {
		expect(startupWrapper({ nativeBackend: true, launchMode: "parallel" })).toBe(STARTUP_WRAPPER_NATIVE);
	});

	it("renders the tmux parallel flavour byte-identically", () => {
		expect(startupWrapper({ nativeBackend: false, launchMode: "parallel" })).toBe(STARTUP_WRAPPER_TMUX_PARALLEL);
	});

	it("renders the tmux blocking flavour byte-identically", () => {
		expect(startupWrapper({ nativeBackend: false, launchMode: "blocking" })).toBe(STARTUP_WRAPPER_TMUX_BLOCKING);
	});
});

describe("POSIX launch primitives", () => {
	it("renders env exports and unsets", () => {
		expect(buildEnvExports({ FOO: "bar baz", GONE: ENV_UNSET })).toEqual([
			"export FOO='bar baz'",
			"unset GONE",
		]);
	});

	it("renders the script runner", () => {
		expect(buildScriptRunnerCommand("/tmp/s.sh", { shellPath: SHELL })).toBe("'/bin/zsh' '/tmp/s.sh'");
	});

	it("renders the shell-portable read-key snippet", () => {
		expect(portableReadKey()).toBe(
			'if [ -n "$ZSH_VERSION" ]; then read -k 1 -s; elif [ -n "$BASH_VERSION" ]; then read -n 1 -s; else read -r _dev3_key; fi',
		);
		expect(portableReadKey({ timeoutSeconds: 15 })).toBe(
			'if [ -n "$ZSH_VERSION" ]; then read -t 15 -k 1 -s; elif [ -n "$BASH_VERSION" ]; then read -t 15 -n 1 -s; else sleep 15; fi',
		);
	});
});
