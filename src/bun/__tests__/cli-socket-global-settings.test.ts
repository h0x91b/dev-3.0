import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalSettings, Task } from "../../shared/types";

const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, push: vi.fn() }));
vi.mock("electrobun/bun", () => ({ default: {}, Updater: {}, Utils: {}, PATHS: {} }));
vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {}, suffix: "dylib", ptr: vi.fn(), CString: class {}, JSCallback: class {} }));
vi.mock("../settings", async (importOriginal) => ({
	...await importOriginal<typeof import("../settings")>(),
	loadSettings: vi.fn(async () => state.settings),
	readSettingsFileStrict: vi.fn(() => state.settings),
	saveSettings: vi.fn(async (next: GlobalSettings) => { state.settings = { ...next }; }),
}));
vi.mock("../cli-socket/task-resolution", () => ({ resolveTaskAcrossProjects: vi.fn() }));

import { globalSettingsHandlers } from "../cli-socket/global-settings-commands";
import { resolveTaskAcrossProjects } from "../cli-socket/task-resolution";
import { setPushMessage } from "../rpc-handlers/shared-pure";
import { readSettingsFileStrict, saveSettings } from "../settings";

const get = globalSettingsHandlers["settings.get"]!;
const set = globalSettingsHandlers["settings.set"]!;
const callerIs = (taskType?: Task["taskType"]) => vi.mocked(resolveTaskAcrossProjects).mockResolvedValue(
	{ task: { id: "task-1", taskType }, project: {} } as Awaited<ReturnType<typeof resolveTaskAcrossProjects>>,
);

beforeEach(() => {
	vi.clearAllMocks();
	state.settings = { theme: "dark", telemetryDisabled: true };
	setPushMessage(state.push);
});

describe("settings.get", () => {
	it("reports only the listed switches, absent ones as off", async () => {
		expect(await get({})).toEqual({ statusLineHideUsage: false, statusLineShowAccount: false });
	});
});

describe("settings.set", () => {
	it("changes one key, keeps the rest of the file and pushes the result to open windows", async () => {
		expect(await set({ key: "statusLineHideUsage", value: "on" })).toEqual({ key: "statusLineHideUsage", previous: false, value: true });
		const saved = { theme: "dark", telemetryDisabled: true, statusLineHideUsage: true };
		expect(state.settings).toEqual(saved);
		expect(state.push).toHaveBeenCalledWith("globalSettingsUpdated", saved);
	});

	it("keeps both of two concurrent writes", async () => {
		await Promise.all([set({ key: "statusLineHideUsage", value: true }), set({ key: "statusLineShowAccount", value: true })]);
		expect(state.settings).toMatchObject({ statusLineHideUsage: true, statusLineShowAccount: true });
	});

	it("writes nothing when the value is already set", async () => {
		expect(await set({ key: "statusLineHideUsage", value: false })).toMatchObject({ previous: false, value: false });
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it("refuses to write over an unreadable settings.json, which loads as defaults", async () => {
		vi.mocked(readSettingsFileStrict).mockReturnValueOnce(null);
		await expect(set({ key: "statusLineHideUsage", value: true })).rejects.toThrow(/settings\.json is unreadable/);
		expect(saveSettings).not.toHaveBeenCalled();
		expect(state.push).not.toHaveBeenCalled();
	});

	it("refuses a key off the list and a bad value", async () => {
		await expect(set({ key: "telemetryDisabled", value: "off" })).rejects.toThrow(/Unknown setting "telemetryDisabled"/);
		await expect(set({ key: "statusLineHideUsage", value: "maybe" })).rejects.toThrow(/takes on or off/);
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it("refuses an ordinary task and lets a coordinator through", async () => {
		const params = { key: "statusLineHideUsage", value: true, sourceTaskId: "task-1" };
		callerIs();
		await expect(set(params)).rejects.toThrow(/^global-setting-forbidden: /);
		expect(saveSettings).not.toHaveBeenCalled();
		callerIs("coordinator");
		await expect(set(params)).resolves.toMatchObject({ value: true });
	});
});
