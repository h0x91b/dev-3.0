/**
 * The platform launch dialect: the ONE place that knows how dev3 spells a
 * wrapper script and how that wrapper is handed to the OS.
 *
 * dev3 drives every terminal it owns through generated wrapper scripts (task
 * run wrapper, setup/startup wrapper, agent-not-found retry wrapper, cleanup
 * script). Those were POSIX shell text stitched together at the call sites. The
 * dialect keeps the call sites structural ("print this, branch on failure, run
 * that script") and moves the spelling here, so Windows can render PowerShell
 * from the same call sites.
 *
 * Two rules govern this module:
 *  - The `posix-shell` dialect renders byte-identically to the pre-dialect
 *    strings. `platform-launch-posix-golden.test.ts` pins the full rendered
 *    wrappers; a diff there is a regression for every macOS/Linux user.
 *  - There is no blended mode. tmux is a POSIX-only backend, so any tmux-shaped
 *    builder calls {@link assertPosixLaunchDialect} and fails loudly on Windows
 *    instead of degrading into a half-working shell string.
 */

import { ENV_UNSET } from "./agent-accounts";
import {
	defaultNativeShellLaunchSpec,
	defineShellLaunchSpec,
	type ShellLaunchSpec,
} from "../bun/native-terminal-registry/shell-launch";

export type { ShellLaunchSpec };

export type LaunchDialectId = "posix-shell" | "windows-powershell";

export type LaunchTextStyle = "error" | "success" | "dim" | "bold";

export interface LaunchPrintOptions {
	/** Argument expressions substituted into the text's `%s` placeholders. */
	args?: string[];
	blankBefore?: boolean;
	blankAfter?: boolean;
}

export interface LaunchScriptOptions {
	/** POSIX only: the login shell that interprets the script. */
	shellPath?: string;
}

export interface LaunchSpecOptions {
	cwd: string;
	env: Record<string, string>;
	shellPath?: string;
}

