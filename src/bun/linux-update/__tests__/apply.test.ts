import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { platform, spawnMock, quitMock, renameHook } = vi.hoisted(() => ({
	renameHook: { fail: null as null | ((from: string, to: string) => boolean) },
	platform: {
		viewsFolder: "",
		appDataFolder: "",
		hash: "cafe0123456789abcdef",
	},
	spawnMock: vi.fn(() => ({ unref: () => {} })),
	quitMock: vi.fn(),
}));

vi.mock("../../electrobun-platform", () => ({
	PATHS: {
		get VIEWS_FOLDER() {
			return platform.viewsFolder;
		},
	},
	Updater: {
		updateInfo: () => ({ hash: platform.hash, version: "1.66.0", updateReady: true }),
		appDataFolder: async () => platform.appDataFolder,
		getLocalInfo: async () => ({ name: "dev-3.0", channel: "stable" }),
	},
	Utils: { quit: quitMock },
}));
vi.mock("../../spawn", () => ({ spawn: spawnMock }));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		renameSync: (from: string, to: string) => {
			if (renameHook.fail?.(from, to)) throw Object.assign(new Error(`EXDEV: rename ${from}`), { code: "EXDEV" });
			return actual.renameSync(from, to);
		},
	};
});

import {
	BundleRollbackError,
	applyLinuxUpdate,
	linuxUpdatePreflight,
	buildLinuxRelaunchCommand,
	installLinuxBundle,
	pruneExtractionFolder,
	resolveLinuxUpdatePaths,
	runningLinuxBundleRoot,
	swapBundleDir,
	type ExtractTar,
} from "../apply";

let home: string;

function makeBundle(root: string, marker: string): void {
	mkdirSync(join(root, "bin"), { recursive: true });
	mkdirSync(join(root, "Resources", "app", "views"), { recursive: true });
	writeFileSync(join(root, "bin", "launcher"), "#!/bin/sh\n");
	writeFileSync(join(root, "bin", "bun"), "");
	writeFileSync(join(root, "Resources", "marker"), marker);
}

/** Stands in for Bun.Archive: lays out what the published tarball holds, `<appName>/…`. */
function fakeExtract(appName = "dev-3.0", marker = "new"): ExtractTar {
	return async (_tar, dest) => {
		makeBundle(join(dest, appName), marker);
		chmodSync(join(dest, appName, "bin", "launcher"), 0o644);
	};
}

const marker = (root: string) => readFileSync(join(root, "Resources", "marker"), "utf-8");

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-linux-update-"));
	spawnMock.mockClear();
	quitMock.mockClear();
	renameHook.fail = null;
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("runningLinuxBundleRoot", () => {
	it("climbs from Resources/app/views to the bundle root", () => {
		expect(runningLinuxBundleRoot("/home/u/.dev3.0/gui/dev-3.0/Resources/app/views")).toBe("/home/u/.dev3.0/gui/dev-3.0");
	});
});

describe("installLinuxBundle", () => {
	let root: string;
	let appData: string;

	beforeEach(() => {
		root = join(home, ".dev3.0", "gui", "dev-3.0");
		appData = join(home, ".local", "share", "dev3.electrobun.dev", "stable");
		makeBundle(root, "old");
		mkdirSync(join(appData, "self-extraction"), { recursive: true });
		writeFileSync(join(appData, "self-extraction", `${platform.hash}.tar`), "tar");
	});

	it("replaces the running bundle in place and leaves no staging behind", async () => {
		const paths = resolveLinuxUpdatePaths(root, appData, platform.hash);
		await installLinuxBundle({ paths, appName: "dev-3.0", extract: fakeExtract() });

		expect(marker(root)).toBe("new");
		expect(statSync(join(root, "bin", "launcher")).mode & 0o111).not.toBe(0);
		expect(existsSync(paths.stagingDir)).toBe(false);
		expect(existsSync(paths.previousDir)).toBe(false);
		expect(existsSync(join(appData, "app"))).toBe(false);
	});

	it("keeps the old bundle when the archive is missing or has no launcher", async () => {
		const paths = resolveLinuxUpdatePaths(root, appData, platform.hash);
		await expect(
			installLinuxBundle({ paths, appName: "dev-3.0", extract: async (_t, dest) => mkdirSync(join(dest, "junk")) }),
		).rejects.toThrow("no app bundle");
		expect(marker(root)).toBe("old");
		expect(existsSync(paths.stagingDir)).toBe(false);

		rmSync(paths.tarPath);
		await expect(installLinuxBundle({ paths, appName: "dev-3.0", extract: fakeExtract() })).rejects.toThrow("missing");
		expect(marker(root)).toBe("old");
	});
});

