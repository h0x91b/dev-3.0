import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Electrobun's real Updater.checkForUpdate() overwrites its in-memory state
// with the parsed remote update.json, which only contains {version, hash} —
// so every check wipes the `updateReady` flag (issue #813). These mocks
// reproduce that exact behavior so the tests exercise the real failure mode.
const { mockUpdater, markQuitConfirmed, buildInfo } = vi.hoisted(() => ({
	buildInfo: { updatesDisabled: false },
	mockUpdater: {
		localInfo: {
			version: vi.fn(async () => "1.29.0"),
			hash: vi.fn(async () => "aaaa1111aaaa1111"),
			channel: vi.fn(async () => "stable"),
		},
		updateInfo: vi.fn(),
		checkForUpdate: vi.fn(),
		downloadUpdate: vi.fn(),
		applyUpdate: vi.fn(),
		getStatusHistory: vi.fn(() => [] as { status: string; message: string; details?: object }[]),
		onStatusChange: vi.fn(),
	},
	markQuitConfirmed: vi.fn(),
}));

vi.mock("../electrobun-platform", () => ({
	Updater: mockUpdater,
	Utils: {},
	PATHS: {},
}));
vi.mock("../quit-manager", () => ({ markQuitConfirmed }));
const { applyLinuxUpdate, linuxUpdatePreflight } = vi.hoisted(() => ({
	applyLinuxUpdate: vi.fn(),
	linuxUpdatePreflight: vi.fn((): string | null => null),
}));
vi.mock("../linux-update/apply", () => ({ applyLinuxUpdate, linuxUpdatePreflight }));
// DEV3_DISABLE_UPDATES=1 is baked in at build time; a getter lets one describe flip it.
vi.mock("../../shared/build-info.generated", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../shared/build-info.generated")>()),
	BUILD_CHANNEL: "dev",
	get UPDATES_DISABLED() {
		return buildInfo.updatesDisabled;
	},
}));

import { applyUpdate, downloadUpdateForChannel, checkForUpdateWithChannel, startAutoCheck, markUpdateReady, resetReadyUpdateForTests, isUpdateAlreadyReady, shouldRemindAboutReadyUpdate, shouldAnnounceDownload, READY_REMINDER_INTERVAL_MS, updatesDisabled } from "../updater";

/** Remote state as Electrobun's checkForUpdate() returns it: no updateReady. */
const remoteState = {
	version: "1.30.0",
	hash: "bbbb2222bbbb2222",
	updateAvailable: true,
	updateReady: undefined as boolean | undefined,
	error: "",
};

// downloadUpdateForChannel records the downloaded version in module state (the
// #1072 re-download guard) — reset it so tests stay independent.
// A successful Electrobun apply ends in quit(), which kills the process and never returns.
// The mock stands in for that with a rejection, so "reached quit" is observable.
const QUIT = new Error("process exited via quit()");

function setPlatform(platform: NodeJS.Platform, execPath = process.execPath) {
	Object.defineProperty(process, "platform", { value: platform, configurable: true });
	Object.defineProperty(process, "execPath", { value: execPath, configurable: true });
}
const realPlatform = process.platform;
const realExecPath = process.execPath;

// Electrobun's own apply runs on macOS only; its pre-flight walks the bundle around
// process.execPath, so the default is a writable fake bundle that passes it.
const fakeMacBundle = join(mkdtempSync(join(tmpdir(), "dev3-updater-")), "dev-3.0.app");
mkdirSync(join(fakeMacBundle, "Contents", "MacOS"), { recursive: true });
const fakeMacExecPath = join(fakeMacBundle, "Contents", "MacOS", "bun");
beforeEach(() => {
	resetReadyUpdateForTests();
	setPlatform("darwin", fakeMacExecPath);
});
afterEach(() => setPlatform(realPlatform, realExecPath));
afterAll(() => rmSync(dirname(fakeMacBundle), { recursive: true, force: true }));