export interface LaunchDialect {
	readonly id: LaunchDialectId;
	/** Extension of generated wrapper scripts, including the dot. */
	readonly scriptExtension: string;
	/**
	 * Byte-order mark a generated script must start with.
	 *
	 * Windows PowerShell 5.1 reads a BOM-less `.ps1` as ANSI, so any non-ASCII
	 * character in it decodes to mojibake — and `✓` decodes to a byte PowerShell
	 * accepts as a smart quote, which broke the whole script with
	 * `TerminatorExpectedAtEndOfString` (observed on a real Windows machine).
	 * A Cyrillic task title in an env line would break it exactly the same way.
	 */
	readonly scriptByteOrderMark: string;
	/** Expression holding the previous command's exit code. */
	readonly lastExitCodeExpr: string;
	/** Leading lines of a generated script (shebang / strict-mode prelude). */
	header(): string[];
	/** Quote a literal so the script's parser sees it as one word. */
	quote(value: string): string;
	/**
	 * Quote a literal that reaches a NATIVE executable as exactly one argument,
	 * through a command line this dialect re-parses ({@link announceAndRun}).
	 *
	 * Not the same job as {@link quote}. On POSIX it is: the shell hands the word
	 * to `execve` untouched. On Windows two parsers run in series — PowerShell
	 * builds a raw command line and the callee's C runtime splits it again — and
	 * Windows PowerShell 5.1 escapes nothing on the way through, so the C
	 * runtime's escapes have to be baked in here.
	 */
	nativeArg(value: string): string;
	/**
	 * Render the first token of a re-parsed command line — the agent binary.
	 *
	 * An absolute path that needs quoting is the only thing touched. A user's own
	 * `baseCommand` may be several words (`npx claude`), which is shell text and
	 * has to keep parsing as shell text, so anything that is not an absolute path
	 * is left exactly as it was.
	 */
	commandToken(value: string): string;
	/** Set the terminal pane title (OSC 2). */
	paneTitle(title: string): string;
	/** `export K=v` / `unset K` equivalents; {@link ENV_UNSET} means remove. */
	envLines(env: Record<string, string>): string[];
	/** Wrap text in an ANSI style; the result is safe to embed in `print`. */
	style(text: string, kind: LaunchTextStyle): string;
	/** Emit one styled line, optionally with `%s` argument expressions. */
	print(text: string, options?: LaunchPrintOptions): string;
	/** Announce a command line and run it in the current view. */
	announceAndRun(label: string, command: string): string[];
	/** Run one command given as argv, quoting every word. */
	runCommand(argv: string[]): string;
	/** Human-readable rendering of an argv, for printing before it runs. */
	describeCommand(argv: string[]): string;
	/** Pause for whole seconds. */
	sleepSeconds(seconds: number): string;
	/**
	 * Start / stop echoing every executed line INSIDE a script (`set -x`).
	 *
	 * There is deliberately no way to trace a whole script from the outside:
	 * `<shell> -x` traces the shell's startup files too, printing every credential
	 * they export (#1854). The dev-server wrapper traces only the user's command.
	 */
	traceOn(): string;
	traceOff(): string;
	/**
	 * Write the number held in `varName` to `filePath` as plain ASCII digits.
	 *
	 * NOT a redirection. Windows PowerShell 5.1's `>` is `Out-File`, which writes
	 * UTF-16LE with a byte-order mark. Measured on windows-latest: Bun's text
	 * decoder copes with that, so the verdict would in fact still read back — which
	 * is the point. Whether dev3 learns that a push succeeded must not rest on an
	 * undocumented decoder behaviour. `.NET WriteAllText` writes UTF-8, no BOM.
	 */
	writeExitCodeFile(varName: string, filePath: string): string;
	/** Leave the script with the code held in `varName`. */
	exitWith(varName: string): string;
	/** Store the previous exit code into `varName`. */
	captureExitCode(varName: string): string;
	/** Remember the tty settings before a full-screen program takes the terminal over. */
	saveTerminalState(): string[];
	/** Undo what a killed full-screen program left on the terminal: tty settings and escape modes. */
	restoreTerminalState(): string[];
	/**
	 * Set (`live`) or unset this tmux pane's agent-live option through `tmuxBinary`; a no-op
	 * outside tmux. See `TMUX_AGENT_LIVE_OPTION` (`src/bun/tmux/constants.ts`).
	 */
	markAgentLive(tmuxBinary: string, option: string, live: boolean): string[];
	/** Throw away terminal input typed or pasted but not yet read, so the next program never sees it. */
	discardPendingInput(): string[];
	/** Reference `varName` as a `print` argument expression. */
	exitCodeArg(varName: string): string;
	/** `if <varName> != 0 { fail } else { ok }`; `ok` empty omits the else arm. */
	branchOnFailure(varName: string, arms: { fail: string[]; ok?: string[] }): string[];
	/** `if <varName> == <code> { match } else { otherwise }`; empty `otherwise` omits the else arm. */
	branchOnCode(varName: string, code: number, arms: { match: string[]; otherwise?: string[] }): string[];
	/** Invoke another generated script from inside a script. */
	runScript(scriptPath: string, options?: LaunchScriptOptions): string;
	/** Hand the view over to `command` and never return to this script. */
	execReplacing(command: string): string;
	/** Path of the interactive shell binary. */
	interactiveShell(shellPath?: string): string;
	/** Command line that starts an interactive shell in the current view. */
	interactiveShellCommand(shellPath?: string): string;
	/** Read (and discard) a single keypress, optionally with a timeout. */
	readKey(options?: { timeoutSeconds?: number }): string;
	/** Read (and discard) one line of input. */
	readLine(): string;
	declareFunction(name: string, body: string[]): string[];
	callFunction(name: string): string;
	loopForever(body: string[]): string[];
	/** Run `body` when `binary` is resolvable on PATH. */
	ifCommandExists(binary: string, body: string[]): string[];
	/** Structured launch of a generated wrapper script. */
	scriptLaunch(scriptPath: string, options: LaunchSpecOptions): ShellLaunchSpec;
	/** Structured launch of a bare interactive shell. */
	interactiveShellLaunch(options: LaunchSpecOptions): ShellLaunchSpec;
}

export function indentLines(spaces: number, lines: string[]): string[] {
	const pad = " ".repeat(spaces);
	return lines.map((line) => `${pad}${line}`);
}

export function launchDialectId(platform: NodeJS.Platform = process.platform): LaunchDialectId {
	return platform === "win32" ? "windows-powershell" : "posix-shell";
}

