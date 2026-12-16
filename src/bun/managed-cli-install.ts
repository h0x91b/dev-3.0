import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeBundleSidecar } from "./headless-views";

interface InstallLog {
	info(message: string, data?: Record<string, unknown>): void;
	warn(message: string, data?: Record<string, unknown>): void;
}

export interface ManagedCliInstall {
	/** File name in both the bundle and `binDir` (`dev3` / `dev3.exe`). */
	name: string;
	binDir: string;
	/** Bundled CLI locations, first existing one wins. */
	sources: string[];
	/** This app's `views/` folder and build commit, recorded for the copy's headless mode. */
	viewsDir: string;
	commit: string;
}

export type ManagedCliInstallOutcome = "installed" | "missing" | "failed";

/**
 * Copy the bundled CLI into `binDir`, then record where this app's UI lives.
 *
 * The sidecar is written only when the copy landed: a failed copy (Windows refuses
 * to replace a running `dev3.exe`) leaves the previous binary, and stamping it with
 * this build's commit would make its `dev3 remote` reject its own UI.
 */
export function installManagedCli(spec: ManagedCliInstall, log: InstallLog): ManagedCliInstallOutcome {
	const outcome = copyBundledCli(spec, log);
	if (outcome === "installed") {
		try {
			writeBundleSidecar(spec.binDir, { viewsDir: spec.viewsDir, commit: spec.commit });
		} catch (err) {
			log.warn("CLI bundle sidecar write failed (non-fatal)", { error: String(err) });
		}
	}
	return outcome;
}

function copyBundledCli({ name, binDir, sources }: ManagedCliInstall, log: InstallLog): ManagedCliInstallOutcome {
	const source = sources.find((candidate) => existsSync(candidate));
	if (!source) {
		log.warn(`${name} binary not found in bundle (skip)`, { sources });
		return "missing";
	}
	const dest = join(binDir, name);
	// Write to a temp sibling, chmod it, then atomically rename over the live path:
	// copyFileSync truncates in place, so an agent exec'ing `dev3` mid-copy (~/.dev3.0
	// is shared by every running app instance) could hit a partial binary → ENOEXEC.
	const tmpDest = `${dest}.tmp-${process.pid}`;
	try {
		mkdirSync(binDir, { recursive: true });
		copyFileSync(source, tmpDest);
		chmodSync(tmpDest, 0o755);
		renameSync(tmpDest, dest);
	} catch (err) {
		try { unlinkSync(tmpDest); } catch { /* best-effort cleanup */ }
		log.warn(`${name} setup failed (non-fatal)`, { error: String(err) });
		return "failed";
	}
	log.info(`${name} binary installed`, { from: source, to: dest });
	return "installed";
}