describe("applyUpdate", () => {
	let ready: boolean;

	beforeEach(() => {
		vi.clearAllMocks();
		mockUpdater.applyUpdate.mockRejectedValue(QUIT);
		mockUpdater.getStatusHistory.mockReturnValue([]);
		ready = false;
		mockUpdater.updateInfo.mockImplementation(() => ({ ...remoteState, updateReady: ready }));
		// checkForUpdate can never restore updateReady — update.json has no such field
		mockUpdater.checkForUpdate.mockImplementation(async () => {
			ready = false;
			return { ...remoteState };
		});
		// downloadUpdate finds the tar on disk (or re-downloads) and re-marks ready
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			ready = true;
		});
	});

	it("re-validates the downloaded artifact even when updateReady is already true", async () => {
		// A newer release may have shipped since the download: the ready flag is
		// stale and Electrobun's applyUpdate would silently no-op on the missing
		// tar. The repair download must always run before applying.
		ready = true;

		await expect(applyUpdate()).rejects.toBe(QUIT);

		expect(mockUpdater.downloadUpdate).toHaveBeenCalledOnce();
		expect(mockUpdater.applyUpdate).toHaveBeenCalledOnce();
		const dlOrder = mockUpdater.downloadUpdate.mock.invocationCallOrder[0];
		const applyOrder = mockUpdater.applyUpdate.mock.invocationCallOrder[0];
		expect(dlOrder).toBeLessThan(applyOrder);
	});

	it("throws and does not restart when the repair download fails to produce a ready update", async () => {
		ready = false;
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			// download failed — ready flag stays false
		});

		await expect(applyUpdate()).rejects.toThrow("Update not ready");

		expect(mockUpdater.applyUpdate).not.toHaveBeenCalled();
		expect(markQuitConfirmed).not.toHaveBeenCalled();
	});

	it("reports Electrobun's swallowed swap error instead of resolving into an endless Restarting…", async () => {
		// Electrobun's macOS applyUpdate catches a failed rmSync/renameSync, emits an
		// "error" status and RETURNS — the UI used to keep spinning forever.
		mockUpdater.applyUpdate.mockResolvedValue(undefined);
		mockUpdater.getStatusHistory.mockReturnValue([
			{ status: "applying", message: "Starting update installation..." },
			{ status: "replacing-app", message: "Removing old version..." },
			{
				status: "error",
				message: "Failed to replace app: EACCES: permission denied",
				details: { errorMessage: "EACCES: permission denied, rmdir '/Applications/dev-3.0.app'" },
			},
		]);

		await expect(applyUpdate()).rejects.toThrow("EACCES: permission denied, rmdir '/Applications/dev-3.0.app'");
	});

	it("refuses before downloading anything when macOS runs the app from App Translocation", async () => {
		setPlatform("darwin", "/private/var/folders/xy/T/AppTranslocation/0A1B/d/dev-3.0.app/Contents/MacOS/bun");

		await expect(applyUpdate()).rejects.toThrow("App Translocation");

		expect(mockUpdater.downloadUpdate).not.toHaveBeenCalled();
		expect(mockUpdater.applyUpdate).not.toHaveBeenCalled();
		expect(markQuitConfirmed).not.toHaveBeenCalled();
	});
});

describe("applyUpdate on Linux (#2553)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setPlatform("linux");
		mockUpdater.updateInfo.mockImplementation(() => ({ ...remoteState, updateReady: true }));
		mockUpdater.downloadUpdate.mockResolvedValue(undefined);
		applyLinuxUpdate.mockRejectedValue(QUIT);
		linuxUpdatePreflight.mockReturnValue(null);
	});

	it("swaps the running bundle itself and never lets Electrobun install into {appDataFolder}/app", async () => {
		await expect(applyUpdate()).rejects.toBe(QUIT);

		expect(applyLinuxUpdate).toHaveBeenCalledOnce();
		expect(mockUpdater.applyUpdate).not.toHaveBeenCalled();
		expect(markQuitConfirmed).toHaveBeenCalledOnce();
	});

	it("refuses a bundle it cannot replace before opening the quit gate or downloading", async () => {
		linuxUpdatePreflight.mockReturnValueOnce("dev3 cannot replace itself: /opt/dev-3.0 is not writable by this user.");

		await expect(applyUpdate()).rejects.toThrow("/opt/dev-3.0 is not writable");

		expect(markQuitConfirmed).not.toHaveBeenCalled();
		expect(mockUpdater.downloadUpdate).not.toHaveBeenCalled();
		expect(applyLinuxUpdate).not.toHaveBeenCalled();
	});
});

describe("downloadUpdateForChannel (same channel)", () => {
	let ready: boolean;

	beforeEach(() => {
		vi.clearAllMocks();
		ready = false;
		mockUpdater.updateInfo.mockImplementation(() => ({ ...remoteState, updateReady: ready }));
		mockUpdater.checkForUpdate.mockImplementation(async () => {
			ready = false;
			return { ...remoteState };
		});
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			ready = true;
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("never polls readiness via checkForUpdate — that call itself wipes the flag", async () => {
		vi.useFakeTimers();
		// Ready flag appears only after one poll interval (slow propagation)
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			setTimeout(() => {
				ready = true;
			}, 400);
		});

		const promise = downloadUpdateForChannel("stable", vi.fn());
		await vi.advanceTimersByTimeAsync(2000);
		const result = await promise;

		expect(result.ok).toBe(true);
		// Exactly one check (the initial state-populating one) — polling must
		// use updateInfo(), because checkForUpdate resets updateReady.
		expect(mockUpdater.checkForUpdate).toHaveBeenCalledOnce();
	});
});

describe("updater single-flight lock", () => {
	it("applyUpdate waits for an in-flight download instead of racing it", async () => {
		vi.clearAllMocks();
		mockUpdater.applyUpdate.mockRejectedValue(QUIT);
		let ready = false;
		mockUpdater.updateInfo.mockImplementation(() => ({ ...remoteState, updateReady: ready }));
		mockUpdater.checkForUpdate.mockImplementation(async () => {
			ready = false;
			return { ...remoteState };
		});

		let releaseDownload!: () => void;
		const firstDownload = new Promise<void>((resolve) => {
			releaseDownload = () => {
				ready = true;
				resolve();
			};
		});
		mockUpdater.downloadUpdate.mockImplementationOnce(() => firstDownload);
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			ready = true;
		});

		const downloadPromise = downloadUpdateForChannel("stable", vi.fn());
		// Let the download reach the blocked downloadUpdate() call
		await new Promise((r) => setTimeout(r, 10));

		const applyPromise = applyUpdate();
		await new Promise((r) => setTimeout(r, 10));

		// While the download is blocked, apply must not have restarted the app
		expect(mockUpdater.applyUpdate).not.toHaveBeenCalled();

		releaseDownload();
		await downloadPromise;
		await expect(applyPromise).rejects.toBe(QUIT);

		expect(mockUpdater.applyUpdate).toHaveBeenCalledOnce();
	});
});

