import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIMPLIFY_VIEW_PRESET_IDS } from "../hideable-controls";
import { applySimplifyViewPreset, getHiddenControls, hideControl, isControlHidden, isSimplifyViewApplied, restoreControl, setHiddenControlsForTests, syncHiddenControlsFromGlobalSettings, unapplySimplifyViewPreset } from "../hidden-controls";
import { syncGlobalSettingsCache } from "../global-settings-cache";
import { DEFAULT_GLOBAL_SETTINGS } from "../components/global-settings/utils";

const saveGlobalSettings = vi.fn().mockResolvedValue(undefined);
vi.mock("../rpc", () => ({ api: { request: { saveGlobalSettings: (...args: unknown[]) => saveGlobalSettings(...args) } } }));

beforeEach(() => {
	saveGlobalSettings.mockClear();
	setHiddenControlsForTests([]);
	syncGlobalSettingsCache({ ...DEFAULT_GLOBAL_SETTINGS });
});

describe("hidden-controls registry", () => {
	it("is a no-op before the settings cache has ever synced", () => {
		syncGlobalSettingsCache(null as never); // simulate "never synced" without touching module internals
		hideControl("builtin:runtime.scripts");
		// The id still lands in the reactive set (announce runs regardless);
		// only the RPC persistence is skipped when there is nothing to merge into.
		expect(saveGlobalSettings).not.toHaveBeenCalled();
	});
});

describe("task-header ids", () => {
	it("reads a pre-registry name as its registry id, and keeps the old name on disk for older versions", async () => {
		syncHiddenControlsFromGlobalSettings({ hiddenControls: ["tmux-pane-controls", "setup-dev-server", "stats-nav"] });
		expect(getHiddenControls()).toEqual(new Set(["builtin:session.pane-controls", "builtin:runtime.dev-server-setup", "stats-nav"]));
		await restoreControl("builtin:session.pane-controls");
		const saved = saveGlobalSettings.mock.calls[saveGlobalSettings.mock.calls.length - 1]![0];
		expect(saved.personalHiddenControls).toEqual(["builtin:runtime.dev-server-setup", "stats-nav", "setup-dev-server"]);
		expect(saved.hiddenControls).toEqual(["builtin:runtime.dev-server-setup", "stats-nav", "setup-dev-server"]);
	});
});

describe("Simplify View preset", () => {
	it("unapplying removes exactly the preset's ids, keeping any other manual hide", () => {
		setHiddenControlsForTests(["some-other-manual-hide"]);
		applySimplifyViewPreset();
		unapplySimplifyViewPreset();
		for (const id of SIMPLIFY_VIEW_PRESET_IDS) expect(isControlHidden(id)).toBe(false);
		expect(getHiddenControls().has("some-other-manual-hide")).toBe(true);
	});
});

describe("personal choices across interface modes", () => {
	it("preserves a personal preset hide across repeated switches and restart sync", async () => {
		await hideControl("builtin:session.bug-hunters");
		await applySimplifyViewPreset();
		await unapplySimplifyViewPreset();
		expect(getHiddenControls()).toEqual(new Set(["builtin:session.bug-hunters"]));
		const saved = saveGlobalSettings.mock.calls[saveGlobalSettings.mock.calls.length - 1]![0];
		syncHiddenControlsFromGlobalSettings(saved);
		await applySimplifyViewPreset();
		await unapplySimplifyViewPreset();
		expect(getHiddenControls()).toEqual(new Set(["builtin:session.bug-hunters"]));
	});

	it("rolls back a rejected mode save and reports failure to the caller", async () => {
		saveGlobalSettings.mockRejectedValueOnce(new Error("offline"));
		expect(await applySimplifyViewPreset()).toBe(false);
		expect(isSimplifyViewApplied()).toBe(false);
		expect(getHiddenControls().size).toBe(0);
	});
});
