/**
 * Start the macOS tmux server as a per-user launchd job instead of letting
 * tmux daemonize out of the app.
 *
 * macOS privacy checks (TCC) attribute every pane process to the tmux
 * server's *responsible process*. A daemonized server keeps pointing at the
 * dev3 instance that started it; once that instance quits (restart, update),
 * tccd fails with "Failed to create Attribution Chain" and every task loses
 * ~/Documents, ~/Desktop and Full Disk Access. A launchd job is its own
 * responsible process, and because the binary lives inside dev3.app tccd
 * resolves it to the app's bundle id, so the user's existing grants apply.
 * The job runs a clone of the bundle keyed by the tmux build, so an update that ships the same
 * tmux never changes the file the server runs. See decisions/2026/10/26/tmux-server-as-launchd-job.md
 * and decisions/2026/12/18/tmux-server-runs-from-a-cdhash-keyed-clone.md.
 */
import { createHash } from "node:crypto";
import {
	cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { resolveDev3Home } from "../../shared/dev3-home";
import { TMUX_HOST_KEY, TMUX_MIRROR_DIR } from "../../shared/tmux-server-executable";
import { createLogger } from "../logger";
import { type LsofResult, runLsof } from "../lsof-scan";
import { spawnSync as defaultSpawnSync } from "../spawn";
import { dev3TempPath } from "../temp-paths";
import { tmuxBuildKey } from "./code-identity";
import { tmuxSocketPath } from "./socket-files";

const log = createLogger("tmux");

/** A healthy server answers in milliseconds; a wedged one must not freeze the app. */
const PROBE_TIMEOUT_MS = 3_000;
const READY_TIMEOUT_MS = 2_000;
const READY_POLL_MS = 20;
/** A younger host may be another instance's, built a moment before it starts its server. */
const MIRROR_PRUNE_MIN_AGE_MS = 10 * 60_000;
/** A clone in progress: `.<App>.app.<pid>.<ms>.tmp`, renamed onto `<App>.app` once whole. */
const HOST_CLONE_TEMP = /^\..+\.app\.\d+\.\d+\.tmp$/;
/** The inode-named hardlink mirrors older versions built; pruned like the build-keyed hosts. */
const LEGACY_MIRROR_DIR = /^\d+$/;
/** Pruning is housekeeping: it waits until the first pane has opened. */
const MIRROR_PRUNE_DELAY_MS = 30_000;
/** The scan took 0.15-1.7 s depending on load; it runs async, so a generous bound costs nothing. */
const MIRROR_SCAN_TIMEOUT_MS = 10_000;

type SpawnSyncFn = (cmd: string[], opts?: Record<string, unknown>) => {
	exitCode: number | null;
	stdout?: Uint8Array | Buffer;
	stderr?: Uint8Array | Buffer;
	exitedDueToTimeout?: boolean;
};

export interface LaunchdServerDeps {
	platform: NodeJS.Platform;
	uid: number;
	spawnSync: SpawnSyncFn;
	/** A fresh directory only this user can enter, so the job file cannot be planted or read. */
	makePrivateDir: () => string;
	writeFile: (path: string, contents: string) => void;
	removeDir: (path: string) => void;
	sleep: (ms: number) => void;
	now: () => number;
	signal: (pid: number, signal: NodeJS.Signals) => void;
	/** The app's open-file limits; launchd's own default soft limit is 256. */
	fileLimits: () => { soft: number; hard: number | null } | null;
	/** Resolves the ~/.dev3.0/bin shim to the bundle it points at; null when unresolvable. */
	realpath: (path: string) => string | null;
	pathExists: (path: string) => boolean;
	/** The inode now at `path`; null when it cannot be read. */
	inode: (path: string) => number | null;
	/** Where the bundle hosts live (see `hostBundle`). */
	mirrorRoot: () => string;
	/** The tmux build's key (`tmuxBuildKey`); null when the file cannot be read. */
	buildKey: (path: string) => string | null;
	/** The volume `path` is on; null when it cannot be read. */
	device: (path: string) => number | null;
	/** Clones the `src` tree to a new tree at `dst` (APFS clonefile, so no blocks are copied); throws on any failure. */
	cloneTree: (src: string, dst: string) => void;
	/** rename(2): atomic, and refuses to replace a non-empty directory. */
	rename: (src: string, dst: string) => void;
	pid: number;
	/** Entry names of a directory; empty when it cannot be read. */
	listDir: (path: string) => string[];
	/** Last modification time in ms; null when it cannot be read. */
	mtimeMs: (path: string) => number | null;
	/** Runs `task` later, off the server start path. */
	defer: (task: () => Promise<void>) => void;
	/** A bounded async `lsof args`; null when it failed or timed out. */
	lsof: (args: string[], timeoutMs: number) => Promise<LsofResult | null>;
}

const defaultDeps: LaunchdServerDeps = {
	platform: process.platform,
	uid: process.getuid?.() ?? 0,
	spawnSync: (cmd, opts) => defaultSpawnSync(cmd, opts),
	makePrivateDir: () => mkdtempSync(dev3TempPath("dev3-launchd-")),
	writeFile: (path, contents) => writeFileSync(path, contents, { mode: 0o600, flag: "wx" }),
	removeDir: (path) => rmSync(path, { recursive: true, force: true }),
	sleep: (ms) => Bun.sleepSync(ms),
	now: () => Date.now(),
	signal: (pid, signal) => process.kill(pid, signal),
	fileLimits: () => readFileLimits(defaultSpawnSync),
	realpath: (path) => {
		try {
			return realpathSync(path);
		} catch {
			return null;
		}
	},
	pathExists: (path) => existsSync(path),
	inode: (path) => {
		try {
			return statSync(path).ino;
		} catch {
			return null;
		}
	},
	mirrorRoot: () => join(resolveDev3Home(), TMUX_MIRROR_DIR),
	buildKey: (path) => {
		try {
			return tmuxBuildKey(readFileSync(path));
		} catch {
			return null;
		}
	},
	device: (path) => {
		try {
			return statSync(path).dev;
		} catch {
			return null;
		}
	},
	cloneTree: (src, dst) => {
		mkdirSync(dirname(dst), { recursive: true });
		cpSync(src, dst, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
	},
	rename: (src, dst) => renameSync(src, dst),
	pid: process.pid,
	listDir: (path) => {
		try {
			return readdirSync(path);
		} catch {
			return [];
		}
	},
	mtimeMs: (path) => {
		try {
			return statSync(path).mtimeMs;
		} catch {
			return null;
		}
	},
	defer: (task) => {
		setTimeout(() => void task(), MIRROR_PRUNE_DELAY_MS).unref?.();
	},
	lsof: (args, timeoutMs) => runLsof(args, timeoutMs),
};

/**
 * Only a tmux inside an app bundle gains anything: tccd maps it to that
 * bundle's grants. A Homebrew or PATH tmux would be judged as itself and lose
 * the access it inherits from a live app today.
 */
export function usesLaunchdServer(platform: NodeJS.Platform, binary: string): boolean {
	return platform === "darwin" && binary.includes(".app/Contents/");
}

function readFileLimits(spawnSync: SpawnSyncFn): { soft: number; hard: number | null } | null {
	const result = spawnSync(["/bin/sh", "-c", "ulimit -n; ulimit -Hn"], { stdout: "pipe", stderr: "ignore", timeout: PROBE_TIMEOUT_MS });
	if (result.exitCode !== 0) return null;
	const [soft, hard] = new TextDecoder().decode(result.stdout ?? new Uint8Array()).trim().split(/\s+/).map(Number);
	if (!Number.isInteger(soft) || soft <= 0) return null;
	return { soft, hard: Number.isInteger(hard) && hard > 0 ? hard : null };
}

/**
 * Keyed by the socket's full path, not its name: two instances with different
 * TMUX_TMPDIRs share a name but not a server, and must not boot out each other's job.
 */
export function launchdLabel(socketPath: string): string {
	const hash = createHash("sha256").update(socketPath).digest("hex").slice(0, 8);
	return `dev3.tmux.${basename(socketPath).replace(/[^A-Za-z0-9._-]/g, "_")}.${hash}`;
}

function xmlEscape(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// XML 1.0 cannot carry these at all; a variable holding one is dropped, not mangled.
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;

export function buildLaunchdPlist(opts: {
	label: string;
	binary: string;
	socket: string;
	configFile: string;
	cwd: string;
	env: Record<string, string | undefined>;
	fileLimits?: { soft: number; hard: number | null } | null;
}): string {
	// `-D` keeps the server in the foreground: launchd must own the server
	// process itself, not a client that forks a daemon and exits.
	const args = [opts.binary, "-D", "-L", opts.socket, "-f", opts.configFile];
	const envEntries = Object.entries(opts.env)
		.filter((entry): entry is [string, string] => typeof entry[1] === "string")
		.filter(([key, value]) => !XML_INVALID.test(key) && !XML_INVALID.test(value))
		.map(([key, value]) => `\t\t<key>${xmlEscape(key)}</key><string>${xmlEscape(value)}</string>`);
	return [
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
		`<plist version="1.0">`,
		`<dict>`,
		`\t<key>Label</key><string>${xmlEscape(opts.label)}</string>`,
		`\t<key>ProgramArguments</key>`,
		`\t<array>`,
		...args.map((arg) => `\t\t<string>${xmlEscape(arg)}</string>`),
		`\t</array>`,
		`\t<key>WorkingDirectory</key><string>${xmlEscape(opts.cwd)}</string>`,
		`\t<key>EnvironmentVariables</key>`,
		`\t<dict>`,
		...envEntries,
		`\t</dict>`,
		...fileLimitEntries(opts.fileLimits),
		`\t<key>RunAtLoad</key><true/>`,
		// The default (Standard) lets macOS throttle CPU and I/O like a background daemon.
		`\t<key>ProcessType</key><string>Interactive</string>`,
		`</dict>`,
		`</plist>`,
		``,
	].join("\n");
}

// Panes inherit the server's limits, and tmux never raises them itself.
function fileLimitEntries(limits: { soft: number; hard: number | null } | null | undefined): string[] {
	if (!limits) return [];
	const entries = [`\t<key>SoftResourceLimits</key><dict><key>NumberOfFiles</key><integer>${limits.soft}</integer></dict>`];
	if (limits.hard !== null) {
		entries.push(`\t<key>HardResourceLimits</key><dict><key>NumberOfFiles</key><integer>${limits.hard}</integer></dict>`);
	}
	return entries;
}

type ServerState = "alive" | "absent" | "unknown";

function probeServer(binary: string, socket: string, deps: LaunchdServerDeps): ServerState {
	const result = deps.spawnSync([binary, "-L", socket, "display-message", "-p", ""], {
		stdout: "ignore",
		stderr: "pipe",
		timeout: PROBE_TIMEOUT_MS,
	});
	if (result.exitedDueToTimeout) return "unknown";
	if (result.exitCode === 0) return "alive";
	const stderr = result.stderr ? new TextDecoder().decode(result.stderr) : "";
	return /no server running|error connecting|No such file or directory/i.test(stderr) ? "absent" : "unknown";
}

function launchctl(args: string[], deps: LaunchdServerDeps, stdout: "pipe" | "ignore" = "ignore") {
	return deps.spawnSync(["launchctl", ...args], { stdout, stderr: "pipe", timeout: PROBE_TIMEOUT_MS });
}

/** The pid of the job's running server; null when it is not loaded or not running. */
function runningJobPid(target: string, deps: LaunchdServerDeps): number | null {
	const job = launchctl(["print", target], deps, "pipe");
	if (job.exitCode !== 0) return null;
	const pid = Number(/^\s*pid = (\d+)/m.exec(new TextDecoder().decode(job.stdout ?? new Uint8Array()))?.[1]);
	return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function waitForServer(binary: string, socket: string, deps: LaunchdServerDeps): boolean {
	for (const deadline = deps.now() + READY_TIMEOUT_MS; deps.now() < deadline; deps.sleep(READY_POLL_MS)) {
		if (probeServer(binary, socket, deps) === "alive") return true;
	}
	return false;
}

/** The bundle root and the binary's path inside it: `/A/dev-3.0.app` + `/Contents/Resources/app/tmux/tmux`. */
function splitBundlePath(binary: string): [string, string] {
	const end = binary.indexOf(".app/Contents/") + ".app".length;
	return [binary.slice(0, end), binary.slice(end)];
}

/**
 * The tmux inside a clone of the whole bundle under the data root, keyed by the tmux build
 * (`tmuxBuildKey`), and the key's directory. An update that ships the same tmux finds the host
 * already built and leaves it alone, so the server's file, inode and path never change; tccd
 * credits the clone's signed bundle to the app. Null when it cannot be built (another volume, a
 * read-only data root): the server then runs from the bundle itself.
 */
function hostBundle(binary: string, deps: LaunchdServerDeps): { binary: string; dir: string } | null {
	const key = deps.buildKey(binary);
	if (key === null) return null;
	const [bundle, inside] = splitBundlePath(binary);
	const root = deps.mirrorRoot();
	const dir = join(root, key);
	const app = join(dir, basename(bundle));
	// Instances with the same app name and tmux share this path, and one may already run a server
	// from it: a host that exists is never deleted or rebuilt here, only reused or refused.
	if (deps.pathExists(app)) return reuseHost(app, inside, key, dir, deps);
	// A clone cannot cross volumes, and cpSync would then quietly copy the whole ~370 MB bundle.
	const volume = deps.device(bundle);
	if (volume === null || volume !== deps.device(dirname(root))) return null;
	// The clone is built under a private name and renamed in whole, so `<App>.app` existing means
	// complete, and a concurrent builder's rename fails on the winner's tree instead of replacing it.
	const temp = join(dir, `.${basename(bundle)}.${deps.pid}.${deps.now()}.tmp`);
	try {
		deps.cloneTree(bundle, temp);
		deps.rename(temp, app);
		return { binary: app + inside, dir };
	} catch (err) {
		deps.removeDir(temp);
		const code = (err as NodeJS.ErrnoException).code;
		if ((code === "ENOTEMPTY" || code === "EEXIST") && deps.pathExists(app)) return reuseHost(app, inside, key, dir, deps);
		log.warn("could not clone the app bundle; the tmux server runs from the bundle itself", { error: String(err) });
	}
	return null;
}

/** A finished host, if its tmux still is the build its dir is named for; null runs the server from the bundle. */
function reuseHost(app: string, inside: string, key: string, dir: string, deps: LaunchdServerDeps): { binary: string; dir: string } | null {
	if (deps.buildKey(app + inside) === key) return { binary: app + inside, dir };
	log.warn("a tmux bundle host does not hold the build it is named for; the tmux server runs from the bundle itself", { dir });
	return null;
}

/**
 * Deletes the hosts no tmux runs from any more, except the current build's, so an old tmux costs
 * disk only while its server lives. Inode-named mirrors from older versions go the same way.
 */
async function pruneHosts(current: string, inside: string, deps: LaunchdServerDeps): Promise<void> {
	const root = deps.mirrorRoot();
	const old = deps.listDir(root).filter((name) => {
		if (!TMUX_HOST_KEY.test(name) && !LEGACY_MIRROR_DIR.test(name)) return false;
		if (join(root, name) === current) return false;
		const modified = deps.mtimeMs(join(root, name));
		return modified !== null && deps.now() - modified >= MIRROR_PRUNE_MIN_AGE_MS;
	});
	sweepCloneTemps(root, deps);
	if (old.length === 0) return;
	// One scan of every tmux's program text covers them all.
	const running = await runningTmuxInodes(deps);
	if (!running) return;
	for (const name of old) {
		const dir = join(root, name);
		const inUse = LEGACY_MIRROR_DIR.test(name) ? running.has(Number(name)) : hostInUse(dir, inside, running, deps);
		if (!inUse) deps.removeDir(dir);
	}
}

/** Deletes clones an interrupted start left behind; a young one may be another instance's, still cloning. */
function sweepCloneTemps(root: string, deps: LaunchdServerDeps): void {
	for (const name of deps.listDir(root).filter((entry) => TMUX_HOST_KEY.test(entry))) {
		for (const entry of deps.listDir(join(root, name)).filter((e) => HOST_CLONE_TEMP.test(e))) {
			const temp = join(root, name, entry);
			const modified = deps.mtimeMs(temp);
			if (modified !== null && deps.now() - modified >= MIRROR_PRUNE_MIN_AGE_MS) deps.removeDir(temp);
		}
	}
}

/** Whether a tmux runs from any bundle in a host dir; an unreadable tmux counts as running. */
function hostInUse(dir: string, inside: string, running: Set<number>, deps: LaunchdServerDeps): boolean {
	return deps.listDir(dir).filter((entry) => entry.endsWith(".app")).some((entry) => {
		const inode = deps.inode(join(dir, entry) + inside);
		return inode === null || running.has(inode);
	});
}

/**
 * The inodes every running tmux maps as program text; null when lsof cannot tell, which keeps every mirror.
 * Async: it runs in the main process, and a sync lsof stalled the event loop for ~1.7 s under load.
 */
async function runningTmuxInodes(deps: LaunchdServerDeps): Promise<Set<number> | null> {
	const result = await deps.lsof(["-c", "tmux", "-a", "-d", "txt", "-Fi"], MIRROR_SCAN_TIMEOUT_MS);
	if (!result || result.exitCode !== 0) return null;
	return new Set([...result.stdout.matchAll(/^i(\d+)$/gm)].map((match) => Number(match[1])));
}

/**
 * Make sure a launchd-owned server listens on `socket` before a
 * server-starting tmux command runs. Never throws and never stops a live
 * server: on any doubt it returns and the caller's own command starts the
 * server exactly as before this module existed.
 */
export function ensureLaunchdServer(
	opts: { binary: string; socket: string; configFile: string; cwd: string; env: Record<string, string | undefined> },
	deps: LaunchdServerDeps = defaultDeps,
): "started" | "skipped" | "fallback" {
	const binary = deps.realpath(opts.binary);
	if (!binary || !usesLaunchdServer(deps.platform, binary)) return "skipped";
	if (probeServer(binary, opts.socket, deps) !== "absent") return "skipped";

	const label = launchdLabel(tmuxSocketPath(opts.socket, opts.env, deps.uid));
	const domain = `gui/${deps.uid}`;
	const target = `${domain}/${label}`;
	let dir: string | null = null;
	let serverBinary = binary;
	let host: { binary: string; dir: string } | null = null;
	try {
		// A running job with no answering socket lost its socket file; SIGUSR1 makes tmux recreate it.
		const livePid = runningJobPid(target, deps);
		if (livePid !== null) {
			deps.signal(livePid, "SIGUSR1");
			if (waitForServer(binary, opts.socket, deps)) return "skipped";
			log.warn("launchd tmux server did not recreate its socket; tmux will start its own server", { label });
			return "fallback";
		}
		// A job left loaded by a server that already exited blocks a new bootstrap (EIO).
		launchctl(["bootout", target], deps);
		host = hostBundle(binary, deps);
		serverBinary = host?.binary ?? binary;
		dir = deps.makePrivateDir();
		const plistPath = join(dir, `${label}.plist`);
		deps.writeFile(plistPath, buildLaunchdPlist({ ...opts, binary: serverBinary, label, fileLimits: deps.fileLimits() }));
		const boot = launchctl(["bootstrap", domain, plistPath], deps);
		if (boot.exitCode !== 0) {
			const stderr = boot.stderr ? new TextDecoder().decode(boot.stderr).trim() : "";
			log.warn("launchctl bootstrap failed; tmux will start its own server", {
				label, exitCode: boot.exitCode, timedOut: boot.exitedDueToTimeout === true, stderr,
			});
			// A bootstrap that timed out may still load the job later.
			if (boot.exitedDueToTimeout) launchctl(["bootout", target], deps);
			return "fallback";
		}
	} catch (err) {
		log.warn("launchd tmux start failed; tmux will start its own server", { label, error: String(err) });
		return "fallback";
	} finally {
		// launchd keeps its own copy; the file carries the app environment, so it must not linger.
		if (dir) deps.removeDir(dir);
	}

	if (waitForServer(binary, opts.socket, deps)) {
		log.info("tmux server started as a launchd job", { label, binary: serverBinary });
		const current = host;
		if (current) deps.defer(() =>
			pruneHosts(current.dir, splitBundlePath(binary)[1], deps)
				.catch((err) => log.warn("could not prune old tmux bundle hosts", { error: String(err) })),
		);
		return "started";
	}
	// A server that never came up must not be left to race the caller's own start.
	launchctl(["bootout", target], deps);
	log.warn("launchd tmux server did not come up; tmux will start its own server", { label });
	return "fallback";
}
