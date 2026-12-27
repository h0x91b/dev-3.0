/**
 * Pure helper functions with no electrobun or bun:ffi dependencies.
 * Split from shared.ts so that modules like tmux-pty.ts can be imported
 * in standalone bun scripts (e.g. e2e tests) without triggering native deps.
 */
import type { Project, Task, TaskStatus } from "../../shared/types";
import { ACTIVE_STATUSES, DEV3_REPO_CONFIG_KEYS, taskSeqLabel } from "../../shared/types";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { MAIN_HALF_PENDING } from "../../shared/main-half-layout";
import { TMUX_MAIN_HALF_LAYOUT_OPTION } from "../tmux/constants";
import {
	assertPosixLaunchDialect,
	getLaunchShellPath,
	indentLines,
	launchDialect,
	posixEscapeForDoubleQuotes,
} from "../../shared/platform-launch";
import { AGENT_BIN_DIR } from "../agent-kill-guard";
import { createLogger } from "../logger";
import { DEV3_HOME } from "../paths";
import { hookCliFilePath } from "../hook-cli-capability";
import { broadcastToOtherInstances } from "../instance-broadcast";
import { closeSync, constants as fsConstants, fchmodSync, ftruncateSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { whichSync } from "../which";
import { isExecutableFile } from "../executable";
import { isApplePlaceholder } from "../git-binary";
import { pushNamesHiddenHarnessTask } from "../harness-visibility";
import { traceBlocking } from "../stall-breadcrumbs";

export const log = createLogger("rpc");

/**
 * POSIX-only escaping used where a command line is embedded in a tmux
 * double-quoted argument. tmux itself is POSIX-only, so this has no Windows
 * counterpart in the dialect.
 */
export function escapeForDoubleQuotes(s: string): string {
	return posixEscapeForDoubleQuotes(s);
}

/** Quote a literal for the current platform's script dialect. */
export function shellQuote(s: string): string {
	return launchDialect().quote(s);
}

/** The shell that interprets dev3's generated wrapper scripts. */
export function getScriptShellPath(shellPath?: string): string {
	return getLaunchShellPath(shellPath);
}

export function buildScriptRunnerCommand(
	scriptPath: string,
	options?: { shellPath?: string },
): string {
	return launchDialect().runScript(scriptPath, options);
}

export function buildEnvExports(env: Record<string, string>): string[] {
	// ENV_UNSET marks a variable for active removal (agent account switcher):
	// the launched shell inherits the long-lived tmux server env, so a stale
	// value must be actively removed, not merely left out of the exports.
	return launchDialect().envLines(env);
}

/** Read a single keypress silently, in the current dialect. */
export function portableReadKey(options?: { timeoutSeconds?: number }): string {
	return launchDialect().readKey(options);
}

/**
 * Write a generated wrapper script. The ONLY way dev3 puts one on disk: the
 * dialect decides whether the file needs a byte-order mark, and a `.ps1` without
 * one is read as ANSI by Windows PowerShell 5.1 (see `scriptByteOrderMark`).
 */
export async function writeLaunchScript(scriptPath: string, body: string, options?: { private?: boolean }): Promise<void> {
	// A private script can carry caller secrets and lives in a world-readable
	// temp dir: lock the file down BEFORE the body lands, including a stale one,
	// and never follow a link planted at that path.
	if (options?.private) {
		const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0);
		const fd = openSync(scriptPath, flags, 0o600);
		try {
			fchmodSync(fd, 0o600);
			ftruncateSync(fd, 0);
			writeFileSync(fd, launchDialect().scriptByteOrderMark + body);
		} finally {
			closeSync(fd);
		}
		return;
	}
	await Bun.write(scriptPath, launchDialect().scriptByteOrderMark + body);
}

/**
 * POSIX generated scripts have always been handed to `/bin/bash` explicitly
 * (not the login shell), and their bodies are bash text. Keep that byte-exact.
 */
const GENERATED_SCRIPT_POSIX_SHELL = "/bin/bash";

/**
 * How a generated wrapper script is handed to a native pane. The dialect owns
 * the spelling: bash + the script on POSIX, PowerShell + `-File` on Windows,
 * where a hardcoded `/bin/bash` simply does not exist.
 *
 * `cwd`/`env` are the pane's business (the caller passes them separately), so
 * only the executable and argv survive here.
 */
