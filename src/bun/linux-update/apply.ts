import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { PATHS, Updater, Utils } from "../electrobun-platform";
import { createLogger } from "../logger";
import { spawn } from "../spawn";
import { findBundleReplaceObstacle } from "../bundle-replace-check";
import { linuxBundleLauncher, updateLeftoverPrefixes } from "../../shared/linux-desktop-entry";

const log = createLogger("linux-update");

/**
 * Root of the bundle this process runs from. Electrobun resolves `Resources/` against
 * the cwd its launcher sets (`<root>/bin`), and VIEWS_FOLDER is `<root>/Resources/app/views`.
 */
export function runningLinuxBundleRoot(viewsFolder: string): string {
	return resolve(viewsFolder, "..", "..", "..");
}

export interface LinuxUpdatePaths {
	runningRoot: string;
	tarPath: string;
	/** Siblings of the running root, so both renames stay on one filesystem (no EXDEV). */
	stagingDir: string;
	previousDir: string;
	launcherPath: string;
}

export function resolveLinuxUpdatePaths(runningRoot: string, appDataFolder: string, hash: string): LinuxUpdatePaths {
	const parent = dirname(runningRoot);
	const name = basename(runningRoot);
	const tag = hash.slice(0, 12);
	return {
		runningRoot,
		tarPath: join(appDataFolder, "self-extraction", `${hash}.tar`),
		stagingDir: join(parent, `.${name}.update-${tag}`),
		previousDir: join(parent, `.${name}.previous-${tag}`),
		launcherPath: linuxBundleLauncher(runningRoot),
	};
}

/** The extracted bundle: the tarball holds one `<appName>/` directory with `bin/launcher`. */
export function findExtractedBundle(stagingDir: string, appName: string): string | null {
	const named = join(stagingDir, appName);
	if (existsSync(linuxBundleLauncher(named))) return named;
	const candidates = readdirSync(stagingDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => join(stagingDir, entry.name))
		.filter((dir) => existsSync(linuxBundleLauncher(dir)));
	return candidates.length === 1 ? candidates[0] : null;
}

/** The old bundle could not be put back: it sits in `previousDir`, the new one stays staged. */
export class BundleRollbackError extends Error {
	constructor(readonly original: unknown, readonly rollback: unknown, readonly previousDir: string) {
		super(`${String(original)} (and restoring the previous bundle failed: ${String(rollback)}; it is kept at ${previousDir})`);
		this.name = "BundleRollbackError";
	}
}

/**
 * Put `newBundle` where `runningRoot` is. The old tree is moved aside rather than
 * deleted first, so a failed second rename puts it back instead of leaving no app.
 * Linux keeps the running process's open files alive across the swap.
 */
export function swapBundleDir(paths: { runningRoot: string; newBundle: string; previousDir: string }): void {
	rmSync(paths.previousDir, { recursive: true, force: true });
	renameSync(paths.runningRoot, paths.previousDir);
	try {
		renameSync(paths.newBundle, paths.runningRoot);
	} catch (err) {
		try {
			renameSync(paths.previousDir, paths.runningRoot);
		} catch (rollbackErr) {
			log.error("Linux update: could not restore the previous bundle", {
				error: String(err),
				rollbackError: String(rollbackErr),
				previousDir: paths.previousDir,
			});
			throw new BundleRollbackError(err, rollbackErr, paths.previousDir);
		}
		throw err;
	}
	try {
		rmSync(paths.previousDir, { recursive: true, force: true });
	} catch (err) {
		log.warn("Could not remove the replaced bundle", { dir: paths.previousDir, error: String(err) });
	}
}

/** Staging/previous dirs an interrupted earlier attempt (any hash) left next to the running bundle. */
export function sweepUpdateLeftovers(runningRoot: string): void {
	const { staging, previous } = updateLeftoverPrefixes(runningRoot);
	const parent = dirname(runningRoot);
	for (const entry of readdirSync(parent)) {
		if (!entry.startsWith(staging) && !entry.startsWith(previous)) continue;
		try {
			rmSync(join(parent, entry), { recursive: true, force: true });
		} catch (err) {
			log.warn("Could not remove an interrupted update's leftovers", { entry, error: String(err) });
		}
	}
}

/**
 * Waits for this process to exit before starting the new launcher: starting it at once
 * would let the newcomer hand its launch off to us (same bundle path, see
 * launch-handoff.ts) while we are quitting. A zombie counts as exited: `kill -0` succeeds
 * on one, and a parent that never reaps it would otherwise stall the relaunch forever.
 */
const RELAUNCH_SCRIPT = [
	`alive() { kill -0 "$1" 2>/dev/null && [ "$(sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | cut -c1)" != Z ]; }`,
	`while alive "$1"; do sleep 0.5; done`,
	`sleep 1`,
	`exec "$2"`,
].join("; ");

