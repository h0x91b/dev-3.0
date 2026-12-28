/**
 * TmuxClient — the ONE place that builds tmux argv, spawns the tmux binary,
 * and parses its output. Every used subcommand is a typed method; format
 * strings live in ./formats, session names in ./session-names, binary/shim
 * selection in ./binary. There is deliberately NO public "run raw args"
 * escape hatch: a new tmux command means a new method plus its test.
 *
 * All production code imports the `tmux` singleton below; tests either mock
 * this module (handler tests) or construct a TmuxClient with an injected
 * fake spawn (client tests).
 *
 * HARD RULE (AGENTS.md): never spawn `tmux` directly anywhere else in the
 * codebase — a bare PATH `tmux` may be a different version than the one the
 * app committed to, and mixed client/server versions break every command
 * (v1.29.1 ELOOP incident, decision 105).
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { spawn as defaultSpawn } from "../spawn";
import {
	clearTmuxServerVersionMismatch,
	dereferenceTmuxShim,
	getTmuxBinary,
	getTmuxServerVersionMismatch,
	probeTmuxVersion,
	readTmuxServerVersion,
	selectTmuxBinary,
	tmuxVersionMismatch,
} from "./binary";
import { type BoundedOutcome, type BoundedRunResult, type SpawnBounds, runBounded, runBoundedRead } from "./bounded-spawn";
import type { TmuxCustomLayout } from "../../shared/main-half-layout";
import type { TmuxServerVersionSkew } from "../../shared/types";
import { DEFAULT_TMUX_SOCKET } from "./constants";
import { withoutLaunchTaskWiring } from "../pane-launch-env";
import { activeTmuxConfigPath, tmuxClientCwd } from "./config";
import { ensureLaunchdServer } from "./launchd-server";
import { TmuxError, TmuxSpawnError, TmuxTimeoutError } from "./errors";
import type { TmuxFormat } from "./formats";
import { PANE_ID_FORMAT, PANE_SIGHTING_FORMAT } from "./formats";
import { removeTmuxSocketFile } from "./socket-files";

type SpawnFn = typeof defaultSpawn;
type SpawnedProcess = ReturnType<SpawnFn>;

export interface TmuxClientOptions {
	/** Spawn implementation — defaults to the PATH-patched project wrapper. */
	spawn?: SpawnFn;
	/** Existence probe for pane working directories — defaults to `existsSync`. */
	cwdExists?: (path: string) => boolean;
	/** Default tmux socket for calls that don't pass one. */
	socket?: string;
	/** Pre-start hook for server-starting commands — defaults to the macOS launchd start. */
	ensureServer?: typeof ensureLaunchdServer;
}

interface SocketOpt {
	socket?: string;
}

/**
 * Process env of an attached tmux client. The packaged app has no TERM, and a
 * client without one exits at once. No session env goes here: the client that
 * starts the server makes its env the server-global one every session inherits.
 */
function attachedClientEnv(): Record<string, string> {
	return {
		TERM: "xterm-256color",
		// macOS .app bundles have no LANG; without it tmux turns non-ASCII into "_".
		LANG: process.env.LANG || "en_US.UTF-8",
		HOME: process.env.HOME || "/",
	};
}

/** Options common to fire-and-forget commands. */
interface CommandOpts extends SocketOpt {
	/** Swallow a non-zero tmux exit (TmuxError) — launch failures still throw. */
	bestEffort?: boolean;
}

export type SplitOrientation = "vertical" | "horizontal";

export type TmuxLayoutName =
	| "tiled"
	| "even-horizontal"
	| "even-vertical"
	| "main-horizontal"
	| "main-vertical";

/** What the server can be observed to hold for one pane, right now. */
export type TmuxPaneSighting =
	| { kind: "present"; sessionName: string; serverToken: string }
	/** Listed but its process is gone — `remain-on-exit` keeps the pane addressable. */
	| { kind: "dead"; sessionName: string; serverToken: string }
	| { kind: "absent" }
	/** tmux could not answer, so nothing about the pane was established. */
	| { kind: "unusable"; detail: string };

/** Printed by a guarded send if and only if the guard held and the keys went out. */
const GUARDED_SEND_MARKER = "dev3-pane-input-sent";
const GUARDED_SEND_IN_MODE_MARKER = "dev3-pane-input-in-mode:";
const GUARDED_SEND_NO_FLAG_MARKER = "dev3-pane-input-no-flag:";
/** The server option holding this server's generation token, for its whole lifetime. */
const SERVER_TOKEN_OPTION = "@dev3_server_token";
/** Bound for the token command: a wedged server must not hold a session's setup open. */
const SERVER_TOKEN_TIMEOUT_MS = 3_000;

/**
 * Every tmux command here is non-interactive and answers in milliseconds on a
 * healthy server. Unbounded, they do not merely hang their caller — they PILE
 * UP: a field incident collected 1323 spinning `capture-pane` clients in five
 * minutes (~250/min from the pane pollers), which saturated the machine, drove
 * the server's own response time from 4ms to 55s, and froze the app. Reaping a
 * straggler costs one missed pane refresh; the poller just tries again.
 * Callers needing a tighter or looser bound pass their own.
 * See decisions/2026/08/16/bound-every-tmux-spawn.md.
 */
const DEFAULT_RUN_TIMEOUT_MS = 10_000;

type RunResult = BoundedRunResult;

const READ_COMMANDS = new Set(["has-session", "list-sessions", "list-windows", "list-panes", "list-clients", "show-options", "show-hooks", "show-environment"]);

