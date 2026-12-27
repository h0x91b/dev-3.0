import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { VENDORED_TMUX_PATHS } from "../../bun/rpc-handlers/shared-pure";
import { resolveSocketPath } from "../context";
import { BUILD_VERSION } from "../../shared/build-info.generated";
import {
	CLI_EXIT_CODE_DOCTOR_PROBLEMS,
	CLI_EXIT_CODE_PRUNE_INCOMPLETE,
	CLI_EXIT_CODE_SUCCESS,
	CLI_EXIT_CODE_USAGE_ERROR,
} from "../../shared/cli-exit-codes";
import type { ParsedArgs } from "../args";
import { rejectWordsWith } from "../flag-validation";
import { isExecutableFile } from "../../bun/executable";
import { compressAllDiffSnapshots, measurePlainDiffSnapshots } from "../../bun/diff-snapshots";
import { checkRepositoryAccess, type RepoAccessDeps } from "./doctor-repo-access";
import { checkTmuxServer, type TmuxServerDeps } from "./doctor-tmux-server";
import { resolveDev3Home } from "../../shared/dev3-home";
import { TMUX_MIRROR_DIR } from "../../shared/tmux-server-executable";
import { BUNDLE_RETENTION_DAYS, collectMediaReport, MEDIA_PRUNE_MIN_BYTES, MEDIA_RETENTION_DAYS, mediaPruneSelects, pruneMedia, type MediaPruneOutcome, type MediaReport } from "./doctor-media";
import { collectNativeProcesses, realProcessInventoryDeps, renderNativeProcesses } from "./doctor-processes";
import {
	collectWorktreeReport,
	formatBytes,
	parseDurationDays,
	prune,
	realWorktreeScanDeps,
	renderPruneOutcomes,
	renderWorktreeReport,
	type WorktreeScanDeps,
} from "./doctor-worktrees";
import { collectChatImageReport, renderChatImages } from "./doctor-chat-images";

// `dev3 doctor` — install health check. Deliberately works WITHOUT the app
// running (and without the socket): its whole purpose is diagnosing installs
// where the app crashed, the bundle was ripped away by a broken `brew upgrade`,
// or the tmux shim is poisoned. Read-only: it never fixes anything itself,
// it prints the exact command to run.

export type CheckStatus = "ok" | "warn" | "fail";

export interface CheckResult {
	/** Short check label, e.g. "tmux shim". */
	label: string;
	status: CheckStatus;
	/** One-line finding. */
	detail: string;
	/** Concrete remediation command(s)/steps, shown indented under the finding. */
	hints?: string[];
}

/** Everything the checks touch in the outside world, injectable for tests. */
export interface DoctorDeps {
	platform: NodeJS.Platform;
	home: string;
	cliVersion: string;
	/** Path of the running dev3 binary — bundled tmux lives next to it in CLI artifacts. */
	execPath: string;
	existsSync: (path: string) => boolean;
	isWritable: (path: string) => boolean;
	isSymlink: (path: string) => boolean;
	readlink: (path: string) => string;
	/** Throws on dangling targets and ELOOP cycles — same probe as pty-server's shim sanitizer. */
	realpath: (path: string) => string;
	isExecutableFile: (path: string) => boolean;
	readFile: (path: string) => string;
	/** Run a binary; null status/empty stdout on any spawn failure. */
	exec: (cmd: string, args: string[]) => { status: number | null; stdout: string };
	/** Live app socket path, or null when the app is not running. */
	socketPath: () => string | null;
	/** Probes for the `repository access` check; absent → the check is skipped. */
	repoAccess?: RepoAccessDeps;
	/** Probes for the `tmux server` check; absent → the check is skipped. */
	tmuxServer?: TmuxServerDeps;
}

