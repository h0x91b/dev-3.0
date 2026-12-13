import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { reconcileLinuxDesktopEntry } from "../linux-desktop-entry";
import {
	buildLinuxDesktopEntry,
	decodeExecArg,
	encodeExecArg,
	linuxDesktopEntryPath,
	readDesktopEntryLauncher,
	repointDesktopEntry,
} from "../../shared/linux-desktop-entry";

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

	it("applies all three spec layers: field codes, quoting, then string escaping", () => {
		expect(encodeExecArg("/opt/dev-3.0/bin/launcher")).toBe("/opt/dev-3.0/bin/launcher");
		expect(encodeExecArg("/a b/bin/launcher")).toBe('"/a b/bin/launcher"');
		expect(encodeExecArg("/100%/bin/launcher")).toBe("/100%%/bin/launcher");
		expect(encodeExecArg("/a\\b/bin/launcher")).toBe('"/a\\\\\\\\b/bin/launcher"');
		expect(decodeExecArg("/opt/dev-3.0/bin/launcher %U")).toBeNull();
		expect(decodeExecArg("/opt/dev-3.0/bin/launcher%U")).toBeNull();
	});

	it("does not follow an Exec that is not a bare bundle launcher", () => {
		expect(readDesktopEntryLauncher("[Desktop Entry]\nExec=/usr/local/bin/my-wrapper.sh\n")).toBeNull();
		expect(readDesktopEntryLauncher("[Desktop Entry]\nExec=/opt/dev-3.0/bin/launcher --flag\n")).toBeNull();
		expect(readDesktopEntryLauncher("[Desktop Entry]\nName=dev-3.0\n")).toBeNull();
	});

	it("reads Exec from the main group only, never from a [Desktop Action] group", () => {
		const body = "[Desktop Action new]\nExec=/x/bin/launcher\n\n[Desktop Entry]\nExec=/opt/dev-3.0/bin/launcher\n";
		expect(readDesktopEntryLauncher(body)).toBe("/opt/dev-3.0/bin/launcher");
		expect(readDesktopEntryLauncher("[Desktop Action new]\nExec=/x/bin/launcher\n")).toBeNull();
	});

	it("re-points only Exec and the old bundle's Icon, keeping every other line", () => {
		const body = [
			"[Desktop Entry]",
			"Name=dev-3.0",
			"Exec=/old/bin/launcher",
			"Icon=/old/Resources/AppIcon.png",
			"X-Custom=keep me",
			"",
			"[Desktop Action new]",
			"Exec=/old/bin/launcher --new",
			"",
		].join("\n");
		const out = repointDesktopEntry(body, { fromRoot: "/old", toRoot: "/new", iconExists: true });
		expect(out.split("\n")).toEqual([
			"[Desktop Entry]",
			"Name=dev-3.0",
			"Exec=/new/bin/launcher",
			"Icon=/new/Resources/AppIcon.png",
			"X-Custom=keep me",
			"",
			"[Desktop Action new]",
			"Exec=/old/bin/launcher --new",
			"",
		]);
		const themed = "[Desktop Entry]\nExec=/old/bin/launcher\nIcon=my-theme-icon\n";
		expect(repointDesktopEntry(themed, { fromRoot: "/old", toRoot: "/new", iconExists: true })).toContain("Icon=my-theme-icon");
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

	it("re-points the reporter's split: entry on the older dev3 gui bundle, newer build in appData/app", () => {
		makeBundle(guiRoot, "1.65.0");
		makeBundle(appDataRoot, "1.66.0");
		writeEntry(`${buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false })}X-Custom=keep\n`);

		expect(fromUpdaterRoot("1.66.0")).toBe("repointed");
		expect(entryLauncher()).toBe(join(appDataRoot, "bin", "launcher"));
		expect(entryBody()).toContain("X-Custom=keep");
		expect(existsSync(join(guiRoot, "bin", "launcher"))).toBe(true);
	});

	it("re-points an entry whose launcher no longer exists", () => {
		makeBundle(appDataRoot, "1.66.0");
		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));

		expect(fromUpdaterRoot("1.66.0")).toBe("repointed");
	});

	it("keeps the entry when its target is the same version or newer", () => {
		makeBundle(appDataRoot, "1.66.0");
		makeBundle(guiRoot, "1.66.0");
		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));
		expect(fromUpdaterRoot("1.66.0")).toBe("not-newer");

		makeBundle(guiRoot, "1.67.0");
		expect(fromUpdaterRoot("1.66.0")).toBe("not-newer");
		expect(entryLauncher()).toBe(join(guiRoot, "bin", "launcher"));
	});

	it("never re-points to a bundle outside Electrobun's appData/app, however new", () => {
		const downloads = join(home, "Downloads", "dev-3.0");
		makeBundle(downloads, "1.70.0");
		makeBundle(guiRoot, "1.65.0");
		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));

		expect(fromUpdaterRoot("1.70.0", { runningRoot: downloads })).toBe("not-updater-root");
		expect(entryLauncher()).toBe(join(guiRoot, "bin", "launcher"));
	});

	it("never re-points from a guest instance", () => {
		makeBundle(guiRoot, "1.65.0");
		makeBundle(appDataRoot, "1.66.0");
		writeEntry(buildLinuxDesktopEntry({ bundleRoot: guiRoot, iconExists: false }));

		expect(fromUpdaterRoot("1.66.0", { hostTaskId: "task-123" })).toBe("guest-instance");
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