/** Reads change nothing on the server, so they may start in a thread. A chain can hold anything and never counts. */
function onlyReads(args: string[]): boolean {
	if (args.some((arg) => arg.endsWith(";"))) return false;
	return READ_COMMANDS.has(args[0]!) || ((args[0] === "display-message" || args[0] === "capture-pane") && args.includes("-p"));
}

/**
 * tmux given `-c <dir that does not exist>` exits 0 and starts the pane in
 * `$HOME`. Every task launcher checks its worktree first; this is the backstop
 * for a launcher that forgot. Format strings (`#{pane_current_path}`) pass.
 */
export class TmuxMissingCwdError extends Error {
	constructor(readonly cwd: string) {
		super(`Refusing to start a tmux pane in a directory that does not exist: ${cwd}`);
		this.name = "TmuxMissingCwdError";
	}
}

export class TmuxClient {
	private readonly spawnFn: SpawnFn;
	private readonly cwdExists: (path: string) => boolean;
	private readonly ensureServer: typeof ensureLaunchdServer;
	readonly defaultSocket: string;

	constructor(opts: TmuxClientOptions = {}) {
		this.spawnFn = opts.spawn ?? defaultSpawn;
		this.cwdExists = opts.cwdExists ?? existsSync;
		this.ensureServer = opts.ensureServer ?? ensureLaunchdServer;
		this.defaultSocket = opts.socket ?? DEFAULT_TMUX_SOCKET;
	}

	private assertPaneCwd(cwd: string | undefined): void {
		if (!cwd || cwd.includes("#{")) return;
		if (!this.cwdExists(cwd)) throw new TmuxMissingCwdError(cwd);
	}

	// ── Binary surface (delegates to ./binary — the only path to it) ──

	/**
	 * Resolved tmux binary path. For embedding into shell scripts that must
	 * talk to the same server (a PATH tmux of a different version cannot).
	 * Never use this to spawn tmux yourself — add a client method instead.
	 */
	binaryPath(): string {
		return getTmuxBinary();
	}

	/** Commit to a tmux binary for this app session (see ./binary). */
	selectBinary(preferred: string, fallbackCandidates: string[] = []): Promise<string | undefined> {
		return selectTmuxBinary(preferred, fallbackCandidates);
	}

	/** `tmux -V` probe — the version string, or undefined when not a tmux. */
	probeVersion(binary: string): Promise<string | undefined> {
		return probeTmuxVersion(binary);
	}

	/** Resolve a candidate path that may be the dev3 PATH shim (see ./binary). */
	dereferenceShim(binaryPath: string): string | undefined {
		return dereferenceTmuxShim(binaryPath);
	}

	/**
	 * The live server's tmux version against the binary dev3 drives it with now; null when they match
	 * or either cannot be read. Only a version change needs "Restart terminals": a replaced or deleted
	 * file never does. See decisions/2026/12/18/restart-terminals-only-on-tmux-version-change.md.
	 */
	async serverVersionSkew(opts?: SocketOpt): Promise<TmuxServerVersionSkew | null> {
		const binary = getTmuxBinary();
		const [server, client] = await Promise.all([
			readTmuxServerVersion(binary, opts?.socket ?? this.defaultSocket),
			probeTmuxVersion(binary),
		]);
		return tmuxVersionMismatch(server, client);
	}

	/** Version skew detected against the live server, when no compatible client was found. */
	serverVersionMismatch(): { clientVersion: string; serverVersion: string } | null {
		return getTmuxServerVersionMismatch();
	}

	// ── Core runner (private — no raw-args escape hatch) ──────────────

	private argv(socket: string | undefined, args: string[]): string[] {
		return [getTmuxBinary(), "-L", socket ?? this.defaultSocket, ...args];
	}

	private async run(socket: string | undefined, args: string[], bounds?: SpawnBounds): Promise<RunResult> {
		const argv = this.argv(socket, args);
		const start = (): SpawnedProcess => this.spawnFn(argv, { stdout: "pipe", stderr: "pipe" });
		const timeoutMs = bounds?.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
		let outcome: BoundedOutcome;
		try {
			outcome = this.spawnFn === defaultSpawn && onlyReads(args)
				? await runBoundedRead(argv, {}, { ...bounds, timeoutMs }, start)
				: await runBounded(start(), { ...bounds, timeoutMs });
		} catch (err) {
			throw new TmuxSpawnError(getTmuxBinary(), err);
		}
		if (outcome.kind === "done") return outcome.value;
		throw new TmuxTimeoutError(args, timeoutMs, outcome.confirmed);
	}

	private async runChecked(socket: string | undefined, args: string[]): Promise<RunResult> {
		const result = await this.run(socket, args);
		if (result.exitCode !== 0) throw new TmuxError(args, result.exitCode, result.stderr);
		return result;
	}

	private async runCommand(socket: string | undefined, args: string[], opts?: CommandOpts): Promise<void> {
		if (opts?.bestEffort) {
			try {
				await this.runChecked(socket, args);
			} catch (err) {
				if (!(err instanceof TmuxError)) throw err;
			}
			return;
		}
		await this.runChecked(socket, args);
	}

	/**
	 * Give a server-starting command a launchd-owned server to connect to (macOS,
	 * bundled tmux only). `env` is what the client would have handed a server it
	 * started itself, so panes see the same global environment either way.
	 */
	private startServerIfMissing(socket: string | undefined, configFile: string, env: Record<string, string | undefined>): void {
		this.ensureServer({
			binary: getTmuxBinary(),
			socket: socket ?? this.defaultSocket,
			configFile,
			cwd: tmuxClientCwd(),
			env: withoutLaunchTaskWiring(env),
		});
	}