// ---------------------------------------------------------------------------
// Shell discovery
// ---------------------------------------------------------------------------

/**
 * Windows PowerShell 5.1 — resolved through the native-registry launch spec so
 * the `%SystemRoot%` layout lives in exactly one place.
 */
export function windowsPowerShellPath(env: Record<string, string | undefined> = process.env): string {
	return defaultNativeShellLaunchSpec({ platform: "win32", cwd: ".", env }).executable;
}

/** Last resort when `%SystemRoot%` is absent: let the OS resolve it from PATH. */
export const WINDOWS_POWERSHELL_FALLBACK = "powershell.exe";

/**
 * The POSIX shell chosen by {@link resolvePosixShell}, published here by
 * `shell-env.resolveUserShell()`. The dialect cannot read the `terminalShell`
 * setting itself — it is shared code with no host access — so the host pushes
 * the answer in and every generated wrapper follows the same shell the panes do.
 */
let posixDefaultShell: string | null = null;

export function setPosixDefaultShell(shellPath: string | null): void {
	posixDefaultShell = shellPath?.trim() || null;
}

/**
 * The shell that interprets dev3's generated scripts when no explicit path is
 * given: the resolved shell, else `$SHELL`, else `/bin/sh`.
 *
 * The last resort is `/bin/sh` rather than the historical `/bin/zsh` because it
 * is the only shell POSIX guarantees exists — a minimal Linux box has no zsh,
 * and a wrapper pointed at a missing binary cannot even report why it died.
 *
 * This is called during app boot (`getUserShell`), long before a window exists,
 * so it must not throw: an unset `%SystemRoot%` degrades to a PATH lookup rather
 * than killing startup.
 */
export function defaultLaunchShellPath(
	platform: NodeJS.Platform = process.platform,
	env: Record<string, string | undefined> = process.env,
): string {
	if (platform !== "win32") return posixDefaultShell || env.SHELL || "/bin/sh";
	try {
		return windowsPowerShellPath(env);
	} catch {
		return WINDOWS_POWERSHELL_FALLBACK;
	}
}

const POSIX_STYLE_CODES: Record<LaunchTextStyle, string> = {
	error: "1;31",
	success: "1;32",
	dim: "2",
	bold: "1",
};

const ESC = "";

// ---------------------------------------------------------------------------
// POSIX
// ---------------------------------------------------------------------------