describe("ready-update guard (issue #1072)", () => {
	let ready: boolean;

	beforeEach(() => {
		vi.clearAllMocks();
		ready = false;
		mockUpdater.localInfo.channel.mockResolvedValue("stable");
		mockUpdater.updateInfo.mockImplementation(() => ({ ...remoteState, updateReady: ready }));
		mockUpdater.checkForUpdate.mockImplementation(async () => {
			ready = false;
			return { ...remoteState };
		});
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			ready = true;
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("does not record the build when the download fails, so the next check retries", async () => {
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			// download failed — ready flag stays false
		});
		vi.useFakeTimers();

		const promise = downloadUpdateForChannel("stable", vi.fn());
		await vi.advanceTimersByTimeAsync(120_000);
		const result = await promise;

		expect(result.ok).toBe(false);
		expect(isUpdateAlreadyReady("bbbb2222bbbb2222")).toBe(false);
	});

	it("keeps the previous ready build when a replacement download fails", async () => {
		markUpdateReady("aaaa0000aaaa0000", "1.29.0", 1_000);
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			// download failed — ready flag stays false
		});
		vi.useFakeTimers();

		const promise = downloadUpdateForChannel("stable", vi.fn());
		await vi.advanceTimersByTimeAsync(120_000);
		const failed = await promise;
		vi.useRealTimers();

		expect(failed.ok).toBe(false);
		expect(isUpdateAlreadyReady("aaaa0000aaaa0000")).toBe(true);
		expect(shouldRemindAboutReadyUpdate(1_000 + READY_REMINDER_INTERVAL_MS)).toBe(true);

		mockUpdater.downloadUpdate.mockImplementation(async () => {
			ready = true;
		});
		const retried = await downloadUpdateForChannel("stable", vi.fn());

		expect(retried.replacedReady).toBe(true);
		expect(shouldAnnounceDownload(retried.replacedReady, 1_000 + READY_REMINDER_INTERVAL_MS + 1)).toBe(false);
	});
});

describe("startAutoCheck", () => {
	const STARTUP_DELAY_MS = 10_000;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubEnv("DEV3_TELEMETRY", "on");
		vi.stubEnv("DO_NOT_TRACK", undefined);
		resetReadyUpdateForTests();
		mockUpdater.localInfo.channel.mockResolvedValue("stable");
		mockUpdater.localInfo.version.mockResolvedValue("1.29.0");
		vi.spyOn(globalThis, "fetch").mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ version: "1.30.0", hash: "bbbb2222bbbb2222" }),
		} as unknown as Response);
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("downloads a newer release even while an older one is ready", async () => {
		const onUpdate = vi.fn();
		markUpdateReady("bbbb2222bbbb2222", "1.30.0");
		vi.mocked(globalThis.fetch).mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ version: "1.31.0", hash: "cccc3333cccc3333" }),
		} as unknown as Response);

		startAutoCheck(async () => "stable", onUpdate, vi.fn());
		await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);

		expect(onUpdate).toHaveBeenCalledWith("1.31.0", undefined);
	});
});

describe("updatesDisabled", () => {
	it("disables updates on the dev channel and on builds made with DEV3_DISABLE_UPDATES=1", () => {
		expect(updatesDisabled("dev", false)).toBe(true);
		expect(updatesDisabled("prod", true)).toBe(true);
		expect(updatesDisabled("prod", false)).toBe(false);
		expect(updatesDisabled("stable", false)).toBe(false);
	});
});

describe("build-time update opt-out (DEV3_DISABLE_UPDATES=1)", () => {

	beforeEach(() => {
		vi.clearAllMocks();
		buildInfo.updatesDisabled = true;
		mockUpdater.localInfo.channel.mockResolvedValue("stable");
	});

	afterEach(() => {
		buildInfo.updatesDisabled = false;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("check never reaches the network on a stable build, and download refuses the built-in updater", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");

		const result = await checkForUpdateWithChannel("stable");

		expect(result.updateAvailable).toBe(false);
		expect(result.devBuild).toBe(true);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(mockUpdater.checkForUpdate).not.toHaveBeenCalled();

		// downloadUpdateForChannel refuses before touching the built-in updater.
		const download = await downloadUpdateForChannel("stable", vi.fn());
		expect(download.ok).toBe(false);
		expect(mockUpdater.checkForUpdate).not.toHaveBeenCalled();
		expect(mockUpdater.downloadUpdate).not.toHaveBeenCalled();
	});
});