export function generatedScriptLaunch(scriptPath: string): { executable: string; argv: string[] } {
	const dialect = launchDialect();
	const spec = dialect.scriptLaunch(scriptPath, {
		cwd: ".",
		env: {},
		// Windows ignores a non-PowerShell path and resolves PowerShell itself.
		shellPath: dialect.id === "posix-shell" ? GENERATED_SCRIPT_POSIX_SHELL : undefined,
	});
	return { executable: spec.executable, argv: spec.argv };
}

/** Command line that runs a generated script the way every other generated script runs. */
export function buildGeneratedScriptRunnerCommand(scriptPath: string): string {
	const dialect = launchDialect();
	return dialect.runScript(scriptPath, {
		shellPath: dialect.id === "posix-shell" ? GENERATED_SCRIPT_POSIX_SHELL : undefined,
	});
}

/** Filename of a generated wrapper script: `.sh` on POSIX, `.ps1` on Windows. */
export function generatedScriptName(base: string): string {
	return `${base}${launchDialect().scriptExtension}`;
}

/**
 * How a launch wrapper tells the app its agent process ended — `dev3 hook
 * agent-exited`, with the exit code appended by `buildCmdScript`. The same CLI
 * file the hooks run, whose support the launch checked. The id is the one this
 * spawn minted (Claude's pre-assigned session id, or a bare launch id), so the
 * report names exactly one agent.
 */
export function agentExitReportArgv(taskId: string, sessionId: string): string[] {
	return [hookCliFilePath(), "hook", "agent-exited", "--task", taskId, "--session", sessionId];
}