export function posixShellQuote(value: string): string {
	return "'" + value.replace(/'/g, "'\\''") + "'";
}

export function posixEscapeForDoubleQuotes(value: string): string {
	return value.replace(/[\\"$`!]/g, "\\$&");
}

/**
 * A token a shell parser reads as one bare word — no quoting needed, and no
 * quoting wanted, so `claude` and `/usr/local/bin/claude` keep looking like
 * themselves in the pane. Deliberately excludes `\`, which is an escape in every
 * dialect here and belongs in quotes even inside a Windows path.
 */
function isBareToken(value: string): boolean {
	return /^[A-Za-z0-9_\-./:]+$/.test(value);
}

/**
 * An argv rendered for a HUMAN reading the pane, not for a parser: only the
 * words that need it are quoted, so the echoed line looks like the git command
 * the user would have typed (`git rebase origin/main`, not `'git' 'rebase' …`).
 */
function describeArgv(argv: string[], quote: (value: string) => string): string {
	return argv.map((word) => (/^[A-Za-z0-9._/\\:@=+-]+$/.test(word) ? word : quote(word))).join(" ");
}

/**
 * What follows ESC in the sequences that undo a killed TUI's terminal modes. `?1049h` then
 * `?1049l` lands on the main screen with the right cursor whether or not the TUI was in the
 * alternate screen; the kitty pop runs on each screen because each keeps its own stack.
 */
const TERMINAL_RESET_SEQUENCES = [
	"[?1000l",
	"[?1002l",
	"[?1003l",
	"[?1005l",
	"[?1006l",
	"[?1015l",
	"[?2004l",
	"[?1004l",
	"[<99u",
	"[>4;0m",
	"[?1l",
	">",
	"[?1049h",
	"[<99u",
	"[?1049l",
	"[<99u",
	"[0m",
	"[0 q",
	"[?25h",
];

const posixDialect: LaunchDialect = {
	id: "posix-shell",
	scriptExtension: ".sh",
	scriptByteOrderMark: "",
	lastExitCodeExpr: "$?",
	header: () => ["#!/bin/bash"],
	quote: posixShellQuote,
	nativeArg: posixShellQuote,
	commandToken: (value) => (isAbsoluteCommandPath(value, "linux") && !isBareToken(value) ? posixShellQuote(value) : value),
	paneTitle: (title) => `printf '\\033]2;${title}\\033\\\\'`,
	envLines: (env) =>
		Object.entries(env).map(([key, value]) =>
			value === ENV_UNSET ? `unset ${key}` : `export ${key}=${posixShellQuote(value)}`,
		),
	style: (text, kind) => `\\033[${POSIX_STYLE_CODES[kind]}m${text}\\033[0m`,
	print: (text, options) => {
		const before = options?.blankBefore ? "\\n" : "";
		const after = options?.blankAfter ? "\\n" : "";
		const args = options?.args?.length ? ` ${options.args.join(" ")}` : "";
		return `printf '${before}${text}\\n${after}'${args}`;
	},
	announceAndRun: (label, command) => [`echo "${posixEscapeForDoubleQuotes(label)}" && ${command}`],
	runCommand: (argv) => argv.map(posixShellQuote).join(" "),
	describeCommand: (argv) => describeArgv(argv, posixShellQuote),
	sleepSeconds: (seconds) => `sleep ${seconds}`,
	traceOn: () => "set -x",
	traceOff: () => "set +x",
	writeExitCodeFile: (varName, filePath) => `printf '%s' "$${varName}" > ${posixShellQuote(filePath)}`,
	exitWith: (varName) => `exit $${varName}`,
	captureExitCode: (varName) => `${varName}=$?`,
	saveTerminalState: () => ["__TTY=$(stty -g 2>/dev/null)"],
	restoreTerminalState: () => [
		'if [ -n "$__TTY" ]; then stty "$__TTY" 2>/dev/null; fi',
		`printf '${TERMINAL_RESET_SEQUENCES.map((seq) => `\\033${seq}`).join("")}'`,
	],
	markAgentLive: (tmuxBinary, option, live) => [
		`if [ -n "$TMUX_PANE" ]; then ${posixShellQuote(tmuxBinary)} set-option -p -t "$TMUX_PANE" ${live ? `${option} 1` : `-u ${option}`} 2>/dev/null; fi`,
	],
	// MIN=0 TIME=0 makes a read return at once with whatever is queued, so `cat` drains it and stops.
	discardPendingInput: () => ['if [ -t 0 ] && stty -icanon min 0 time 0 2>/dev/null; then cat >/dev/null 2>&1; fi'],
	exitCodeArg: (varName) => `"$${varName}"`,
	branchOnFailure: (varName, arms) => [
		`if [ $${varName} -ne 0 ]; then`,
		...arms.fail,
		...(arms.ok?.length ? ["else", ...arms.ok] : []),
		"fi",
	],
	branchOnCode: (varName, code, arms) => [
		`if [ $${varName} -eq ${code} ]; then`,
		...arms.match,
		...(arms.otherwise?.length ? ["else", ...arms.otherwise] : []),
		"fi",
	],
	runScript: (scriptPath, options) => {
		return `${posixShellQuote(getLaunchShellPath(options?.shellPath))} ${posixShellQuote(scriptPath)}`;
	},
	execReplacing: (command) => `exec ${command}`,
	interactiveShell: (shellPath) => getLaunchShellPath(shellPath),
	interactiveShellCommand: (shellPath) => posixShellQuote(getLaunchShellPath(shellPath)),
	readKey: (options) => {
		// The wrapper scripts carry a `#!/bin/bash` shebang but are executed via
		// the user's login shell (shebang ignored). bash-only `read -n 1 -s` then
		// breaks under zsh, which spells "read N chars" as `-k N` — and a plain
		// POSIX `sh` (dash / busybox ash) has neither `-n`/`-k` nor `-t`, so it
		// waits for a whole line, or just sleeps out the countdown when there is
		// one. Losing "any key closes it now" beats a syntax error in the pane.
		const t = options?.timeoutSeconds;
		const timeout = typeof t === "number" ? `-t ${t} ` : "";
		const posixArm = typeof t === "number" ? `sleep ${t}` : "read -r _dev3_key";
		return (
			`if [ -n "$ZSH_VERSION" ]; then read ${timeout}-k 1 -s; ` +
			`elif [ -n "$BASH_VERSION" ]; then read ${timeout}-n 1 -s; ` +
			`else ${posixArm}; fi`
		);
	},
	readLine: () => "read -r",
	declareFunction: (name, body) => [`${name}() {`, ...body, "}"],
	callFunction: (name) => name,
	loopForever: (body) => ["while true; do", ...body, "done"],
	// `>/dev/null 2>&1`, not bash's `&>` — a POSIX `sh` reads `&>` as "run in the
	// background, then redirect", so the guard would always pass.
	ifCommandExists: (binary, body) => [
		`if command -v ${posixShellQuote(binary)} >/dev/null 2>&1; then`,
		...body,
		"fi",
	],
	scriptLaunch: (scriptPath, options) =>
		defineShellLaunchSpec({
			executable: getLaunchShellPath(options.shellPath),
			argv: [scriptPath],
			cwd: options.cwd,
			env: options.env,
		}),
	interactiveShellLaunch: (options) =>
		defineShellLaunchSpec({
			executable: getLaunchShellPath(options.shellPath),
			argv: [],
			cwd: options.cwd,
			env: options.env,
		}),
};

// ---------------------------------------------------------------------------
// Windows PowerShell
// ---------------------------------------------------------------------------

/** PowerShell single-quoted literal: the only escape is a doubled quote. */
export function powerShellQuote(value: string): string {
	return "'" + value.replace(/'/g, "''") + "'";
}

/**
 * One argument for a native executable, as spelled inside a PowerShell command
 * line that `Invoke-Expression` re-parses.
 *
 * Two parsers, in this order:
 *
 *  1. PowerShell reads the single-quoted literal and appends it to the raw
 *     command line it hands to `CreateProcess`. Windows PowerShell 5.1 wraps the
 *     value in `"` only when it holds whitespace or is empty, and escapes
 *     nothing inside it (`about_Parsing`: quotes meant for a native command must
 *     be escaped by hand).
 *  2. The callee's C runtime splits that command line back into argv, where
 *     `\"` is a literal quote and a run of backslashes is halved before a quote.
 *
 * So the C runtime's escapes go in here. A quote becomes `\"`, and the
 * backslashes in front of it double; a trailing backslash run doubles too, but
 * only when PowerShell is going to append a closing quote for it to eat.
 */
export function powerShellNativeArg(value: string): string {
	let escaped = value.replace(/(\\*)"/g, (_match, slashes: string) => `${slashes}${slashes}\\"`);
	if (value === "" || /\s/.test(value)) {
		escaped = escaped.replace(/(\\+)$/, (_match, slashes: string) => `${slashes}${slashes}`);
	}
	return powerShellQuote(escaped);
}

/** `C:\dir\claude.exe`, `\\host\share\claude.exe` — a resolved binary, not shell text. */
const WINDOWS_ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/** Whether a command is ONE absolute path rather than shell text. `commandToken`
 *  quotes such a value whole, spaces included — anything asking "which binary
 *  runs" must split on this same rule. */
export function isAbsoluteCommandPath(value: string, platform: NodeJS.Platform = process.platform): boolean {
	return launchDialectId(platform) === "windows-powershell" ? WINDOWS_ABSOLUTE_PATH.test(value) : value.startsWith("/");
}

/** Escape for a PowerShell double-quoted (interpolating) string. */
function powerShellEscapeDoubleQuoted(value: string): string {
	return value.replace(/[`"$]/g, "`$&");
}

/** Real ESC bytes cannot appear in a script literal; splice them back in. */
function powerShellRestoreEscapes(value: string): string {
	return value.replaceAll(ESC, "$([char]27)");
}

const POWERSHELL_SCRIPT_ARGS = ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"];

function powerShellPath(shellPath?: string): string {
	const explicit = shellPath?.trim();
	if (explicit && /powershell(\.exe)?$|pwsh(\.exe)?$/i.test(explicit)) return explicit;
	// NO fallback here, and that is a measured choice, not an oversight. Windows
	// PowerShell 5.1 cannot load without %SystemRoot% at all — it dies with
	// "Internal Windows PowerShell error ... 8009001d" and exits 0, proved on
	// windows-latest (decisions/2026/08/15/no-powershell-fallback-without-systemroot.md).
	// A PATH lookup would therefore buy a silent broken launch instead of this
	// named refusal. Boot is the one place that degrades: see defaultLaunchShellPath.
	return windowsPowerShellPath();
}

const windowsDialect: LaunchDialect = {
	id: "windows-powershell",
	scriptExtension: ".ps1",
	scriptByteOrderMark: "\uFEFF",
	lastExitCodeExpr: "$LASTEXITCODE",
	// No shebang on Windows; stop on unhandled errors instead of limping on.
	header: () => ["$ErrorActionPreference = 'Continue'"],
	quote: powerShellQuote,
	nativeArg: powerShellNativeArg,
	// `&` is what makes a quoted path a command rather than a string PowerShell
	// would just print back. Anything else is left alone — a bare name resolves on
	// PATH, and a multi-word `baseCommand` is shell text the user wrote.
	commandToken: (value) =>
		isAbsoluteCommandPath(value, "win32") && !isBareToken(value) ? `& ${powerShellQuote(value)}` : value,
	paneTitle: (title) => `Write-Host -NoNewline "$([char]27)]2;${powerShellEscapeDoubleQuoted(title)}$([char]27)\\"`,
	envLines: (env) =>
		Object.entries(env).map(([key, value]) =>
			value === ENV_UNSET
				? `Remove-Item "Env:\\${key}" -ErrorAction SilentlyContinue`
				: `$env:${key} = ${powerShellQuote(value)}`,
		),
	style: (text, kind) => `${ESC}[${POSIX_STYLE_CODES[kind]}m${text}${ESC}[0m`,
	print: (text, options) => {
		const args = options?.args ?? [];
		let body = powerShellEscapeDoubleQuoted(text);
		if (args.length > 0) {
			body = body.replace(/[{}]/g, "$&$&");
			let index = 0;
			body = body.replace(/%s/g, () => `{${index++}}`);
		}
		const before = options?.blankBefore ? "`n" : "";
		const after = options?.blankAfter ? "`n" : "";
		const literal = `"${before}${powerShellRestoreEscapes(body)}${after}"`;
		return args.length > 0 ? `Write-Host (${literal} -f ${args.join(", ")})` : `Write-Host ${literal}`;
	},
	announceAndRun: (label, command) => [
		`Write-Host "${powerShellEscapeDoubleQuoted(label)}"`,
		`Invoke-Expression ${powerShellQuote(command)}`,
	],
	// `&` (the call operator) runs a native executable with each element as one
	// argument — never `Invoke-Expression`, which would re-parse the whole line.
	//
	// The `$LASTEXITCODE = $null` is load-bearing, not tidiness. If the executable
	// cannot be LAUNCHED at all (not on PATH), PowerShell raises a
	// CommandNotFoundException and leaves `$LASTEXITCODE` at the PREVIOUS command's
	// value — a stale 0 there reports a push that never happened as successful.
	// Clearing it first makes `captureExitCode` fall through to `$?`, which is false.
	runCommand: (argv) => `$global:LASTEXITCODE = $null; & ${argv.map(powerShellQuote).join(" ")}`,
	describeCommand: (argv) => describeArgv(argv, powerShellQuote),
	sleepSeconds: (seconds) => `Start-Sleep -Seconds ${seconds}`,
	traceOn: () => "Set-PSDebug -Trace 1",
	traceOff: () => "Set-PSDebug -Trace 0",
	// See the interface doc: `>` here would be UTF-16LE with a BOM.
	writeExitCodeFile: (varName, filePath) =>
		`[System.IO.File]::WriteAllText(${powerShellQuote(filePath)}, [string]$${varName})`,
	exitWith: (varName) => `exit $${varName}`,
	captureExitCode: (varName) =>
		`$${varName} = if ($null -eq $LASTEXITCODE) { if ($?) { 0 } else { 1 } } else { $LASTEXITCODE }`,
	saveTerminalState: () => [],
	restoreTerminalState: () => [
		`Write-Host -NoNewline "${TERMINAL_RESET_SEQUENCES.map((seq) => `$([char]27)${seq}`).join("")}"`,
	],
	markAgentLive: () => [],
	discardPendingInput: () => [],
	exitCodeArg: (varName) => `$${varName}`,
	branchOnFailure: (varName, arms) => [
		`if ($${varName} -ne 0) {`,
		...arms.fail,
		...(arms.ok?.length ? ["} else {", ...arms.ok] : []),
		"}",
	],
	branchOnCode: (varName, code, arms) => [
		`if ($${varName} -eq ${code}) {`,
		...arms.match,
		...(arms.otherwise?.length ? ["} else {", ...arms.otherwise] : []),
		"}",
	],
	runScript: (scriptPath, options) => {
		const shell = powerShellQuote(powerShellPath(options?.shellPath));
		return `& ${shell} ${POWERSHELL_SCRIPT_ARGS.join(" ")} ${powerShellQuote(scriptPath)}`;
	},
	// PowerShell has no `exec`: run the command, then leave with its code so the
	// wrapper never continues past the hand-over.
	execReplacing: (command) => `${command}; exit $LASTEXITCODE`,
	interactiveShell: (shellPath) => powerShellPath(shellPath),
	interactiveShellCommand: (shellPath) => `& ${powerShellQuote(powerShellPath(shellPath))} -NoLogo -NoProfile -NoExit`,
	readKey: (options) => {
		// `RawUI.ReadKey` and `[Console]::KeyAvailable` both THROW when console
		// input is redirected — which is every non-interactive run, including the
		// CI proof that drives these scripts. Redirected input reads a line
		// instead, so a script never blocks forever on a prompt nobody can answer.
		const t = options?.timeoutSeconds;
		if (typeof t !== "number") {
			return (
				"if ([Console]::IsInputRedirected) { Read-Host | Out-Null } " +
				"else { $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown') | Out-Null }"
			);
		}
		return (
			`$__deadline = (Get-Date).AddSeconds(${t}); ` +
			"if ([Console]::IsInputRedirected) { Start-Sleep -Seconds " + t + " } else { " +
			"while (-not [Console]::KeyAvailable -and (Get-Date) -lt $__deadline) { Start-Sleep -Milliseconds 100 }; " +
			"if ([Console]::KeyAvailable) { [Console]::ReadKey($true) | Out-Null } }"
		);
	},
	readLine: () => "Read-Host | Out-Null",
	declareFunction: (name, body) => [`function ${name} {`, ...body, "}"],
	callFunction: (name) => name,
	loopForever: (body) => ["while ($true) {", ...body, "}"],
	ifCommandExists: (binary, body) => [
		`if (Get-Command ${powerShellQuote(binary)} -ErrorAction SilentlyContinue) {`,
		...body,
		"}",
	],
	scriptLaunch: (scriptPath, options) =>
		defineShellLaunchSpec({
			executable: powerShellPath(options.shellPath),
			argv: [...POWERSHELL_SCRIPT_ARGS, scriptPath],
			cwd: options.cwd,
			env: options.env,
		}),
	interactiveShellLaunch: (options) =>
		defineShellLaunchSpec({
			executable: powerShellPath(options.shellPath),
			argv: ["-NoLogo", "-NoProfile", "-NoExit"],
			cwd: options.cwd,
			env: options.env,
		}),
};

export function launchDialect(platform: NodeJS.Platform = process.platform): LaunchDialect {
	return launchDialectId(platform) === "windows-powershell" ? windowsDialect : posixDialect;
}

/**
 * Resolve the shell that runs a generated script: an explicit path wins,
 * otherwise the platform default.
 */
export function getLaunchShellPath(shellPath?: string): string {
	return shellPath?.trim() || defaultLaunchShellPath();
}

/**
 * Guard for builders that emit tmux commands. tmux is not a Windows backend, so
 * reaching one of those builders there is a wiring bug, not a fallback case.
 */
export function assertPosixLaunchDialect(context: string, platform: NodeJS.Platform = process.platform): void {
	if (launchDialectId(platform) === "posix-shell") return;
	throw new Error(`${context} requires the tmux backend, which is POSIX-only — no Windows equivalent exists`);
}