describe("installLinuxBundle failure paths", () => {
	let root: string;
	let appData: string;

	beforeEach(() => {
		root = join(home, "gui", "dev-3.0");
		appData = join(home, "appdata");
		makeBundle(root, "old");
		mkdirSync(join(appData, "self-extraction"), { recursive: true });
		writeFileSync(join(appData, "self-extraction", `${platform.hash}.tar`), "tar");
	});

	it("sweeps an interrupted attempt's staging and previous dirs, whatever their hash", async () => {
		for (const leftover of [".dev-3.0.update-0000aaaa", ".dev-3.0.previous-1111bbbb"]) {
			mkdirSync(join(home, "gui", leftover, "bin"), { recursive: true });
		}
		mkdirSync(join(home, "gui", ".unrelated"));

		const paths = resolveLinuxUpdatePaths(root, appData, platform.hash);
		await installLinuxBundle({ paths, appName: "dev-3.0", extract: fakeExtract() });

		expect(readdirSync(join(home, "gui")).sort()).toEqual([".unrelated", "dev-3.0"]);
	});

	it("keeps the original error and both bundles when even the rollback rename fails", async () => {
		const paths = resolveLinuxUpdatePaths(root, appData, platform.hash);
		renameHook.fail = (_from, to) => to === root;

		const failure = installLinuxBundle({ paths, appName: "dev-3.0", extract: fakeExtract() });

		await expect(failure).rejects.toBeInstanceOf(BundleRollbackError);
		await failure.catch((err: BundleRollbackError) => {
			expect(String(err.original)).toContain(`EXDEV: rename ${join(paths.stagingDir, "dev-3.0")}`);
			expect(err.message).toContain(paths.previousDir);
		});
		expect(marker(paths.previousDir)).toBe("old");
		expect(marker(join(paths.stagingDir, "dev-3.0"))).toBe("new");
	});
});

describe("linuxUpdatePreflight", () => {
	it("passes a bundle with a launcher the user owns, and names a missing launcher", () => {
		const root = join(home, "dev-3.0");
		makeBundle(root, "old");
		expect(linuxUpdatePreflight(join(root, "Resources", "app", "views"))).toBeNull();
		expect(linuxUpdatePreflight(join(home, "nowhere", "Resources", "app", "views"))).toContain("no launcher");
	});
});

describe("swapBundleDir", () => {
	it("puts the old bundle back when the new one cannot be moved in", () => {
		const root = join(home, "dev-3.0");
		makeBundle(root, "old");
		const previousDir = join(home, ".dev-3.0.previous");

		expect(() => swapBundleDir({ runningRoot: root, newBundle: join(home, "does-not-exist"), previousDir })).toThrow();
		expect(marker(root)).toBe("old");
		expect(existsSync(previousDir)).toBe(false);
	});
});

describe("pruneExtractionFolder", () => {
	it("keeps only the installed tar, the base for the next patch", () => {
		const dir = join(home, "self-extraction");
		mkdirSync(join(dir, "temp-x"), { recursive: true });
		for (const f of ["old.tar", "keep.tar", "latest.tar.zst", "old.patch"]) writeFileSync(join(dir, f), "");

		pruneExtractionFolder(dir, "keep");

		expect(existsSync(join(dir, "keep.tar"))).toBe(true);
		for (const f of ["old.tar", "latest.tar.zst", "old.patch", "temp-x"]) expect(existsSync(join(dir, f))).toBe(false);
	});
});

describe("buildLinuxRelaunchCommand", () => {
	it("starts the launcher once the given process is gone, whatever its path holds", () => {
		const out = join(home, "launched");
		const launcher = join(home, "dir with 'quotes' $x", "launcher");
		mkdirSync(join(launcher, ".."), { recursive: true });
		writeFileSync(launcher, `#!/bin/sh\necho ok > "${out}"\n`);
		chmodSync(launcher, 0o755);
		const gone = spawnSync("true").pid as number;

		const [cmd, ...args] = buildLinuxRelaunchCommand(gone, launcher);
		const result = spawnSync(cmd, args, { encoding: "utf-8" });

		expect(result.status).toBe(0);
		expect(readFileSync(out, "utf-8").trim()).toBe("ok");
	});
});

describe("applyLinuxUpdate (#2553)", () => {
	it("updates the dev3 gui bundle it runs from, not Electrobun's appData copy, then relaunches it", async () => {
		const root = join(home, ".dev3.0", "gui", "dev-3.0");
		const appData = join(home, ".local", "share", "dev3.electrobun.dev", "stable");
		makeBundle(root, "old");
		mkdirSync(join(appData, "self-extraction"), { recursive: true });
		writeFileSync(join(appData, "self-extraction", `${platform.hash}.tar`), "tar");
		platform.viewsFolder = join(root, "Resources", "app", "views");
		platform.appDataFolder = appData;

		await applyLinuxUpdate(fakeExtract());

		expect(marker(root)).toBe("new");
		expect(existsSync(join(appData, "app"))).toBe(false);
		expect(spawnMock).toHaveBeenCalledOnce();
		const [command] = spawnMock.mock.calls[0] as unknown as [string[]];
		expect(command[command.length - 1]).toBe(join(root, "bin", "launcher"));
		expect(command[command.length - 2]).toBe(String(process.pid));
		expect(quitMock).toHaveBeenCalledOnce();
	});

	it("refuses without touching anything when it cannot find its own launcher", async () => {
		platform.viewsFolder = join(home, "nowhere", "Resources", "app", "views");
		platform.appDataFolder = join(home, "appdata");

		await expect(applyLinuxUpdate(fakeExtract())).rejects.toThrow("no launcher");
		expect(spawnMock).not.toHaveBeenCalled();
		expect(quitMock).not.toHaveBeenCalled();
	});
});