export function buildLinuxRelaunchCommand(pid: number, launcher: string): string[] {
	return [
		"sh",
		"-c",
		RELAUNCH_SCRIPT,
		"dev3-relaunch",
		String(pid),
		launcher,
	];
}

/**
 * Why this Linux app cannot update itself in place, or null. Runs before the quit
 * gate is opened, so a refusal leaves the quit confirmation intact.
 */
export function linuxUpdatePreflight(viewsFolder: string = PATHS.VIEWS_FOLDER): string | null {
	const runningRoot = runningLinuxBundleRoot(viewsFolder);
	const launcher = linuxBundleLauncher(runningRoot);
	if (!existsSync(launcher)) {
		return `Linux update: the running app has no launcher at ${launcher}, so it cannot tell which bundle to replace.`;
	}
	return linuxBundleReplaceBlocker(runningRoot);
}

export function linuxBundleReplaceBlocker(runningRoot: string): string | null {
	const obstacle = findBundleReplaceObstacle(runningRoot);
	if (!obstacle) return null;
	const what = obstacle.problem === "not-readable" ? "cannot be read" : "is not writable";
	return `dev3 cannot replace itself: ${obstacle.dir} ${what} by this user. Install this version over it from the releases page, or move dev3 into a folder you own.`;
}

/**
 * Keep only the installed version's tar: it is the base the next update patches
 * (bsdiff) from. Mirrors Electrobun's own cleanup, which its apply would have run.
 */
export function pruneExtractionFolder(extractionFolder: string, keepHash: string): void {
	const keep = `${keepHash}.tar`;
	let entries: string[];
	try {
		entries = readdirSync(extractionFolder);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (entry === keep) continue;
		try {
			rmSync(join(extractionFolder, entry), { recursive: true, force: true });
		} catch (err) {
			log.warn("Could not prune an old update file", { entry, error: String(err) });
		}
	}
}

export type ExtractTar = (tarPath: string, destDir: string) => Promise<void>;

async function extractWithBun(tarPath: string, destDir: string): Promise<void> {
	const bytes = await Bun.file(tarPath).arrayBuffer();
	await new Bun.Archive(bytes).extract(destDir);
}

/** Extract the downloaded tarball next to the running bundle and swap it into place. */
export async function installLinuxBundle(input: {
	paths: LinuxUpdatePaths;
	appName: string;
	extract: ExtractTar;
}): Promise<void> {
	const { paths } = input;
	if (!existsSync(paths.tarPath)) {
		throw new Error(`Linux update: downloaded archive is missing at ${paths.tarPath}`);
	}
	sweepUpdateLeftovers(paths.runningRoot);
	mkdirSync(paths.stagingDir, { recursive: true });
	let keepStaging = false;
	try {
		await input.extract(paths.tarPath, paths.stagingDir);
		const newBundle = findExtractedBundle(paths.stagingDir, input.appName);
		if (!newBundle) throw new Error(`Linux update: no app bundle with bin/launcher in ${paths.stagingDir}`);
		for (const bin of ["launcher", "bun"]) {
			const file = join(newBundle, "bin", bin);
			if (existsSync(file)) chmodSync(file, 0o755);
		}
		swapBundleDir({ runningRoot: paths.runningRoot, newBundle, previousDir: paths.previousDir });
	} catch (err) {
		keepStaging = err instanceof BundleRollbackError;
		throw err;
	} finally {
		if (!keepStaging) rmSync(paths.stagingDir, { recursive: true, force: true });
	}
}

/**
 * Linux replacement for `Updater.applyUpdate()`: same tarball, but it replaces the
 * bundle that is actually running, so the desktop entry and `dev3 gui` keep starting
 * the updated version (#2553).
 */
export async function applyLinuxUpdate(extract: ExtractTar = extractWithBun): Promise<void> {
	const hash = Updater.updateInfo?.()?.hash;
	if (!hash) throw new Error("Linux update: no downloaded update to apply");

	const blocker = linuxUpdatePreflight();
	if (blocker) throw new Error(blocker);
	const runningRoot = runningLinuxBundleRoot(PATHS.VIEWS_FOLDER);

	const appDataFolder = await Updater.appDataFolder();
	const local = (await Updater.getLocalInfo()) as { name: string };
	const paths = resolveLinuxUpdatePaths(runningRoot, appDataFolder, hash);
	await installLinuxBundle({ paths, appName: local.name, extract });
	log.info("Linux update installed over the running bundle", { runningRoot, hash: hash.slice(0, 12) });
	pruneExtractionFolder(dirname(paths.tarPath), hash);

	try {
		const child = spawn(buildLinuxRelaunchCommand(process.pid, paths.launcherPath), {
			detached: true,
			stdio: ["ignore", "ignore", "ignore"],
		});
		child.unref?.();
	} catch (err) {
		log.error("Linux update: could not schedule the relaunch", { error: String(err) });
		throw new Error("The update is installed but dev3 could not restart itself. Quit dev3 and open it again.");
	}
	Utils.quit();
}