export function realDoctorDeps(): DoctorDeps {
	return {
		platform: process.platform,
		home: process.env.HOME || "/tmp",
		cliVersion: BUILD_VERSION,
		execPath: process.execPath,
		existsSync,
		isWritable: (path) => {
			try {
				accessSync(path, constants.W_OK);
				return true;
			} catch {
				return false;
			}
		},
		isSymlink: (path) => {
			try {
				return lstatSync(path).isSymbolicLink();
			} catch {
				return false;
			}
		},
		readlink: (path) => readlinkSync(path),
		realpath: (path) => realpathSync(path),
		isExecutableFile,
		readFile: (path) => readFileSync(path, "utf-8"),
		exec: (cmd, args) => {
			try {
				const res = spawnSync(cmd, args, { encoding: "utf-8", timeout: 15_000 });
				return { status: res.status, stdout: res.stdout || "" };
			} catch {
				return { status: null, stdout: "" };
			}
		},
		socketPath: () => resolveSocketPath(),
		repoAccess: realRepoAccessDeps(),
		tmuxServer: realTmuxServerDeps(),
	};
}

function errnoCode(err: unknown): string {
	return (err as NodeJS.ErrnoException)?.code ?? "UNKNOWN";
}

function realRepoAccessDeps(): RepoAccessDeps | undefined {
	let cwd: string;
	try {
		cwd = process.cwd();
	} catch {
		return undefined;
	}
	return {
		platform: process.platform,
		home: process.env.HOME || "/tmp",
		cwd,
		pid: process.pid,
		probeDir: (path) => {
			try {
				readdirSync(path);
				return null;
			} catch (err) {
				return errnoCode(err);
			}
		},
		readDotGit: (path) => {
			let isDir: boolean;
			try {
				isDir = statSync(path).isDirectory();
			} catch (err) {
				if (errnoCode(err) === "ENOENT") return null;
				throw err;
			}
			return isDir ? "dir" : readFileSync(path, "utf-8");
		},
		processInfo: (pid) => {
			try {
				const res = spawnSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], { encoding: "utf-8", timeout: 5_000 });
				const match = (res.stdout || "").trim().match(/^(\d+)\s+(.+)$/);
				return match ? { ppid: Number(match[1]), path: match[2] } : null;
			} catch {
				return null;
			}
		},
	};
}

function realTmuxServerDeps(): TmuxServerDeps | undefined {
	const repo = realRepoAccessDeps();
	if (!repo) return undefined;
	const dev3Home = resolveDev3Home();
	return {
		...repo,
		lsofExecutable: (pid) => {
			const res = spawnSync("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fikn"], { encoding: "utf-8", timeout: 5_000 });
			return res.status === 0 ? res.stdout : null;
		},
		inode: (path) => {
			try {
				return statSync(path).ino;
			} catch {
				return null;
			}
		},
		projectPaths: () => {
			try {
				const projects: unknown = JSON.parse(readFileSync(join(dev3Home, "projects.json"), "utf-8"));
				if (!Array.isArray(projects)) return [];
				return projects.filter((p) => !p?.deleted).map((p) => p?.path).filter((p): p is string => typeof p === "string");
			} catch {
				return [];
			}
		},
		mirrorRoot: join(dev3Home, TMUX_MIRROR_DIR),
	};
}

const APP_BUNDLE_CANDIDATES = ["/Applications/dev-3.0.app", "~/Applications/dev-3.0.app"];