	// ── Sessions ───────────────────────────────────────────────────────

	/** `has-session -t` — true when the session exists on the socket. */
	async hasSession(session: string, opts?: SocketOpt): Promise<boolean> {
		return (await this.run(opts?.socket, ["has-session", "-t", session])).exitCode === 0;
	}

	/** `kill-session -t`. */
	killSession(session: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["kill-session", "-t", session], opts);
	}

	/**
	 * `kill-server`, then unlink the socket file it leaves behind. tmux never
	 * removes that file itself, so whoever mints a socket name has to — this is
	 * the one call that does both. Always best-effort: there may be no server.
	 */
	async killServer(opts?: SocketOpt): Promise<void> {
		const socket = opts?.socket ?? this.defaultSocket;
		await this.run(socket, ["kill-server"]).catch(() => undefined);
		removeTmuxSocketFile(socket);
	}

	/**
	 * `kill-server` that reports failure, for a restart the user asked for. No
	 * server counts as stopped. A refused or timed-out kill throws and leaves the
	 * socket file alone, since a server that survived may still own it.
	 */
	async stopServer(opts?: SocketOpt): Promise<void> {
		const socket = opts?.socket ?? this.defaultSocket;
		const result = await this.run(socket, ["kill-server"]);
		if (result.exitCode !== 0 && !/no server running|error connecting|No such file or directory/i.test(result.stderr)) {
			throw new TmuxError(["kill-server"], result.exitCode, result.stderr);
		}
		removeTmuxSocketFile(socket);
		if (socket === DEFAULT_TMUX_SOCKET) clearTmuxServerVersionMismatch();
	}

	/** `list-sessions -F` parsed through a typed format declaration. */
	async listSessions<T>(format: TmuxFormat<T>, opts?: SocketOpt): Promise<T[]> {
		const { stdout } = await this.runChecked(opts?.socket, ["list-sessions", "-F", format.formatString]);
		return format.parse(stdout);
	}

	/**
	 * `new-session -d` — start a DETACHED session running `command`.
	 * Env vars ride on `-e` so they land in session-environment atomically.
	 * Returns captured stderr: tmux prints warnings there even on success.
	 */
	async newSessionDetached(opts: {
		sessionName: string;
		/** Pane working directory (`-c`) — REQUIRED; the client process itself
		 *  always starts from tmuxClientCwd() (decision 103). */
		cwd: string;
		env?: Record<string, string>;
		command?: string;
		/**
		 * Shell command to tee the new pane's output into, chained onto the SAME
		 * tmux invocation. It has to be one invocation: a `pipe-pane` sent as a
		 * second command attaches milliseconds too late and loses the pane's first
		 * lines — measured at 4 runs out of 5 — which is exactly the output that
		 * says why a dev server died on startup.
		 */
		pipeTo?: string;
	} & SocketOpt): Promise<{ stderr: string }> {
		// `-f` on every server-starting command: without it tmux falls back to
		// /etc/tmux.conf + ~/.tmux.conf and the user's personal settings leak
		// into the dev3 server (decisions/2026/08/02/isolate-tmux-config.md).
		this.assertPaneCwd(opts.cwd);
		const configFile = activeTmuxConfigPath();
		this.startServerIfMissing(opts.socket, configFile, process.env);
		const args = ["-f", configFile, "new-session", "-d"];
		for (const [key, value] of Object.entries(opts.env ?? {})) {
			args.push("-e", `${key}=${value}`);
		}
		args.push("-s", opts.sessionName, "-c", opts.cwd);
		if (opts.command) args.push(opts.command);
		if (opts.pipeTo) args.push(";", "pipe-pane", "-o", "-t", opts.sessionName, opts.pipeTo);
		let proc: SpawnedProcess;
		try {
			proc = this.spawnFn(this.argv(opts.socket, args), {
				stdout: "pipe",
				stderr: "pipe",
				// Without launchd this command starts the server, which keeps this env.
				env: withoutLaunchTaskWiring(process.env),
				// A tmux server started by this client keeps the client cwd forever —
				// it must never be a mortal task worktree (decision 103).
				cwd: tmuxClientCwd(),
			});
		} catch (err) {
			throw new TmuxSpawnError(getTmuxBinary(), err);
		}
		const [stderr, exitCode] = await Promise.all([
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (exitCode !== 0) throw new TmuxError(args, exitCode, stderr);
		return { stderr };
	}

	/**
	 * Spawn an ATTACHED tmux client on a Bun PTY (`new-session`, optionally
	 * `-A` to attach when the session already exists). This is the interactive
	 * path behind every task/project terminal and the cleanup-script session.
	 * Returns the raw child process — the caller owns its lifecycle.
	 * Launch-time failures throw TmuxSpawnError (decision 123).
	 */
	spawnAttachedSession(opts: {
		sessionName: string;
		/** Themed config file passed via `-f` (only applies to a fresh server). */
		configFile: string;
		/** Pane working directory (`-c`); client cwd is pinned to tmuxClientCwd(). */
		cwd: string;
		/** `-A`: attach if the session already exists instead of failing. */
		attachIfExists?: boolean;
		/** Session env vars passed via `-e KEY=VAL` flags. */
		envFlags?: Record<string, string>;
		command?: string;
		terminal: { cols: number; rows: number; data: (terminal: unknown, data: string | Uint8Array) => void };
	} & SocketOpt): SpawnedProcess {
		this.assertPaneCwd(opts.cwd);
		const clientEnv = attachedClientEnv();
		this.startServerIfMissing(opts.socket, opts.configFile, { ...process.env, ...clientEnv });
		const args = ["-f", opts.configFile, "new-session"];
		if (opts.attachIfExists) args.push("-A");
		args.push("-c", opts.cwd);
		for (const [key, value] of Object.entries(opts.envFlags ?? {})) {
			args.push("-e", `${key}=${value}`);
		}
		args.push("-s", opts.sessionName);
		if (opts.command) args.push(opts.command);
		const argv = [getTmuxBinary(), "-L", opts.socket ?? this.defaultSocket, ...args];
		try {
			return this.spawnFn(argv, {
				terminal: opts.terminal,
				env: withoutLaunchTaskWiring(clientEnv),
				cwd: tmuxClientCwd(),
			});
		} catch (err) {
			throw new TmuxSpawnError(getTmuxBinary(), err);
		}
	}

	// ── Panes & windows ────────────────────────────────────────────────

	/**
	 * `list-panes` parsed through a typed format declaration.
	 * scope "window" (default) = current window of `target`;
	 * "session" = every window of `target` (`-s`); "server" = all sessions (`-a`).
	 */
	async listPanes<T>(format: TmuxFormat<T>, opts: {
		target?: string;
		scope?: "window" | "session" | "server";
	} & SocketOpt): Promise<T[]> {
		const args = ["list-panes"];
		if (opts.scope === "server") {
			args.push("-a");
		} else {
			if (opts.scope === "session") args.push("-s");
			if (!opts.target) throw new Error("tmux list-panes: target is required unless scope is \"server\"");
			args.push("-t", opts.target);
		}
		args.push("-F", format.formatString);
		const { stdout } = await this.runChecked(opts.socket, args);
		return format.parse(stdout);
	}

	/** `list-windows -t` parsed through a typed format declaration. */
	async listWindows<T>(format: TmuxFormat<T>, opts: { target: string } & SocketOpt): Promise<T[]> {
		const { stdout } = await this.runChecked(opts.socket, ["list-windows", "-t", opts.target, "-F", format.formatString]);
		return format.parse(stdout);
	}

	/** `display-message -p -t` — one formatted line about the active pane/window. */
	async displayMessage<T>(format: TmuxFormat<T>, opts: { target: string } & SocketOpt): Promise<T | null> {
		const { stdout } = await this.runChecked(opts.socket, ["display-message", "-p", "-t", opts.target, format.formatString]);
		return format.parse(stdout)[0] ?? null;
	}

	/** The active pane id (`%N`) of a session, or null when unavailable. */
	async activePaneId(target: string, opts?: SocketOpt): Promise<string | null> {
		const row = await this.displayMessage(PANE_ID_FORMAT, { target, socket: opts?.socket });
		return row?.paneId || null;
	}

	/**
	 * `split-window` — returns the new pane id when `printPaneId` is set, plus
	 * captured stderr (some callers log it even on success). Always `-d`: a split
	 * never takes focus on its own; `focus` is for an explicit user action and
	 * selects the pane it just created.
	 */
	async splitWindow(opts: {
		target: string;
		/** tmux `-v` splits vertically (new pane BELOW), `-h` horizontally (RIGHT). */
		orientation: SplitOrientation;
		/** `-b`: place the new pane before (above/left of) the target. */
		before?: boolean;
		/** `-f`: the new pane spans the full window height (horizontal) or width (vertical). */
		full?: boolean;
		/** `-l`: size of the new pane, e.g. "40%" or "20". */
		size?: string;
		/** `-P -F #{pane_id}`: print the new pane id. */
		printPaneId?: boolean;
		/** `-e KEY=VAL` session-env entries visible to the new pane. */
		env?: Record<string, string>;
		/** Select the new pane after the split (explicit user actions only). */
		focus?: boolean;
		/** `-c`: working directory (may be a tmux format like PANE_CWD_FORMAT). */
		cwd?: string;
		command?: string;
	} & SocketOpt): Promise<{ paneId: string | null; stderr: string }> {
		this.assertPaneCwd(opts.cwd);
		const args = ["split-window", "-d", opts.orientation === "vertical" ? "-v" : "-h"];
		if (opts.before) args.push("-b");
		if (opts.full) args.push("-f");
		if (opts.size) args.push("-l", opts.size);
		if (opts.printPaneId || opts.focus) args.push("-P", "-F", PANE_ID_FORMAT.formatString);
		for (const [key, value] of Object.entries(opts.env ?? {})) {
			args.push("-e", `${key}=${value}`);
		}
		args.push("-t", opts.target);
		if (opts.cwd) args.push("-c", opts.cwd);
		if (opts.command) args.push(opts.command);
		const { stdout, stderr } = await this.runChecked(opts.socket, args);
		const paneId = stdout.trim() || null;
		if (opts.focus && paneId) await this.selectPane(paneId, { socket: opts.socket, bestEffort: true });
		return { paneId, stderr };
	}

	/**
	 * `new-window` — same return contract as splitWindow. dev3's config makes
	 * every new window open in the background; `focus` is for an explicit user
	 * action and selects the window it just created.
	 */
	async newWindow(opts: {
		target: string;
		/** `-n`: window name. */
		name?: string;
		/** `-d`: open it without making it the current window. */
		detached?: boolean;
		printPaneId?: boolean;
		/** `-e KEY=VAL` env entries visible to the new pane. */
		env?: Record<string, string>;
		focus?: boolean;
		cwd?: string;
		command?: string;
	} & SocketOpt): Promise<{ paneId: string | null; stderr: string }> {
		this.assertPaneCwd(opts.cwd);
		const args = ["new-window"];
		if (opts.detached) args.push("-d");
		if (opts.name) args.push("-n", opts.name);
		if (opts.printPaneId || opts.focus) args.push("-P", "-F", PANE_ID_FORMAT.formatString);
		for (const [key, value] of Object.entries(opts.env ?? {})) {
			args.push("-e", `${key}=${value}`);
		}
		args.push("-t", opts.target);
		if (opts.cwd) args.push("-c", opts.cwd);
		if (opts.command) args.push(opts.command);
		const { stdout, stderr } = await this.runChecked(opts.socket, args);
		const paneId = stdout.trim() || null;
		if (opts.focus && paneId) await this.selectWindow(paneId, { socket: opts.socket, bestEffort: true });
		return { paneId: opts.printPaneId ? paneId : null, stderr };
	}

	/** `kill-pane -t`. */
	killPane(paneId: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["kill-pane", "-t", paneId], opts);
	}

	/** `kill-window -t` — target a window id (`@N`); indexes renumber under you. */
	killWindow(windowId: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["kill-window", "-t", windowId], opts);
	}

	/**
	 * `capture-pane -p` — pane contents. `escapes` preserves colors/attrs (`-e`);
	 * startLine/endLine map to `-S`/`-E`.
	 */
	async capturePane(opts: {
		target: string;
		escapes?: boolean;
		/** `-J`: join wrapped lines back into the line that was printed. */
		joinWrapped?: boolean;
		startLine?: number;
		endLine?: number;
	} & SocketOpt): Promise<string> {
		const args = ["capture-pane", "-p"];
		if (opts.escapes) args.push("-e");
		if (opts.joinWrapped) args.push("-J");
		args.push("-t", opts.target);
		if (opts.startLine !== undefined) args.push("-S", String(opts.startLine));
		if (opts.endLine !== undefined) args.push("-E", String(opts.endLine));
		return (await this.runChecked(opts.socket, args)).stdout;
	}

	/**
	 * ONE contiguous point-in-time capture: the pane's facts and its rows from a
	 * single server turn, by chaining `display-message` and `capture-pane` in one
	 * invocation. Two separate calls let output land between them, which can
	 * duplicate or drop a row while the result still claims to be one moment.
	 *
	 * The caller splits the rows using `historySize` from the SAME turn, counting
	 * from the front — `capture-pane` trims trailing blank rows, so counting the
	 * viewport from the end would silently eat history on a partly-blank screen.
	 */
	async capturePaneWithFacts<T>(
		format: TmuxFormat<T>,
		opts: { target: string; startLine?: number } & SocketOpt,
	): Promise<{ facts: T; rows: string[] } | null> {
		const args = [
			"display-message",
			"-p",
			"-t",
			opts.target,
			"-F",
			format.formatString,
			";",
			"capture-pane",
			"-p",
			"-t",
			opts.target,
		];
		if (opts.startLine !== undefined) args.push("-S", String(opts.startLine), "-E", "-");
		const { stdout } = await this.runChecked(opts.socket, args);
		const newline = stdout.indexOf("\n");
		if (newline < 0) return null;
		const facts = format.parseLine(stdout.slice(0, newline));
		if (facts === null) return null;
		const body = stdout.slice(newline + 1).replace(/\n$/, "");
		return { facts, rows: body === "" ? [] : body.split("\n") };
	}

	// ── Selection, layout, input ───────────────────────────────────────

	/** `select-pane -t` — also sets the pane title when `title` is given (`-T`). */
	selectPane(target: string, opts?: CommandOpts & { title?: string }): Promise<void> {
		const args = ["select-pane", "-t", target];
		if (opts?.title !== undefined) args.push("-T", opts.title);
		return this.runCommand(opts?.socket, args, opts);
	}

	/** `select-window -t`. */
	selectWindow(target: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["select-window", "-t", target], opts);
	}

	/**
	 * `select-layout -t <target> <layout>`: a preset name or a full layout string. tmux gives a
	 * layout string's cells to panes in pane-index order and ignores the ids inside; focus stays.
	 */
	selectLayout(target: string, layout: TmuxLayoutName | TmuxCustomLayout, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["select-layout", "-t", target, layout], opts);
	}

	/** `next-layout -t`. */
	nextLayout(target: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["next-layout", "-t", target], opts);
	}

	/** `resize-pane -t <pane> [-x W] [-y H]` — set a pane's size in cells. */
	resizePane(paneId: string, size: { width?: number; height?: number }, opts?: CommandOpts): Promise<void> {
		const args = ["resize-pane", "-t", paneId];
		if (size.width !== undefined) args.push("-x", String(size.width));
		if (size.height !== undefined) args.push("-y", String(size.height));
		return this.runCommand(opts?.socket, args, opts);
	}

	/** `resize-pane -Z -t` — toggle zoom on the target's window. */
	toggleZoom(target: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["resize-pane", "-Z", "-t", target], opts);
	}

	/**
	 * `swap-pane -D/-U -t` — trade places with the next/previous pane, exactly what
	 * tmux's own `}` and `{` run. No `-d`, so focus travels with the pane.
	 */
	swapPaneStep(target: string, step: "next" | "prev", opts?: CommandOpts): Promise<void> {
		const flag = step === "next" ? "-D" : "-U";
		return this.runCommand(opts?.socket, ["swap-pane", flag, "-t", target], opts);
	}

	/**
	 * `swap-pane -d -s <source> -t <target>` — trade the two panes' places. Even with `-d`, focus on
	 * `target` lands on `source` (tmux 3.6a), so a caller that cares re-selects the pane afterwards.
	 */
	swapPanes(source: string, target: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["swap-pane", "-d", "-s", source, "-t", target], opts);
	}

	/** `select-pane -L/-R/-U/-D -t` — move focus by direction. */
	selectPaneDirection(target: string, direction: "left" | "right" | "up" | "down", opts?: CommandOpts): Promise<void> {
		const flag = { left: "-L", right: "-R", up: "-U", down: "-D" }[direction];
		return this.runCommand(opts?.socket, ["select-pane", flag, "-t", target], opts);
	}

	/** `resize-pane -L/-R/-U/-D -t <target> <amount>`. */
	resizePaneDirection(target: string, direction: "left" | "right" | "up" | "down", amount: number, opts?: CommandOpts): Promise<void> {
		const flag = { left: "-L", right: "-R", up: "-U", down: "-D" }[direction];
		return this.runCommand(opts?.socket, ["resize-pane", flag, "-t", target, String(amount)], opts);
	}

	/**
	 * `send-keys -t <target> <keys…>` — each entry is one tmux key argument.
	 * `literal` adds `-l` so the entries are sent as raw text (control bytes
	 * included) instead of being looked up as key names.
	 */
	sendKeys(
		target: string,
		keys: readonly string[],
		opts?: CommandOpts & { literal?: boolean },
	): Promise<void> {
		const args = ["send-keys"];
		if (opts?.literal) args.push("-l");
		args.push("-t", target, ...keys);
		return this.runCommand(opts?.socket, args, opts);
	}

	/**
	 * `move-pane -s <source> -t <target>` — move a pane to another window or session.
	 * The pane keeps its `%id` and its process; only its parent changes, which is
	 * exactly why a pane id alone is not an identity.
	 */
	movePane(opts: { source: string; target: string } & CommandOpts): Promise<void> {
		return this.runCommand(opts.socket, ["move-pane", "-s", opts.source, "-t", opts.target], opts);
	}

	/**
	 * OBSERVE whether a pane is on this server, and in which session. Proves absence for a
	 * caller that must tell "gone" from "cannot say"; it is never the write guard, because
	 * the answer is already stale when it returns.
	 */
	async observePane(opts: { pane: string } & SocketOpt): Promise<TmuxPaneSighting> {
		if (!/^%\d+$/.test(opts.pane)) return { kind: "unusable", detail: `unsafe tmux pane id: ${opts.pane}` };
		let rows: { paneId: string; dead: boolean; serverToken: string; sessionName: string }[];
		try {
			rows = await this.listPanes(PANE_SIGHTING_FORMAT, { scope: "server", socket: opts.socket });
		} catch (err) {
			// tmux could not answer, which says nothing about the pane.
			return { kind: "unusable", detail: `listing panes failed: ${String(err)}` };
		}
		const found = rows.find((row) => row.paneId === opts.pane);
		if (!found) return { kind: "absent" };
		if (!found.serverToken) return { kind: "unusable", detail: "this tmux server has no dev3 generation token" };
		// tmux keeps a dead pane listed under `remain-on-exit`; it stays targetable, and
		// send-keys into it is refused while the surrounding command list succeeds.
		if (found.dead) return { kind: "dead", sessionName: found.sessionName, serverToken: found.serverToken };
		return { kind: "present", sessionName: found.sessionName, serverToken: found.serverToken };
	}

	/**
	 * This server's generation token, minted once if it has none: set-if-empty and
	 * read-back ride ONE command list, so two racers agree on whichever won. A restarted
	 * server mints a fresh one, and every observation of a pane carries it.
	 */
	async ensureServerToken(opts: { candidate: string; timeoutMs?: number } & SocketOpt): Promise<string> {
		if (!/^[A-Za-z0-9-]{1,64}$/.test(opts.candidate)) throw new Error(`unsafe tmux server token: ${opts.candidate}`);
		const args = [
			"if-shell",
			"-F",
			`#{==:#{${SERVER_TOKEN_OPTION}},}`,
			`set-option -g ${SERVER_TOKEN_OPTION} ${opts.candidate}`,
			";",
			"display-message",
			"-p",
			`#{${SERVER_TOKEN_OPTION}}`,
		];
		// Bounded like every other command here: a wedged server would otherwise leave this
		// pending forever inside a session's setup step.
		const result = await this.run(opts.socket, args, { timeoutMs: opts.timeoutMs ?? SERVER_TOKEN_TIMEOUT_MS });
		if (result.exitCode !== 0) throw new TmuxError(args, result.exitCode, result.stderr);
		const token = result.stdout.trim();
		if (!token) throw new Error("tmux did not report a server token");
		return token;
	}

	/**
	 * Validate the pane's incarnation and send in ONE command list, so nothing can move
	 * the pane in between. `{ sent: false }` means NOTHING went out — an unknown pane
	 * included (tmux exits 0). `inMode` says the ONLY failed condition was copy mode:
	 * the same pane, still alive, that will take the keys once the user scrolls back.
	 *
	 * Literal text is loaded into a private tmux buffer and pasted with `paste-buffer -p`,
	 * NOT typed with `send-keys`. Typed bytes reach the pane as whatever the kernel hands
	 * the reader — measured: ~1 KB chunks — and an agent CLI's paste heuristic then slices
	 * one message into several independent pastes, of which one can go missing (issue
	 * #1608: heads arriving cut off mid-sentence). `-p` wraps the payload in bracketed
	 * paste ONLY when the running app asked for it (DEC 2004), so the app takes it as one
	 * atomic paste and a plain shell still receives plain text. `set-buffer` also carries
	 * the text through argv instead of hex, so no tmux quoting can go wrong either.
	 *
	 * `-r` because paste-buffer otherwise replaces every LF with CR. An app that did not
	 * ask for DEC 2004 gets no brackets and reads a bare CR as submit, so a multi-line
	 * prompt would submit itself line by line; `-r` keeps the bytes identical to what
	 * `send-keys -H` delivered.
	 */
	async sendKeysGuarded(
		opts: {
			pane: string;
			serverToken: string;
			session: string;
			/** In order: literal text, or key names from the closed neutral table. */
			chunks: readonly ({ literal: string } | { keys: readonly string[] })[];
			/** Kill and reap the command after this long. */
			timeoutMs?: number;
			/** Kill and reap the command when this aborts. */
			signal?: AbortSignal;
			/** Refuse unless this pane-scoped user option is "1" at the moment of the send. */
			requirePaneFlag?: string;
		} & SocketOpt,
	): Promise<{ sent: boolean; inMode: boolean; refusedNoFlag?: true }> {
		if (!/^[A-Za-z0-9_.-]+$/.test(opts.session)) throw new Error(`unsafe tmux session name: ${opts.session}`);
		if (!/^%\d+$/.test(opts.pane)) throw new Error(`unsafe tmux pane id: ${opts.pane}`);
		if (!/^[A-Za-z0-9-]{1,64}$/.test(opts.serverToken)) throw new Error(`unsafe tmux server token: ${opts.serverToken}`);
		if (opts.requirePaneFlag !== undefined && !/^@[a-z0-9_]+$/.test(opts.requirePaneFlag)) {
			throw new Error(`unsafe tmux pane flag: ${opts.requirePaneFlag}`);
		}

		// One buffer per literal chunk, named per send: tmux buffers are server-wide, so a
		// fixed name would let two concurrent messages paste each other's text.
		const buffers: { name: string; literal: string }[] = [];
		const commands = opts.chunks.map((chunk) => {
			if ("literal" in chunk) {
				const name = `dev3-paste-${randomUUID()}`;
				buffers.push({ name, literal: chunk.literal });
				return `paste-buffer -d -p -r -b ${name} -t ${opts.pane}`;
			}
			for (const key of chunk.keys) {
				if (!/^[A-Za-z][A-Za-z-]*$/.test(key)) throw new Error(`unsafe tmux key name: ${key}`);
			}
			return `send-keys -t ${opts.pane} ${chunk.keys.join(" ")}`;
		});
		// Four conditions, all inside the one guard, because each of them is invisible to a
		// preflight: a dead pane stays addressable, and a pane in copy mode routes send-keys
		// through the MODE key table — measured: the marker still prints and the program
		// receives nothing, which would be a false `delivered`.
		const identity = (mode: string) =>
			`#{&&:#{==:#{${SERVER_TOKEN_OPTION}},${opts.serverToken}},` +
			`#{&&:#{==:#{session_name},${opts.session}},` +
			`#{&&:#{==:#{pane_dead},0},#{${mode}:#{pane_in_mode},0}}}}`;
		// Checked in the same server turn as the paste, so the flag cannot change in between.
		const flag = opts.requirePaneFlag ? `#{==:#{${opts.requirePaneFlag}},1}` : undefined;
		const guard = flag ? `#{&&:${identity("==")},${flag}}` : identity("==");
		const elseReport =
			`${GUARDED_SEND_IN_MODE_MARKER}${identity("!=")}` + (flag ? ` ${GUARDED_SEND_NO_FLAG_MARKER}#{!:${flag}}` : "");
		// The else branch tells a scrolled-up pane from a foreign one in the same server
		// turn: it prints 1 only when identity and liveness held and copy mode alone refused.
		const args = [
			"if-shell",
			"-t",
			opts.pane,
			"-F",
			guard,
			[...commands, `display-message -p ${GUARDED_SEND_MARKER}`].join(" ; "),
			`display-message -p -t ${opts.pane} '${elseReport}'`,
		];
		// One send is now several tmux commands, so `timeoutMs` is the budget for ALL of
		// them: spending it whole on each would let one stage run past the deadline its
		// caller computed from the program's own budget.
		const startedAt = Date.now();
		const bounds = () =>
			opts.timeoutMs === undefined
				? { signal: opts.signal }
				: { timeoutMs: Math.max(1, opts.timeoutMs - (Date.now() - startedAt)), signal: opts.signal };
		let pasted = false;
		try {
			// Loading a buffer touches no pane, so it stays outside the guard; the paste that
			// does touch the pane is inside it. `--` because a message may well start with a dash.
			for (const buffer of buffers) {
				const load = ["set-buffer", "-b", buffer.name, "--", buffer.literal];
				const loaded = await this.run(opts.socket, load, bounds());
				if (loaded.exitCode !== 0) throw new TmuxError(load, loaded.exitCode, loaded.stderr);
			}
			const result = await this.run(opts.socket, args, bounds());
			if (result.exitCode !== 0) throw new TmuxError(args, result.exitCode, result.stderr);
			pasted = result.stdout.includes(GUARDED_SEND_MARKER);
			const inMode = !pasted && result.stdout.includes(`${GUARDED_SEND_IN_MODE_MARKER}1`);
			const refusedNoFlag = !pasted && result.stdout.includes(`${GUARDED_SEND_NO_FLAG_MARKER}1`);
			return refusedNoFlag ? { sent: false, inMode, refusedNoFlag } : { sent: pasted, inMode };
		} finally {
			// `-d` dropped every buffer that was actually pasted; a refused guard or a failure
			// leaves one behind, and a message body must not linger in the server's buffer
			// stack. Never awaited: cleanup may not extend a send that is already hanging.
			if (!pasted) {
				for (const buffer of buffers) {
					void this.runCommand(opts.socket, ["delete-buffer", "-b", buffer.name], { bestEffort: true }).catch(
						() => {},
					);
				}
			}
		}
	}

	/**
	 * `resize-window -t <target> -x -y` — set the window geometry explicitly.
	 * tmux switches the window to manual sizing, so this works on a detached
	 * session with no attached client dictating the size.
	 */
	resizeWindow(
		opts: { target: string; cols: number; rows: number } & CommandOpts,
	): Promise<void> {
		const args = ["resize-window", "-t", opts.target, "-x", String(opts.cols), "-y", String(opts.rows)];
		return this.runCommand(opts.socket, args, opts);
	}

	/** `send-keys -X cancel` — leave copy-mode in the target pane. */
	exitCopyMode(target: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["send-keys", "-t", target, "-X", "cancel"], opts);
	}

	// ── Copy-mode search (terminal ⌘F) ─────────────────────────────────

	/** `copy-mode -t` — enter copy-mode in the target pane (no-op when already in it). */
	enterCopyMode(target: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["copy-mode", "-t", target], opts);
	}

	/**
	 * `send-keys -X history-bottom` — move the copy-mode cursor to the end of
	 * history. Re-anchoring here before every search keeps incremental typing
	 * from drifting the match upward call after call.
	 */
	copyModeHistoryBottom(target: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["send-keys", "-t", target, "-X", "history-bottom"], opts);
	}

	/** `send-keys -X search-backward-text <query>` — literal (non-regex) upward search. */
	copyModeSearchBackwardText(target: string, query: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["send-keys", "-t", target, "-X", "search-backward-text", query], opts);
	}

	/**
	 * `send-keys -X search-again|search-reverse` — step the last search.
	 * "older" repeats it upward; "newer" walks back toward the history bottom.
	 */
	copyModeSearchStep(target: string, direction: "older" | "newer", opts?: CommandOpts): Promise<void> {
		const command = direction === "older" ? "search-again" : "search-reverse";
		return this.runCommand(opts?.socket, ["send-keys", "-t", target, "-X", command], opts);
	}

	// ── Options, hooks, environment, config ────────────────────────────

	/** `set-option -t <target> <option> <value>`. */
	setOption(target: string, option: string, value: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-option", "-t", target, option, value], opts);
	}

	/** `set-option -u -t <target> <option>` — drop the target's own value so it inherits again. */
	unsetOption(target: string, option: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-option", "-u", "-t", target, option], opts);
	}

	/** `set-option -w -t <windowId> <option> <value>` — a window-scoped (user) option. */
	setWindowOption(windowId: string, option: string, value: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-option", "-w", "-t", windowId, option, value], opts);
	}

	/** `set-option -w -u -t <windowId> <option>` — drop the window's own value. */
	unsetWindowOption(windowId: string, option: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-option", "-w", "-u", "-t", windowId, option], opts);
	}

	/** `set-option -g <option> <value>` — a server-global (session) option. */
	setGlobalOption(option: string, value: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-option", "-g", option, value], opts);
	}

	/** `set-option -p -t <paneId> <option> <value>` — a pane-scoped (user) option. */
	setPaneOption(paneId: string, option: string, value: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-option", "-p", "-t", paneId, option, value], opts);
	}

	/**
	 * `show-options -v -q -t <target> <option>` — the option's value (trimmed), or
	 * "" when unset (`-q` stays quiet on a missing option, `-v` prints value only).
	 */
	async showOption(target: string, option: string, opts?: SocketOpt): Promise<string> {
		const { stdout } = await this.runChecked(opts?.socket, ["show-options", "-v", "-q", "-t", target, option]);
		return stdout.trim();
	}

	/** `show-hooks [-w] -t <target>` — a session's (or, with `window`, a window's) hooks, one `name[i] command` line each. */
	async showHooks(target: string, opts?: SocketOpt & { window?: boolean }): Promise<string> {
		const { stdout } = await this.runChecked(opts?.socket, ["show-hooks", ...(opts?.window ? ["-w"] : []), "-t", target]);
		return stdout;
	}

	/** `set-hook -t <target> <hook> <command>` — a hook of the target's session (replaces index 0). */
	setSessionHook(target: string, hook: string, command: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-hook", "-t", target, hook, command], opts);
	}

	/** `set-hook -wt <target> <hook> <command>` — window-scoped hook. */
	setWindowHook(target: string, hook: string, command: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-hook", "-wt", target, hook, command], opts);
	}

	/** `set-environment -t <target> <name> <value>` — session environment. */
	setEnvironment(target: string, name: string, value: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-environment", "-t", target, name, value], opts);
	}

	/** `set-environment -r -t <target> <name>` — mark a var as removed so a
	 *  stale server-global value stays hidden from new panes/windows. */
	removeEnvironment(target: string, name: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["set-environment", "-r", "-t", target, name], opts);
	}

	/** `source-file <path>` — re-apply a config on a live server. */
	sourceFile(path: string, opts?: CommandOpts): Promise<void> {
		return this.runCommand(opts?.socket, ["source-file", path], opts);
	}
}

/** The app-wide client. All production call sites import THIS. */
export const tmux = new TmuxClient();