export function buildCmdScript(
	tmuxCmd: string,
	env?: Record<string, string>,
	options?: {
		paneTitle?: string;
		keepShell?: boolean;
		onExitCommand?: string;
		shellPath?: string;
		/** argv run on every exit with the exit code appended — `agentExitReportArgv`. */
		exitReport?: string[];
		/** Hold `option` at "1" in this tmux pane exactly while the agent process runs. */
		agentLiveFlag?: { tmuxBinary: string; option: string };
	},
): string {
	const d = launchDialect();
	const exportLines = env && Object.keys(env).length > 0 ? d.envLines(env) : [];
	const safePaneTitle = options?.paneTitle?.replace(/'/g, "") ?? "";
	const titleLine = safePaneTitle ? d.paneTitle(safePaneTitle) : "";
	const onExitLines = options?.onExitCommand ? [options.onExitCommand] : [];
	const handOverToShell = d.execReplacing(d.interactiveShellCommand(options?.shellPath));
	const failNotice = d.print(d.style("✗ Process exited with code %s", "error"), {
		blankBefore: true,
		args: [d.exitCodeArg("__EC")],
	});
	const live = options?.agentLiveFlag;
	const preamble = [
		...d.header(),
		...(titleLine ? [titleLine] : []),
		...exportLines,
		...d.saveTerminalState(),
		...(live ? d.markAgentLive(live.tmuxBinary, live.option, true) : []),
		...d.announceAndRun(`Starting: ${tmuxCmd}`, tmuxCmd),
		d.captureExitCode("__EC"),
		// Unset first, then drain: a quote refused after the unset never arrives, and one that
		// slipped in while the agent was exiting is thrown away instead of reaching the shell.
		...(live ? [...d.markAgentLive(live.tmuxBinary, live.option, false), ...d.discardPendingInput()] : []),
		...d.restoreTerminalState(),
		...(options?.exitReport ? [`${d.runCommand(options.exitReport)} ${d.exitCodeArg("__EC")}`] : []),
	];
	if (options?.keepShell) {
		const okNotice = d.print(
			d.style("Agent session ended (exit 0). You are in the worktree shell.", "dim"),
			{ blankBefore: true },
		);
		return [
			...preamble,
			...d.branchOnFailure("__EC", {
				fail: indentLines(2, [failNotice]),
				ok: [...indentLines(2, [okNotice]), ...onExitLines],
			}),
			handOverToShell,
			"",
		].join("\n");
	}
	return [
		...preamble,
		...d.branchOnFailure("__EC", {
			fail: indentLines(2, [failNotice, handOverToShell]),
			ok: onExitLines,
		}),
		"",
	].join("\n");
}

/**
 * Wrapper used when the agent binary is missing: it prints install guidance and
 * re-checks PATH on every keypress, handing the view over to the real agent
 * wrapper as soon as the binary appears.
 */
export function buildAgentRetryWrapper(opts: {
	binaryName: string;
	installCmd: string;
	originalCmdPath: string;
	shellPath: string;
}): string {
	const d = launchDialect();
	const binary = d.quote(opts.binaryName);
	const check = d.declareFunction(
		"check_and_run",
		indentLines(
			2,
			d.ifCommandExists(
				opts.binaryName,
				indentLines(2, [
					d.print(d.style("✓ Found %s", "success"), { blankBefore: true, blankAfter: true, args: [binary] }),
					d.execReplacing(d.runScript(opts.originalCmdPath, { shellPath: opts.shellPath })),
				]),
			),
		),
	);
	const loop = d.loopForever(
		indentLines(2, [
			d.print(d.style("✗ Agent not found: %s", "error"), { blankAfter: true, args: [binary] }),
			d.print(`${d.style("Install:", "bold")} %s`, { args: [d.quote(opts.installCmd)] }),
			d.print(d.style('After installing, run "%s" once in a terminal to log in.', "dim"), { args: [binary] }),
			d.print(d.style("Installation and setup are not managed by dev-3.0.", "dim"), { blankAfter: true }),
			d.print(`Press ${d.style("Enter", "bold")} to retry...`),
			d.readLine(),
			d.callFunction("check_and_run"),
		]),
	);
	return [...d.header(), "", ...check, "", ...loop, ""].join("\n");
}

/** Seconds the model-version notice stays on screen before the launch continues
 *  on its own. An unattended launch (a peer agent spawning this one, an
 *  auto-start) must never sit on a keypress forever. */
const MODEL_VERSION_GATE_TIMEOUT_SECONDS = 20;

/**
 * Wrapper shown when the installed agent CLI predates the model the preset
 * pins. It explains the mismatch and then runs the launch anyway.
 *
 * Deliberately a notice and not a block. The probe can still be wrong (a
 * wrapper that reports a version other than what it runs), and the
 * failure this fixes is opacity, not the launch itself: the reporter's pane died
 * on an upstream 400 that named neither dev3 nor an upgrade path (#1667).
 */
export function buildModelVersionGateWrapper(opts: {
	model: string;
	installedVersion: string;
	requiredVersion: string;
	binaryName: string;
	upgradeCmd: string;
	alternativeHint?: string;
	/** The launch this notice precedes, run in place once the notice is read. */
	command: string;
}): string {
	const d = launchDialect();
	const lines = [
		d.print(d.style("✗ %s %s is too old for model %s", "error"), {
			blankBefore: true,
			args: [d.quote(opts.binaryName), d.quote(opts.installedVersion), d.quote(opts.model)],
		}),
		d.print(d.style("That model needs %s or newer. Older versions reach the API and are", "dim"), {
			args: [d.quote(opts.requiredVersion)],
		}),
		d.print(d.style("refused with a 400 that mentions neither dev-3.0 nor this preset.", "dim"), {
			blankAfter: true,
		}),
		d.print(`${d.style("Upgrade:", "bold")} %s`, { args: [d.quote(opts.upgradeCmd)] }),
	];
	if (opts.alternativeHint) {
		lines.push(d.print(d.style("%s", "dim"), { args: [d.quote(opts.alternativeHint)] }));
	}
	lines.push(
		d.print(d.style("Starting anyway in %ss — press any key to start now.", "dim"), {
			blankBefore: true,
			blankAfter: true,
			args: [d.quote(String(MODEL_VERSION_GATE_TIMEOUT_SECONDS))],
		}),
		d.readKey({ timeoutSeconds: MODEL_VERSION_GATE_TIMEOUT_SECONDS }),
		d.execReplacing(opts.command),
	);
	return [...d.header(), "", ...lines, ""].join("\n");
}

/**
 * The setup/startup wrapper: run the project's setup script, then hand the view
 * to the agent wrapper.
 *
 * The tmux flavour puts the agent in a SECOND pane via `tmux split-window -b`
 * (agent on top, setup log below), which only works because the wrapper runs
 * inside a dev3 tmux pane. A native
 * session has one view and no $TMUX, so there the setup script runs first and
 * then EXECs the agent in the same view — never a bare `tmux` shell-out, which
 * outside tmux would target the user's own default socket.
 */
export function buildSetupStartupWrapper(opts: {
	setupPath: string;
	cmdPath: string;
	worktreePath: string;
	shellPath: string;
	nativeBackend: boolean;
	launchMode: "parallel" | "blocking";
	/** Where the fail branch records the setup exit code for the app to read. */
	setupExitPath: string;
	/** The startup exit code distinguishes a failed setup from one still running. Only zero releases the brief. */
	setupSuccessPath?: string;
	/** OpenCode V2 on tmux only: where the split records the exact pane it creates for the agent. */
	setupAgentPanePath?: string;
}): string {
	const d = launchDialect();
	const cmdRunner = d.runScript(opts.cmdPath, { shellPath: opts.shellPath });
	const setupDone = d.print(d.style("✓ Setup done", "success"));
	const recordSetupResult = opts.setupSuccessPath ? [d.writeExitCodeFile("S", opts.setupSuccessPath)] : [];
	// The script runs inside the pane, so bun never sees its exit code. Writing it
	// is the ONLY report: the app watches this path itself (watchSetupFailure) and
	// turns the code into the pane's "start the agent anyway" card. Deliberately
	// not a `dev3` call — the CLI on PATH belongs to whichever instance launched
	// last, and its socket may address a different app entirely.
	const runSetup = [
		d.runScript(opts.setupPath, { shellPath: opts.shellPath }),
		d.captureExitCode("S"),
		...d.branchOnFailure("S", {
			fail: indentLines(2, [
				d.print(d.style("✗ Setup failed (exit %s)", "error"), { args: [d.exitCodeArg("S")] }),
				...recordSetupResult,
				d.writeExitCodeFile("S", opts.setupExitPath),
				d.execReplacing(d.interactiveShellCommand(opts.shellPath)),
			]),
		}),
	];
	if (opts.nativeBackend) {
		return [...d.header(), ...runSetup, setupDone, ...recordSetupResult, d.execReplacing(cmdRunner)].join("\n") + "\n";
	}
	assertPosixLaunchDialect("the tmux setup/startup wrapper");
	// `-b` puts the agent ABOVE the wrapper's own pane, so the setup log sits at
	// the bottom and the agent keeps the top slot it has without a setup script.
	// Explicit `-d`: the server may still run a config without the split alias.
	// `select-pane -U` then hands focus to the agent pane the split just opened. The window now holds
	// two panes dev3 never cut, so it is marked pending: the next pane event re-cuts it as managed.
	const paneCapture = opts.setupAgentPanePath
		? ` -P -F '#{pane_id}' > "${escapeForDoubleQuotes(opts.setupAgentPanePath)}"`
		: "";
	const splitCmd = `tmux split-window -d -v -b${paneCapture} -c "${escapeForDoubleQuotes(opts.worktreePath)}" "${escapeForDoubleQuotes(cmdRunner)}" \\; select-pane -U \\; set-option -w ${TMUX_MAIN_HALF_LAYOUT_OPTION} ${MAIN_HALF_PENDING}`;
	return [
		...d.header(),
		...(opts.launchMode === "parallel" ? [splitCmd] : []),
		...runSetup,
		...(opts.launchMode === "blocking" ? [splitCmd] : []),
		setupDone,
		...recordSetupResult,
		d.print(d.style("Closing in 15s — press any key to close now", "dim")),
		// Wrapper runs under the user's login shell (often zsh), so use a
		// shell-portable read — bash's `read -n 1 -s` crashes zsh.
		d.readKey({ timeoutSeconds: 15 }),
		"exit 0",
	].join("\n") + "\n";
}

/**
 * The re-run wrapper: the setup script alone, in a pane of its own.
 *
 * No `split-window`, no agent exec — a re-run happens when a session already
 * exists, and the whole point is to leave it alone. The failure branch writes the
 * same exit-code file the launch wrapper does, so a second failure raises the
 * notice again through the same watch, and drops into a shell so the user can
 * fix things by hand where the script died.
 */
export function buildSetupRerunScript(opts: {
	setupPath: string;
	shellPath: string;
	setupExitPath: string;
	setupSuccessPath?: string;
}): string {
	const d = launchDialect();
	return [
		...d.header(),
		d.runScript(opts.setupPath, { shellPath: opts.shellPath }),
		d.captureExitCode("S"),
		...d.branchOnFailure("S", {
			fail: indentLines(2, [
				d.print(d.style("✗ Setup failed (exit %s)", "error"), { args: [d.exitCodeArg("S")] }),
				d.writeExitCodeFile("S", opts.setupExitPath),
				d.execReplacing(d.interactiveShellCommand(opts.shellPath)),
			]),
		}),
		...(opts.setupSuccessPath ? [d.writeExitCodeFile("S", opts.setupSuccessPath)] : []),
		d.print(d.style("✓ Setup done", "success")),
		d.print(d.style("Closing in 15s — press any key to close now", "dim")),
		d.readKey({ timeoutSeconds: 15 }),
		"exit 0",
	].join("\n") + "\n";
}

const FALLBACK_BIN_PATHS = [
	"/opt/homebrew/bin",
	"/usr/local/bin",
	"/opt/homebrew/sbin",
	"/usr/local/sbin",
	...(process.env.HOME ? [`${process.env.HOME}/.local/bin`, `${process.env.HOME}/bin`] : []),
];

/**
 * Known-good tmux kegs vendored via the h0x91b/dev3 Homebrew tap.
 *
 * tmux 3.7 regressed: its client busy-spins at 100% CPU on a congested server
 * socket (imsg flush loop) instead of waiting for writability, which cascades
 * into 10-35s UI freezes when several dev3 instances share one machine. The
 * dev3 cask/formula therefore depend on the keg-only `h0x91b/dev3/tmux@3.6`,
 * and the app prefers that keg over whatever `tmux` happens to be in PATH.
 * A user-configured custom path still wins over these.
 */
export const VENDORED_TMUX_PATHS = [
	"/opt/homebrew/opt/tmux@3.6/bin/tmux",
	"/usr/local/opt/tmux@3.6/bin/tmux",
	"/home/linuxbrew/.linuxbrew/opt/tmux@3.6/bin/tmux",
];

/**
 * Candidate locations of the tmux we bundle inside macOS artifacts
 * (decisions/2026/07/16/bundle-tmux-macos.md): DMG installs and the in-app updater cannot run brew, so
 * the app ships its own statically-linked tmux 3.6a. Pure so tests can cover
 * the layout math; `realExecDir` is the directory of the REAL on-disk binary
 * (realpath'd — brew symlinks bin/dev3 → libexec/dev3).
 *
 * Layouts:
 *  - app bundle: Contents/MacOS/<bun> → ../Resources/app/tmux/tmux
 *  - CLI tarball / brew libexec: <dir of dev3>/tmux/tmux
 */
export function bundledTmuxCandidates(platform: NodeJS.Platform, realExecDir: string | undefined): string[] {
	if (platform !== "darwin" || !realExecDir) return [];
	return [
		resolve(realExecDir, "..", "Resources", "app", "tmux", "tmux"),
		join(realExecDir, "tmux", "tmux"),
	];
}

function realExecDir(): string | undefined {
	try {
		return dirname(realpathSync(process.execPath));
	} catch {
		return undefined;
	}
}

/**
 * A Codex launch command that starts the binary by its resolved path.
 *
 * Codex reads out-of-workspace instructions through a Seatbelt helper that
 * re-execs its own executable, and it allows the *canonicalized* path as that
 * helper's read root while `sandbox-exec` receives the path Codex was started
 * with. Homebrew starts it through a symlink, so the two disagree and the
 * helper dies with `Operation not permitted` (exit 71) whenever the active
 * permission profile lacks full-disk read — which dev3's own profile
 * deliberately does. Starting the resolved path makes them agree and changes no
 * grant. See
 * `decisions/2026/09/17/codex-workspace-fallback-must-mirror-codex-default.md`.
 *
 * macOS only: Seatbelt is what mismatches. Only a command that begins with the
 * bare binary token is rewritten, so an absolute path or a wrapper the user
 * chose is left exactly as they wrote it, and a path that resolves to itself
 * changes nothing. Any failure returns the command untouched — a launch is
 * never blocked over this.
 */
export function withResolvedCodexBinary(command: string, binaryName: string, binaryPath: string): string {
	if (process.platform !== "darwin") return command;
	if (command !== binaryName && !command.startsWith(`${binaryName} `)) return command;
	try {
		const resolved = realpathSync(binaryPath);
		if (resolved === binaryPath) return command;
		return `${launchDialect().commandToken(resolved)}${command.slice(binaryName.length)}`;
	} catch {
		return command;
	}
}

/**
 * Full preference-ordered tmux search list (after a user's custom path):
 * bundled (self-contained, always version-pinned) → Homebrew tmux@3.6 keg →
 * then resolveBinaryPath falls through to PATH and the fallback bin dirs.
 */
export function tmuxSearchPaths(): string[] {
	return [...bundledTmuxCandidates(process.platform, realExecDir()), ...VENDORED_TMUX_PATHS];
}

export function binaryCandidatesOnPath(binaryName: string, path = process.env.PATH ?? ""): string[] {
	const directories = path
		.split(delimiter)
		.map((directory) => directory.trim().replace(/^"|"$/g, ""))
		.filter(Boolean);
	return Array.from(new Set(directories.map((directory) => join(directory, binaryName))));
}

export function resolveBinaryPath(
	binaryName: string,
	customPath?: string,
	vendoredPaths?: string[],
): { resolvedPath?: string; customPathError: boolean } {
	let resolvedPath: string | undefined;
	let customPathError = false;

	if (customPath) {
		if (isExecutableFile(customPath)) {
			resolvedPath = customPath;
		} else {
			customPathError = true;
		}
	}

	if (!resolvedPath && vendoredPaths) {
		resolvedPath = vendoredPaths.find(isExecutableFile);
	}

	if (!resolvedPath) {
		const pathCandidate = whichSync(binaryName) ?? undefined;
		resolvedPath = pathCandidate && isExecutableFile(pathCandidate) ? pathCandidate : undefined;
	}

	if (!resolvedPath) {
		for (const dir of FALLBACK_BIN_PATHS) {
			const candidate = `${dir}/${binaryName}`;
			if (isExecutableFile(candidate)) {
				resolvedPath = candidate;
				if (!process.env.PATH?.split(delimiter).includes(dir)) {
					process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
				}
				break;
			}
		}
	}

	return { resolvedPath, customPathError };
}

/** Git as `resolveBinaryPath` finds it, except that Apple's placeholder gives way to a real one outside PATH. */
export function resolveGitPath(customPath?: string): { resolvedPath?: string; customPathError: boolean } {
	const found = resolveBinaryPath("git", customPath);
	if (!found.resolvedPath || !isApplePlaceholder(found.resolvedPath)) return found;
	const dir = FALLBACK_BIN_PATHS.find((candidate) => isExecutableFile(`${candidate}/git`) && !isApplePlaceholder(`${candidate}/git`));
	if (dir) process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
	return { ...found, resolvedPath: dir && `${dir}/git` };
}

let pushMessageRaw: ((name: string, payload: any) => void) | null = null;
let pushMessage: ((name: string, payload: any) => void) | null = null;

export function setPushMessage(fn: (name: string, payload: any) => void): void {
	pushMessageRaw = fn;
	pushMessage = (name, payload) => {
		// The push seam of the own-harness filter: a hidden harness task leaves no trace in any window, browser or peer.
		if (pushNamesHiddenHarnessTask(payload)) return;
		traceBlocking(`push ${name}`, () => fn(name, payload));
		if (name === "taskUpdated" || name === "projectUpdated" || name === "projectAdded" || name === "taskRemoved" || name === "spacesUpdated" || name === "agentMessageLogChanged") {
			const params: Record<string, string> = { event: name };
			if (payload.projectId) params.projectId = payload.projectId;
			if (payload.project?.id) params.projectId = payload.project.id;
			if (payload.task?.id) params.taskId = payload.task.id;
			if (payload.taskId) params.taskId = payload.taskId;
			broadcastToOtherInstances(name, params);
		}
	};
}

export function getPushMessage(): ((name: string, payload: any) => void) | null {
	return pushMessage;
}

export function getPushMessageLocal(): ((name: string, payload: any) => void) | null {
	return pushMessageRaw;
}

export function isActive(status: TaskStatus): boolean {
	return ACTIVE_STATUSES.includes(status);
}

/**
 * Defaults every agent launch starts from — spread FIRST in each env assembly
 * so both Project Settings / .dev3 env and per-agent-config env override them.
 *
 * FORCE_HYPERLINK: agents gate OSC 8 hyperlink emission on supports-hyperlinks
 * heuristics that recognize neither tmux nor the native backend; ghostty-web
 * renders OSC 8 clickable, so opt them in. supports-hyperlinks honors the
 * variable above every TTY check, so piped/captured output of the launched
 * process tree carries OSC 8 too (see the decision record).
 */
export const AGENT_ENV_DEFAULTS: Record<string, string> = { FORCE_HYPERLINK: "1" };

export function buildAgentEnv(extraEnv: Record<string, string>, taskId: string): Record<string, string> {
	const dev3Bin = `${DEV3_HOME}/bin`;
	const currentPath = process.env.PATH || "";
	// `delimiter`, not ":" — Windows separates PATH entries with ";", and one wrong
	// separator makes the whole variable unparsable for the agent we just launched.
	const pathWithDev3 = currentPath.includes(dev3Bin) ? currentPath : `${dev3Bin}${delimiter}${currentPath}`;
	// The kill guard must come before the system pkill and killall; Windows has neither.
	const path = process.platform === "win32" || pathWithDev3.startsWith(`${AGENT_BIN_DIR}${delimiter}`) ? pathWithDev3 : `${AGENT_BIN_DIR}${delimiter}${pathWithDev3}`;
	return { ...extraEnv, DEV3_TASK_ID: taskId, PATH: path };
}

/**
 * Workspace env vars injected into every project hook (setup script, dev
 * script, cleanup script) and into agent sessions.
 *
 * `DEV3_PROJECT_PATH` is the load-bearing one for git-ignored hooks: a
 * `.dev3/config.local.json` lives only at the project root (a fresh worktree
 * checkout has no copy), so any script it references must be resolved from
 * the root — `"bash \"$DEV3_PROJECT_PATH/.dev3/setup.sh\""` — while the cwd
 * stays the worktree. This mirrors the Superset workspace-hook contract
 * (SUPERSET_ROOT_PATH / SUPERSET_WORKSPACE_NAME / SUPERSET_WORKSPACE_PATH),
 * which lets tooling such as the b44 CLI target both runners with the same
 * per-worktree setup/teardown scripts.
 *
 * `branchName` wins over `task.branchName` because at first launch the task
 * record is persisted only after the PTY starts — callers that just created
 * the worktree pass the fresh branch name explicitly.
 */
export function buildTaskLifecycleEnv(
	project: Project,
	task: Task,
	worktreePath: string,
	branchName?: string | null,
): Record<string, string> {
	return {
		DEV3_PROJECT_PATH: project.path,
		DEV3_PROJECT_NAME: project.name,
		DEV3_TASK_ID: task.id,
		// The human task number (`1383`, `1383-1`). Also the ONLY task-identifying
		// value allowed into a native host's world-visible process name (seq 1383).
		DEV3_TASK_SEQ: taskSeqLabel(task),
		DEV3_TASK_TITLE: task.title,
		DEV3_WORKTREE_PATH: worktreePath,
		DEV3_BRANCH_NAME: branchName ?? task.branchName ?? "",
	};
}

/** The keys of {@link buildTaskLifecycleEnv} that name a task rather than its project. */
export const TASK_SCOPED_ENV_KEYS = [
	"DEV3_TASK_ID",
	"DEV3_TASK_SEQ",
	"DEV3_TASK_TITLE",
	"DEV3_WORKTREE_PATH",
	"DEV3_BRANCH_NAME",
] as const;

/**
 * Env for a project's Repo terminal: its own project identity, and every
 * task-scoped key actively removed. The shared tmux server's global env can
 * still carry some task's identity, and a pane inherits whatever is not set
 * or removed here — the prompt badge and `dev3` CLI routing both read it.
 */
export function buildProjectTerminalEnv(project: Project, repoEnv: Record<string, string>): Record<string, string> {
	const env: Record<string, string> = { ...repoEnv };
	for (const key of TASK_SCOPED_ENV_KEYS) env[key] = ENV_UNSET;
	env.DEV3_PROJECT_PATH = project.path;
	env.DEV3_PROJECT_NAME = project.name;
	return env;
}

export function extractConfigFromParams(params: Record<string, any>): Record<string, any> {
	const config: Record<string, any> = {};
	for (const key of DEV3_REPO_CONFIG_KEYS) {
		const val = params[key];
		if (val !== undefined) {
			config[key] = val;
		}
	}
	return config;
}