/** Read the app version from the bundle's Info.plist (CFBundleVersion). */
function bundleVersion(deps: DoctorDeps, bundlePath: string): string | undefined {
	try {
		const plist = deps.readFile(`${bundlePath}/Contents/Info.plist`);
		return plist.match(/<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
	} catch {
		return undefined;
	}
}

function checkDataDir(deps: DoctorDeps): CheckResult {
	const dir = `${deps.home}/.dev3.0`;
	if (!deps.existsSync(dir)) {
		return {
			label: "data dir",
			status: "fail",
			detail: `${dir} does not exist`,
			hints: ["Start the desktop app once (or run `dev3 remote`) — it creates the data directory."],
		};
	}
	if (!deps.isWritable(dir)) {
		return {
			label: "data dir",
			status: "fail",
			detail: `${dir} is not writable`,
			hints: [`chown/chmod ${dir} so your user can write to it.`],
		};
	}
	return { label: "data dir", status: "ok", detail: `${dir} (writable)` };
}

function checkAppBundle(deps: DoctorDeps): { result: CheckResult; bundlePath?: string; appVersion?: string } {
	if (deps.platform !== "darwin") {
		return { result: { label: "desktop app", status: "ok", detail: "skipped (not macOS; Linux runs via `dev3 gui`/`dev3 remote`)" } };
	}
	const bundlePath = APP_BUNDLE_CANDIDATES.map((p) => p.replace(/^~/, deps.home)).find((p) => deps.existsSync(p));
	if (!bundlePath) {
		return {
			result: {
				label: "desktop app",
				status: "warn",
				detail: "dev-3.0.app not found in /Applications or ~/Applications",
				hints: [
					"A failed `brew upgrade` can remove the app mid-upgrade. Reinstall:",
					"  brew uninstall --cask dev3 2>/dev/null; rm -rf \"$(brew --prefix)/Caskroom/dev3\"",
					"  brew install --cask h0x91b/dev3/dev3",
					"(Fine to ignore if you only use `dev3 remote` on this machine.)",
				],
			},
		};
	}
	const appVersion = bundleVersion(deps, bundlePath);
	return {
		result: { label: "desktop app", status: "ok", detail: `${bundlePath} (${appVersion ?? "version unknown"})` },
		bundlePath,
		appVersion,
	};
}

function checkAppRunning(deps: DoctorDeps): CheckResult {
	const socket = deps.socketPath();
	if (socket) return { label: "app running", status: "ok", detail: `yes (socket ${socket})` };
	return { label: "app running", status: "ok", detail: "no live socket (app not running — informational)" };
}

function checkCliVersion(deps: DoctorDeps, appVersion?: string): CheckResult {
	if (!appVersion) return { label: "cli version", status: "ok", detail: `${deps.cliVersion} (app version unknown — skipped comparison)` };
	if (appVersion === deps.cliVersion) return { label: "cli version", status: "ok", detail: `${deps.cliVersion} (matches the app)` };
	return {
		label: "cli version",
		status: "warn",
		detail: `CLI is ${deps.cliVersion} but the app bundle is ${appVersion}`,
		hints: ["The app rewrites ~/.dev3.0/bin/dev3 on every startup — quit and relaunch dev-3.0 to sync."],
	};
}

function tmuxVersion(deps: DoctorDeps, binary: string): string | undefined {
	const result = deps.exec(binary, ["-V"]);
	const version = result.stdout.trim();
	return result.status === 0 && /^tmux \d/.test(version) ? version : undefined;
}

function tmuxSettingRepairHints(deps: DoctorDeps, settingsPath: string): string[] {
	return [
		"Quit dev-3.0 completely before changing this setting.",
		`cp ${settingsPath} ${settingsPath}.before-tmux-fix`,
		deps.platform === "darwin"
			? `plutil -remove customBinaryPaths.tmux ${settingsPath}`
			: `Remove customBinaryPaths.tmux from ${settingsPath}.`,
		`rm -f ${deps.home}/.dev3.0/bin/tmux`,
		"Relaunch dev-3.0 — it will resolve tmux again and recreate the shim.",
	];
}

function checkTmuxSetting(deps: DoctorDeps): CheckResult {
	const settingsPath = `${deps.home}/.dev3.0/settings.json`;
	if (!deps.existsSync(settingsPath)) {
		return { label: "tmux setting", status: "ok", detail: "no custom path saved (automatic resolution)" };
	}
	let customPath: unknown;
	try {
		const settings = JSON.parse(deps.readFile(settingsPath)) as { customBinaryPaths?: { tmux?: unknown } };
		customPath = settings.customBinaryPaths?.tmux;
	} catch {
		return {
			label: "tmux setting",
			status: "warn",
			detail: `${settingsPath} could not be parsed; custom tmux path was not checked`,
			hints: ["Open the file and repair its JSON, then run `dev3 doctor` again."],
		};
	}
	if (customPath === undefined) {
		return { label: "tmux setting", status: "ok", detail: "no custom path saved (automatic resolution)" };
	}
	if (typeof customPath !== "string" || !deps.isExecutableFile(customPath)) {
		return {
			label: "tmux setting",
			status: "fail",
			detail: `saved custom path is not an executable file: ${String(customPath)}`,
			hints: tmuxSettingRepairHints(deps, settingsPath),
		};
	}
	const version = tmuxVersion(deps, customPath);
	if (!version) {
		return {
			label: "tmux setting",
			status: "fail",
			detail: `saved custom path is executable but is not tmux: ${customPath}`,
			hints: tmuxSettingRepairHints(deps, settingsPath),
		};
	}
	return { label: "tmux setting", status: "ok", detail: `${customPath} (${version})` };
}

function checkTmuxShim(deps: DoctorDeps): CheckResult {
	const shim = `${deps.home}/.dev3.0/bin/tmux`;
	if (!deps.existsSync(shim) && !deps.isSymlink(shim)) {
		return { label: "tmux shim", status: "ok", detail: "absent (the app creates it on startup)" };
	}
	if (!deps.isSymlink(shim)) {
		return {
			label: "tmux shim",
			status: "warn",
			detail: `${shim} is a regular file, not the app's symlink — used as your own tmux binary`,
			hints: [`If you did not put it there yourself: rm ${shim}  (the app recreates the symlink).`],
		};
	}
	try {
		const target = deps.realpath(shim); // throws on dangling targets and self-referential ELOOP cycles
		if (!deps.isExecutableFile(target)) {
			return {
				label: "tmux shim",
				status: "fail",
				detail: `broken symlink → ${deps.readlink(shim)} (target is not an executable file)`,
				hints: [`rm ${shim}`, "then relaunch dev-3.0 — it recreates a healthy shim."],
			};
		}
		if (!tmuxVersion(deps, target)) {
			return {
				label: "tmux shim",
				status: "fail",
				detail: `broken symlink → ${deps.readlink(shim)} (target is not tmux)`,
				hints: [`rm ${shim}`, "then relaunch dev-3.0 — it recreates a healthy shim."],
			};
		}
		return { label: "tmux shim", status: "ok", detail: `→ ${deps.readlink(shim)}` };
	} catch {
		let target = "(unreadable)";
		try {
			target = deps.readlink(shim);
		} catch {
			/* keep placeholder */
		}
		return {
			label: "tmux shim",
			status: "fail",
			detail: `broken symlink → ${target} (dangling or self-referential)`,
			hints: [`rm ${shim}`, "then relaunch dev-3.0 — it recreates a healthy shim."],
		};
	}
}

/**
 * Where release artifacts place the bundled self-contained tmux
 * (decisions/2026/07/16/bundle-tmux-macos.md): next to the dev3 binary in CLI tarball / brew libexec
 * installs, and under Resources/app/ inside the desktop app bundle.
 */
function bundledTmuxCandidates(deps: DoctorDeps): string[] {
	if (deps.platform !== "darwin") return [];
	const candidates: string[] = [];
	try {
		candidates.push(join(dirname(deps.realpath(deps.execPath)), "tmux", "tmux"));
	} catch {
		/* unreadable execPath — skip the CLI-sibling candidate */
	}
	for (const bundle of APP_BUNDLE_CANDIDATES) {
		candidates.push(`${bundle.replace(/^~/, deps.home)}/Contents/Resources/app/tmux/tmux`);
	}
	return candidates;
}

function checkTmuxBinary(deps: DoctorDeps): CheckResult {
	// Bundled self-contained tmux (preferred by the app — decisions/2026/07/16/bundle-tmux-macos.md).
	for (const bundled of bundledTmuxCandidates(deps)) {
		if (!deps.isExecutableFile(bundled)) continue;
		const version = tmuxVersion(deps, bundled);
		if (version) return { label: "tmux binary", status: "ok", detail: `bundled ${bundled} (${version})` };
	}
	for (const keg of VENDORED_TMUX_PATHS) {
		if (!deps.existsSync(keg) || !deps.isExecutableFile(keg)) continue;
		const version = tmuxVersion(deps, keg);
		if (version) return { label: "tmux binary", status: "ok", detail: `keg ${keg} (${version})` };
	}
	// No bundled tmux and no keg — the app falls back to PATH tmux (fine for
	// a single instance, unless it's the known-bad 3.7 line).
	const pathTmux = deps.exec("tmux", ["-V"]);
	const version = pathTmux.stdout.trim();
	if (pathTmux.status !== 0 || !/^tmux \d/.test(version)) {
		return {
			label: "tmux binary",
			status: "fail",
			detail: "no bundled tmux, no usable tmux@3.6 keg and no tmux in PATH — terminals cannot start",
			hints: [
				"Reinstall the dev-3.0 app (release bundles ship their own tmux since v1.36).",
				"Or install the pinned keg: brew install h0x91b/dev3/tmux@3.6",
			],
		};
	}
	if (/tmux 3\.7/.test(version)) {
		return {
			label: "tmux binary",
			status: "warn",
			detail: `bundled/keg tmux absent; PATH has ${version} — known CPU-storm regression with multiple dev-3.0 instances`,
			hints: ["brew install h0x91b/dev3/tmux@3.6   # the app prefers bundled/keg tmux automatically"],
		};
	}
	return { label: "tmux binary", status: "ok", detail: `bundled/keg tmux absent; PATH has ${version} (fine — bundled tmux is only preferred, not required)` };
}

function checkHomebrew(deps: DoctorDeps, appVersion?: string, bundleExists?: boolean): CheckResult[] {
	const prefix = deps.exec("brew", ["--prefix"]).stdout.trim();
	if (!prefix) {
		return [{ label: "homebrew", status: "ok", detail: "brew not found — skipping Homebrew checks" }];
	}
	const results: CheckResult[] = [];

	const caskList = deps.exec("brew", ["list", "--cask", "--versions", "dev3"]);
	const caskVersion = caskList.status === 0 ? caskList.stdout.trim().split(/\s+/)[1] : undefined;
	const caskroomExists = deps.existsSync(`${prefix}/Caskroom/dev3`);

	if (caskVersion) {
		if (appVersion && caskVersion !== appVersion) {
			results.push({
				label: "homebrew cask",
				status: "ok",
				detail: `installed (records ${caskVersion}, app is ${appVersion} — normal after in-app updates)`,
			});
		} else {
			results.push({ label: "homebrew cask", status: "ok", detail: `installed (${caskVersion})` });
		}
	} else if (caskroomExists) {
		results.push({
			label: "homebrew cask",
			status: "fail",
			detail: "leftover Caskroom directory but the cask is not installed — a `brew upgrade` died mid-flight",
			hints: [`rm -rf "${prefix}/Caskroom/dev3"`, "brew install --cask h0x91b/dev3/dev3   # add --adopt if the app is already in /Applications"],
		});
	} else if (deps.platform === "darwin" && bundleExists) {
		results.push({
			label: "homebrew cask",
			status: "ok",
			detail: "not installed (app not managed by brew — use `brew install --cask h0x91b/dev3/dev3 --adopt` to change that)",
		});
	} else {
		results.push({ label: "homebrew cask", status: "ok", detail: "not installed" });
	}

	const formulaList = deps.exec("brew", ["list", "--formula", "--versions", "dev3"]);
	if (formulaList.status === 0 && formulaList.stdout.trim()) {
		if (deps.platform === "darwin" && bundleExists) {
			results.push({
				label: "homebrew formula",
				status: "warn",
				detail: "the headless CLI formula `dev3` is installed alongside the desktop app — usually an accidental `brew install` without `--cask`",
				hints: ["brew uninstall --formula dev3   # the app ships its own CLI in ~/.dev3.0/bin"],
			});
		} else {
			results.push({ label: "homebrew formula", status: "ok", detail: "headless CLI formula installed" });
		}
	}

	return results;
}

/** Run every check. Pure with respect to `deps` — no printing, no exiting. */
export function collectChecks(deps: DoctorDeps): CheckResult[] {
	const results: CheckResult[] = [];
	results.push(checkDataDir(deps));
	const app = checkAppBundle(deps);
	results.push(app.result);
	results.push(checkAppRunning(deps));
	results.push(checkCliVersion(deps, app.appVersion));
	results.push(checkTmuxSetting(deps));
	results.push(checkTmuxShim(deps));
	results.push(checkTmuxBinary(deps));
	results.push(...checkHomebrew(deps, app.appVersion, Boolean(app.bundlePath)));
	const repoAccess = deps.repoAccess ? checkRepositoryAccess(deps.repoAccess) : null;
	if (repoAccess) results.push(repoAccess);
	const tmuxServer = deps.tmuxServer ? checkTmuxServer(deps.tmuxServer) : null;
	if (tmuxServer) results.push(tmuxServer);
	return results;
}

const STATUS_MARK: Record<CheckStatus, string> = { ok: "✓", warn: "!", fail: "✗" };

export function renderChecks(results: CheckResult[]): string {
	const labelWidth = Math.max(...results.map((r) => r.label.length));
	const lines: string[] = [];
	for (const r of results) {
		lines.push(`${STATUS_MARK[r.status]} ${r.label.padEnd(labelWidth)}  ${r.detail}`);
		for (const hint of r.hints ?? []) {
			lines.push(`    ↳ ${hint}`);
		}
	}
	const problems = results.filter((r) => r.status === "fail").length;
	const warnings = results.filter((r) => r.status === "warn").length;
	lines.push("");
	lines.push(
		problems === 0 && warnings === 0
			? "Everything looks healthy."
			: `${problems} problem${problems === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}.`,
	);
	return lines.join("\n") + "\n";
}

/**
 * `--worktrees` — disk-footprint report, and the ONE place in dev3 where deleting
 * something under `~/.dev3.0/` is allowed, because the user typed the flag.
 * Report-only exits 0 like `--processes`; a prune that could not reclaim
 * everything it selected exits {@link CLI_EXIT_CODE_PRUNE_INCOMPLETE}.
 */
/** Days from a `--flag 30d` duration, null when absent; exits with a usage error when unparseable. */
function durationFlag(args: ParsedArgs, name: string): number | null {
	const raw = args.flags?.[name];
	if (raw === undefined) return null;
	const days = raw === "true" ? null : parseDurationDays(raw);
	if (days === null) {
		process.stderr.write(`--${name} needs a duration like 30d, 2w, 6m or 1y (got ${raw === "true" ? "no value" : `"${raw}"`}).\n`);
		process.exit(CLI_EXIT_CODE_USAGE_ERROR);
	}
	return days;
}

function renderMedia(report: MediaReport, pruned: MediaPruneOutcome[] | null): string {
	if (pruned) {
		const removed = pruned.filter((o) => o.action === "removed");
		const failed = pruned.filter((o) => o.action === "failed");
		const freed = removed.reduce((sum, o) => sum + o.freedBytes, 0);
		const lines = [`Large media: removed ${removed.length} files, ${formatBytes(freed)} freed.`];
		for (const f of failed) lines.push(`  failed: ${f.path} — ${f.reason}`);
		return `${lines.join("\n")}\n`;
	}
	if (report.entries.length === 0) return `Large media (≥ ${formatBytes(MEDIA_PRUNE_MIN_BYTES)}) in shared-images/shared-artifacts/uploads: none.\n`;
	const held = report.entries.filter((e) => e.heldByOpenTask);
	const old = report.entries.filter((e) => mediaPruneSelects(e, { mediaDays: MEDIA_RETENTION_DAYS, bundleDays: null }));
	const oldBundles = report.entries.filter((e) => mediaPruneSelects(e, { mediaDays: null, bundleDays: BUNDLE_RETENTION_DAYS }));
	const sum = (list: typeof report.entries) => formatBytes(list.reduce((n, e) => n + e.bytes, 0));
	return [
		`Large media (≥ ${formatBytes(MEDIA_PRUNE_MIN_BYTES)}) in shared-images/shared-artifacts/uploads: ${report.entries.length} files, ${formatBytes(report.totalBytes)} (${held.length} held by open tasks, ${sum(held)}).`,
		`  Images/videos older than ${MEDIA_RETENTION_DAYS}d and not held: ${old.length} files, ${sum(old)} — dev3 doctor --worktrees --prune-media-older-than ${MEDIA_RETENTION_DAYS}d`,
		`  Stored artifact ZIPs older than ${BUNDLE_RETENTION_DAYS}d and not held: ${oldBundles.length} files, ${sum(oldBundles)} — dev3 doctor --worktrees --prune-bundles-older-than ${BUNDLE_RETENTION_DAYS}d`,
		"",
	].join("\n");
}

function handleWorktrees(args: ParsedArgs, scanDeps: WorktreeScanDeps): never {
	rejectWordsWith(args, "prune-orphans");
	const olderThanDays = durationFlag(args, "prune-older-than");
	const mediaPolicy = {
		mediaDays: durationFlag(args, "prune-media-older-than"),
		bundleDays: durationFlag(args, "prune-bundles-older-than"),
	};
	const options = {
		orphans: args.flags?.["prune-orphans"] === "true",
		olderThanDays,
		forceUnmerged: args.flags?.["force-unmerged"] === "true",
	};
	const report = collectWorktreeReport(scanDeps, { conversations: true });
	const pruning = options.orphans || options.olderThanDays !== null;
	const outcomes = pruning ? prune(report, options, scanDeps) : [];
	// After the worktree prune, so media of a just-deleted orphan is not walked twice.
	const media = collectMediaReport(scanDeps);
	const chatImages = collectChatImageReport(scanDeps);
	const mediaPruned =
		mediaPolicy.mediaDays === null && mediaPolicy.bundleDays === null ? null : pruneMedia(media, mediaPolicy, scanDeps);
	// After the prune, so nothing is compressed just to be deleted.
	const taskDirs = report.entries.map((e) => e.dir);
	const gzipping = args.flags?.["gzip-diffs"] === "true";
	const diffs = gzipping
		? { gzipped: compressAllDiffSnapshots(taskDirs, scanDeps.now) }
		: { uncompressed: measurePlainDiffSnapshots(taskDirs) };

	if (args.flags?.json) {
		process.stdout.write(`${JSON.stringify({ worktrees: report, pruned: outcomes, diffs, media, mediaPruned, chatImages }, null, 2)}\n`);
	} else {
		process.stdout.write(renderWorktreeReport(report));
		if (pruning) process.stdout.write(`\n${renderPruneOutcomes(outcomes)}`);
		process.stdout.write(`\n${renderDiffSnapshots(diffs)}`);
		process.stdout.write(`\n${renderMedia(media, mediaPruned)}`);
		process.stdout.write(`\n${renderChatImages(chatImages)}`);
	}
	// Conversation folders nobody could classify were not even considered: the prune asked for did not finish.
	const unclassified = options.orphans && report.conversationRecordsUnreadable.length > 0;
	const incomplete =
		unclassified ||
		outcomes.some((o) => o.action === "skipped" || o.action === "failed") ||
		(mediaPruned ?? []).some((o) => o.action === "failed");
	process.exit(incomplete ? CLI_EXIT_CODE_PRUNE_INCOMPLETE : CLI_EXIT_CODE_SUCCESS);
}

function renderDiffSnapshots(diffs: {
	gzipped?: ReturnType<typeof compressAllDiffSnapshots>;
	uncompressed?: ReturnType<typeof measurePlainDiffSnapshots>;
}): string {
	if (diffs.gzipped) {
		const g = diffs.gzipped;
		if (g.compressed === 0 && g.skipped === 0) return "Diff snapshots: nothing left to gzip.\n";
		const skipped = g.skipped > 0 ? ` ${g.skipped} left as-is (written in the last minute, or unreadable).` : "";
		return `Gzipped ${g.compressed} diff snapshots in ${g.dirs} task dirs: ${formatBytes(g.bytesBefore)} → ${formatBytes(g.bytesAfter)}.${skipped}\n`;
	}
	const u = diffs.uncompressed!;
	if (u.files === 0) return "Diff snapshots: all gzip-compressed.\n";
	const files = u.files === 1 ? "1 file" : `${u.files} files`;
	return `Uncompressed diff snapshots: ${files} in ${u.dirs} task dirs, ${formatBytes(u.bytes)} — dev3 doctor --worktrees --gzip-diffs\n`;
}

export async function handleDoctor(
	args: ParsedArgs,
	deps: DoctorDeps = realDoctorDeps(),
	scanDeps: WorktreeScanDeps = realWorktreeScanDeps(),
): Promise<void> {
	if (args.flags?.worktrees) handleWorktrees(args, scanDeps);
	// `--processes` is an inventory, not a health check: it has no pass/fail and
	// always exits 0, so scripting it never trips the doctor problem exit code.
	if (args.flags?.processes) {
		const rows = collectNativeProcesses(realProcessInventoryDeps());
		process.stdout.write(
			args.flags?.json ? `${JSON.stringify({ nativeProcesses: rows }, null, 2)}\n` : renderNativeProcesses(rows),
		);
		process.exit(CLI_EXIT_CODE_SUCCESS);
	}
	const results = collectChecks(deps);
	if (args.flags?.json) {
		process.stdout.write(JSON.stringify({ checks: results }, null, 2) + "\n");
	} else {
		process.stdout.write(renderChecks(results));
	}
	const hasProblems = results.some((r) => r.status === "fail");
	process.exit(hasProblems ? CLI_EXIT_CODE_DOCTOR_PROBLEMS : CLI_EXIT_CODE_SUCCESS);
}
