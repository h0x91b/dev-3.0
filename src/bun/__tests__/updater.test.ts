import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
	get UPDATES_DISABLED() {
		return buildInfo.updatesDisabled;
	},
}));

import { BUILD_ORDER } from "../../shared/build-info.generated";
import {
	applyUpdate,
	attachUpdaterStatusFeed,
	describeReturnedApply,
	macBundleReplaceBlocker,
	resetUpdaterStatusFeedForTests,
	downloadUpdateForChannel,
	checkForUpdateWithChannel,
	startAutoCheck,
	markUpdateReady,
	resetReadyUpdateForTests,
	isUpdateAlreadyReady,
	shouldRemindAboutReadyUpdate,
	shouldAnnounceDownload,
	READY_REMINDER_INTERVAL_MS,
	updatesDisabled,
	onUpdaterDownloadProgress,
} from "../updater";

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

	it("recovers when updateReady was wiped by a later checkForUpdate (issue #813)", async () => {
		ready = false;

		await expect(applyUpdate()).rejects.toBe(QUIT);

		expect(mockUpdater.downloadUpdate).toHaveBeenCalled();
		expect(mockUpdater.applyUpdate).toHaveBeenCalledOnce();
		expect(markQuitConfirmed).toHaveBeenCalledOnce();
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

	it("propagates a repair download crash without restarting", async () => {
		ready = false;
		mockUpdater.downloadUpdate.mockRejectedValue(new Error("network down"));

		await expect(applyUpdate()).rejects.toThrow("network down");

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

describe("describeReturnedApply", () => {
	it("names a vetoed restart, the step it stopped at, or an empty history", () => {
		// The swap completed but quit was vetoed: a restart problem, not a failure.
		expect(describeReturnedApply([{ status: "complete", message: "Update complete" }])).toContain(
			"could not restart itself",
		);
		expect(describeReturnedApply([{ status: "extracting", message: "Extracting" }])).toContain('"extracting"');
		expect(describeReturnedApply([])).toContain("without reporting why");
	});
});

describe("macBundleReplaceBlocker", () => {
	let root: string;
	// Root ignores permission bits, so the not-writable case cannot be set up there.
	const isRoot = process.getuid?.() === 0;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-bundle-"));
		mkdirSync(join(root, "dev-3.0.app", "Contents", "Resources"), { recursive: true });
	});

	afterEach(() => {
		chmodSync(join(root, "dev-3.0.app", "Contents"), 0o755);
		rmSync(root, { recursive: true, force: true });
	});

	it("passes a bundle the user fully owns, and flags App Translocation without touching the disk", () => {
		expect(macBundleReplaceBlocker(join(root, "dev-3.0.app"))).toBeNull();
		expect(macBundleReplaceBlocker("/private/var/folders/a/T/AppTranslocation/X/d/dev-3.0.app")).toContain(
			"/Applications",
		);
	});

	it.skipIf(isRoot)("names the first directory rmSync would choke on", () => {
		chmodSync(join(root, "dev-3.0.app", "Contents"), 0o555);

		expect(macBundleReplaceBlocker(join(root, "dev-3.0.app"))).toContain(join(root, "dev-3.0.app", "Contents"));
	});
});

describe("attachUpdaterStatusFeed", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetUpdaterStatusFeedForTests();
	});

	afterEach(() => onUpdaterDownloadProgress(null));

	it("subscribes once to Electrobun's status feed", () => {
		attachUpdaterStatusFeed();
		attachUpdaterStatusFeed();

		expect(mockUpdater.onStatusChange).toHaveBeenCalledOnce();
	});

	function feedWith(listener: (status: string, progress?: number) => void) {
		onUpdaterDownloadProgress(listener);
		attachUpdaterStatusFeed();
		const feed = mockUpdater.onStatusChange.mock.calls[0][0] as (entry: object) => void;
		return (status: string, progress?: number) =>
			feed({ status, message: "", details: progress === undefined ? {} : { progress } });
	}

	it("forwards the real download percent once per integer change and ignores 100", () => {
		const listener = vi.fn();
		const emit = feedWith(listener);

		emit("download-progress", 0);
		emit("download-progress", 0);
		emit("download-progress", 41.6);
		emit("download-progress", 42);
		emit("download-progress");
		emit("decompressing", 50);
		emit("download-progress", 100);

		expect(listener.mock.calls).toEqual([["downloading", 0], ["downloading", 42]]);
	});

	it("resets the dedupe on download-starting, so a second download reports from 0 again", () => {
		const listener = vi.fn();
		const emit = feedWith(listener);

		emit("download-progress", 0);
		emit("download-starting");
		emit("download-progress", 0);

		expect(listener.mock.calls).toEqual([["downloading", 0], ["downloading", 0]]);
	});

	it("announces a download without Content-Length once, unmeasured", () => {
		const listener = vi.fn();
		const emit = feedWith(listener);

		emit("download-starting");
		emit("download-progress");
		emit("download-progress");
		emit("download-progress", 100);

		expect(listener.mock.calls).toEqual([["downloading", 0]]);
	});

	it("ends the download on download-complete and reports errors", () => {
		const listener = vi.fn();
		const emit = feedWith(listener);

		emit("download-progress", 100);
		emit("download-complete");
		emit("error");

		expect(listener.mock.calls).toEqual([["complete", 100], ["error"]]);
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

	it("reports ok when the download marks the update ready", async () => {
		const onProgress = vi.fn();

		const result = await downloadUpdateForChannel("stable", onProgress);

		expect(result.ok).toBe(true);
		expect(onProgress).toHaveBeenCalledWith("complete", 100);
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

describe("dev channel guard", () => {
	// Running from source builds the app on the "dev" channel. Electrobun's
	// built-in updater disables updates on dev: checkForUpdate() early-returns
	// WITHOUT initializing its module-level updateInfo, so a later
	// downloadUpdate() dereferences undefined ("updateInfo.error = …") and
	// throws a TypeError. Our flow must never reach that call on dev.
	beforeEach(() => {
		vi.clearAllMocks();
		mockUpdater.localInfo.channel.mockResolvedValue("dev");
		mockUpdater.checkForUpdate.mockImplementation(async () => {
			throw new TypeError("undefined is not an object (evaluating 'updateInfo.error = ...')");
		});
		mockUpdater.downloadUpdate.mockImplementation(async () => {
			throw new TypeError("undefined is not an object (evaluating 'updateInfo.error = ...')");
		});
	});

	afterEach(() => {
		mockUpdater.localInfo.channel.mockResolvedValue("stable");
		vi.restoreAllMocks();
	});

	it("check reports devBuild without the network, and download refuses the built-in updater", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");

		const result = await checkForUpdateWithChannel("stable");

		expect(result.devBuild).toBe(true);
		expect(result.updateAvailable).toBe(false);
		expect(fetchSpy).not.toHaveBeenCalled();

		// downloadUpdateForChannel refuses to touch the built-in updater on dev.
		const result2 = await downloadUpdateForChannel("stable", vi.fn());
		expect(result2.ok).toBe(false);
		expect(result2.error).toMatch(/dev/i);
		// The crashing Electrobun calls must never run.
		expect(mockUpdater.checkForUpdate).not.toHaveBeenCalled();
		expect(mockUpdater.downloadUpdate).not.toHaveBeenCalled();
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

	it("remembers the downloaded build so the same build is not fetched again", async () => {
		await downloadUpdateForChannel("stable", vi.fn());

		expect(isUpdateAlreadyReady("bbbb2222bbbb2222")).toBe(true);
		// A different build is not "already downloaded".
		expect(isUpdateAlreadyReady("cccc3333cccc3333")).toBe(false);
		expect(isUpdateAlreadyReady(undefined)).toBe(false);
	});

	it("reports whether the download replaced a ready build, and keeps the reminder clock", async () => {
		markUpdateReady("aaaa0000aaaa0000", "1.29.0", 1_000);

		const replaced = await downloadUpdateForChannel("stable", vi.fn());

		expect(replaced.replacedReady).toBe(true);
		// The new build inherits remindedAt=1_000: the reminder fires on the old cadence.
		expect(shouldRemindAboutReadyUpdate(1_000 + READY_REMINDER_INTERVAL_MS - 1)).toBe(false);
		expect(shouldRemindAboutReadyUpdate(1_000 + READY_REMINDER_INTERVAL_MS)).toBe(true);
	});

	it("reports a first download as not replacing anything", async () => {
		const first = await downloadUpdateForChannel("stable", vi.fn());

		expect(first.replacedReady).toBe(false);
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

	it("reminds about a downloaded update only once per reminder interval, and never with nothing downloaded", () => {
		expect(shouldRemindAboutReadyUpdate(Date.now() + READY_REMINDER_INTERVAL_MS)).toBe(false);
		markUpdateReady("bbbb2222bbbb2222", "1.30.0", 1_000);

		expect(shouldRemindAboutReadyUpdate(1_000)).toBe(false);
		expect(shouldRemindAboutReadyUpdate(1_000 + READY_REMINDER_INTERVAL_MS)).toBe(true);
		// The reminder just fired — the next check must stay silent.
		expect(shouldRemindAboutReadyUpdate(1_000 + READY_REMINDER_INTERVAL_MS + 1)).toBe(false);
		expect(shouldRemindAboutReadyUpdate(1_000 + 2 * READY_REMINDER_INTERVAL_MS + 1)).toBe(true);
	});
});

describe("shouldAnnounceDownload", () => {
	it("announces a first download", () => {
		expect(shouldAnnounceDownload(false, 1_000)).toBe(true);
	});

	it("keeps a replacement silent inside the reminder interval", () => {
		markUpdateReady("bbbb2222bbbb2222", "1.30.0", 1_000);

		expect(shouldAnnounceDownload(true, 1_000 + 1)).toBe(false);
		expect(shouldAnnounceDownload(true, 1_000 + READY_REMINDER_INTERVAL_MS - 1)).toBe(false);
	});

	it("announces a replacement once the interval elapses, then goes silent again", () => {
		markUpdateReady("bbbb2222bbbb2222", "1.30.0", 1_000);

		expect(shouldAnnounceDownload(true, 1_000 + READY_REMINDER_INTERVAL_MS)).toBe(true);
		expect(shouldAnnounceDownload(true, 1_000 + READY_REMINDER_INTERVAL_MS + 1)).toBe(false);
	});
});

describe("startAutoCheck", () => {
	const STARTUP_DELAY_MS = 10_000;
	const CHECK_INTERVAL_MS = 30 * 60 * 1000;

	beforeEach(() => {
		vi.clearAllMocks();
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
		vi.restoreAllMocks();
	});

	it("asks for a download when nothing is downloaded yet", async () => {
		const onUpdate = vi.fn();
		const onRemind = vi.fn();

		startAutoCheck(async () => "stable", onUpdate, onRemind);
		await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);

		expect(onUpdate).toHaveBeenCalledWith("1.30.0", undefined);
		expect(onRemind).not.toHaveBeenCalled();
	});

	it("skips the download for a build already waiting for restart", async () => {
		const onUpdate = vi.fn();
		const onRemind = vi.fn();
		markUpdateReady("bbbb2222bbbb2222", "1.30.0");

		startAutoCheck(async () => "stable", onUpdate, onRemind);
		await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS + CHECK_INTERVAL_MS);

		expect(onUpdate).not.toHaveBeenCalled();
	});

	it("re-prompts the postponed update once the reminder interval elapses", async () => {
		const onUpdate = vi.fn();
		const onRemind = vi.fn();
		markUpdateReady("bbbb2222bbbb2222", "1.30.0");

		startAutoCheck(async () => "stable", onUpdate, onRemind);
		// First checks stay silent, then one crosses the reminder interval.
		await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS + READY_REMINDER_INTERVAL_MS + CHECK_INTERVAL_MS);

		expect(onUpdate).not.toHaveBeenCalled();
		expect(onRemind).toHaveBeenCalledWith("1.30.0", undefined);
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

	describe("on the canary channel", () => {
		const remoteCanary = (buildOrder: number, sha: string) =>
			vi.mocked(globalThis.fetch).mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({
					version: `1.66.0+canary.${sha.slice(0, 7)}`,
					hash: `${sha}${sha}`,
					buildOrder,
				}),
			} as unknown as Response);

		beforeEach(() => {
			mockUpdater.localInfo.channel.mockResolvedValue("canary");
			mockUpdater.localInfo.version.mockResolvedValue("1.66.0");
			markUpdateReady("cccc3333cccc3333", "1.66.0+canary.cccc333");
		});

		it("re-downloads a newer build that shares the ready build's major.minor.patch", async () => {
			const onUpdate = vi.fn();
			remoteCanary(BUILD_ORDER + 2, "bbbb1111");

			startAutoCheck(async () => "canary", onUpdate, vi.fn());
			await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);

			expect(onUpdate).toHaveBeenCalledWith("1.66.0+canary.bbbb111", undefined);
		});

		it("does not re-download the canary build that is already ready", async () => {
			const onUpdate = vi.fn();
			remoteCanary(BUILD_ORDER + 1, "cccc3333");

			startAutoCheck(async () => "canary", onUpdate, vi.fn());
			await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);

			expect(onUpdate).not.toHaveBeenCalled();
		});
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
	const STARTUP_DELAY_MS = 10_000;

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

	it("startAutoCheck skips every scheduled check", async () => {
		vi.useFakeTimers();
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const onUpdate = vi.fn();

		startAutoCheck(async () => "stable", onUpdate, vi.fn());
		await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);

		expect(onUpdate).not.toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
