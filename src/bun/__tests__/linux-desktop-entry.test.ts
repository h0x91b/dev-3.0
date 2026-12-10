import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { reconcileLinuxDesktopEntry } from "../linux-desktop-entry";
import {
	buildLinuxDesktopEntry,
	linuxDesktopEntryPath,
	readDesktopEntryLauncher,
} from "../../shared/linux-desktop-entry";

describe("desktop entry Exec round-trip", () => {
	it("reads back the launcher it wrote, quoted or not", () => {
		for (const root of ["/home/u/.dev3.0/gui/dev-3.0", "/home/u/my apps/dev-3.0"]) {
			const body = buildLinuxDesktopEntry({ bundleRoot: root, iconExists: false });
			expect(readDesktopEntryLauncher(body)).toBe(`${root}/bin/launcher`);
		}
		expect(buildLinuxDesktopEntry({ bundleRoot: "/home/u/my apps/dev-3.0", iconExists: false })).toContain(
			'Exec="/home/u/my apps/dev-3.0/bin/launcher"',
		);
	});

	it("does not follow an Exec that is not a bare bundle launcher", () => {
		expect(readDesktopEntryLauncher("[Desktop Entry]\nExec=/usr/local/bin/my-wrapper.sh\n")).toBeNull();
		expect(readDesktopEntryLauncher("[Desktop Entry]\nExec=/opt/dev-3.0/bin/launcher --flag\n")).toBeNull();
		expect(readDesktopEntryLauncher("[Desktop Entry]\nName=dev-3.0\n")).toBeNull();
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

	const entryLauncher = () => readDesktopEntryLauncher(readFileSync(linuxDesktopEntryPath(home), "utf-8"));

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "dev3-desktop-entry-"));
		guiRoot = join(home, ".dev3.0", "gui", "dev-3.0");
		appDataRoot = join(home, ".local", "share", "dev3.electrobun.dev", "stable", "app");
	});

	afterEach(() => rmSync(home, { recursive: true, force: true }));

	it("re-points the entry from the stale dev3 gui bundle to the updated one that is running", () => {
		// The reporter's layout: entry -> ~/.dev3.0/gui (1.65.0), the old updater put 1.66.0 in appData.
		makeBundle(guiRoot, "1.65.0");
		makeBundle(appDataRoot, "1.66.0");
		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));

		expect(reconcileLinuxDesktopEntry({ home, runningRoot: appDataRoot, runningVersion: "1.66.0" })).toBe("repointed");
		expect(entryLauncher()).toBe(join(appDataRoot, "bin", "launcher"));
		// The bundle it stopped pointing at stays on disk.
		expect(existsSync(join(guiRoot, "bin", "launcher"))).toBe(true);
	});

	it("re-points an entry whose launcher no longer exists", () => {
		makeBundle(appDataRoot, "1.66.0");
		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));

		expect(reconcileLinuxDesktopEntry({ home, runningRoot: appDataRoot, runningVersion: "1.66.0" })).toBe("repointed");
	});

	it("never points the entry at an older bundle than the one it already runs", () => {
		makeBundle(guiRoot, "1.67.0");
		makeBundle(appDataRoot, "1.66.0");
		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));

		expect(reconcileLinuxDesktopEntry({ home, runningRoot: appDataRoot, runningVersion: "1.66.0" })).toBe("target-newer");
		expect(entryLauncher()).toBe(join(guiRoot, "bin", "launcher"));
	});

	it("leaves a missing, current or hand-edited entry alone", () => {
		makeBundle(guiRoot, "1.66.0");
		expect(reconcileLinuxDesktopEntry({ home, runningRoot: guiRoot, runningVersion: "1.66.0" })).toBe("absent");
		expect(existsSync(linuxDesktopEntryPath(home))).toBe(false);

		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));
		expect(reconcileLinuxDesktopEntry({ home, runningRoot: guiRoot, runningVersion: "1.66.0" })).toBe("current");

		const custom = "[Desktop Entry]\nExec=/home/u/bin/dev3-wrapper\n";
		writeEntry(custom);
		expect(reconcileLinuxDesktopEntry({ home, runningRoot: guiRoot, runningVersion: "1.66.0" })).toBe("foreign");
		expect(readFileSync(linuxDesktopEntryPath(home), "utf-8")).toBe(custom);
	});
});
