import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { reconcileLinuxDesktopEntry } from "../linux-desktop-entry";
import { buildLinuxDesktopEntry, linuxDesktopEntryPath, readDesktopEntryLauncher } from "../../shared/linux-desktop-entry";

describe("desktop entry Exec encoding", () => {
	it("round-trips paths with spaces, quotes, backslashes and percent signs", () => {
		for (const root of [
			"/home/u/.dev3.0/gui/dev-3.0",
			"/home/u/my apps/dev-3.0",
			"/home/u/100%/dev-3.0",
			"/home/u/a\\b \"c\" $d/dev-3.0",
		]) {
			const body = buildLinuxDesktopEntry({ bundleRoot: root, iconExists: false });
			expect(readDesktopEntryLauncher(body)).toBe(`${root}/bin/launcher`);
		}
	});
});

describe("reconcileLinuxDesktopEntry (#2553)", () => {
	let home: string;
	let guiRoot: string;
	let appDataRoot: string;

	function makeBundle(root: string, version: string): void {
		mkdirSync(join(root, "bin"), { recursive: true });
		mkdirSync(join(root, "Resources"), { recursive: true });
		writeFileSync(join(root, "bin", "launcher"), "");
		writeFileSync(join(root, "Resources", "version.json"), JSON.stringify({ version }));
	}

	function writeEntry(body: string): void {
		const path = linuxDesktopEntryPath(home);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, body);
	}

	const entryBody = () => readFileSync(linuxDesktopEntryPath(home), "utf-8");
	const entryLauncher = () => readDesktopEntryLauncher(entryBody());
	/** The running build is the one an older updater put in Electrobun's appData/app. */
	const fromUpdaterRoot = (runningVersion: string, overrides: Partial<Parameters<typeof reconcileLinuxDesktopEntry>[0]> = {}) =>
		reconcileLinuxDesktopEntry({
			home,
			runningRoot: appDataRoot,
			runningVersion,
			updaterAppRoot: appDataRoot,
			hostTaskId: null,
			...overrides,
		});

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "dev3-desktop-entry-"));
		guiRoot = join(home, ".dev3.0", "gui", "dev-3.0");
		appDataRoot = join(home, ".local", "share", "dev3.electrobun.dev", "stable", "app");
	});

	afterEach(() => rmSync(home, { recursive: true, force: true }));

	it("never re-points to a bundle outside Electrobun's appData/app, however new", () => {
		const downloads = join(home, "Downloads", "dev-3.0");
		makeBundle(downloads, "1.70.0");
		makeBundle(guiRoot, "1.65.0");
		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));

		expect(fromUpdaterRoot("1.70.0", { runningRoot: downloads })).toBe("not-updater-root");
		expect(entryLauncher()).toBe(join(guiRoot, "bin", "launcher"));
	});

	it("leaves a missing, current or hand-edited entry alone", () => {
		makeBundle(appDataRoot, "1.66.0");
		expect(fromUpdaterRoot("1.66.0")).toBe("absent");
		expect(existsSync(linuxDesktopEntryPath(home))).toBe(false);

		writeEntry(buildLinuxDesktopEntry({ bundleRoot: appDataRoot, iconExists: false }));
		expect(fromUpdaterRoot("1.66.0")).toBe("current");

		const custom = "[Desktop Entry]\nExec=/home/u/bin/dev3-wrapper\n";
		writeEntry(custom);
		expect(fromUpdaterRoot("1.66.0")).toBe("foreign");
		expect(entryBody()).toBe(custom);
	});
});
