import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalSettings } from "../../shared/types";

const getGlobalSettings = vi.fn();
const saveGlobalSettings = vi.fn();
vi.mock("../rpc", () => ({
	api: {
		request: {
			getGlobalSettings: (...args: unknown[]) => getGlobalSettings(...args),
			saveGlobalSettings: (...args: unknown[]) => saveGlobalSettings(...args),
		},
	},
}));
vi.mock("../toast", () => ({ toast: { error: vi.fn() } }));

const stored: GlobalSettings = {
	defaultAgentId: "builtin-claude",
	defaultConfigId: "claude-auto-opus55-medium",
	taskSortOrder: "newest-first",
	updateChannel: "stable",
	theme: "light",
	tipsDisabled: true,
};

beforeEach(() => {
	vi.resetModules();
	getGlobalSettings.mockReset().mockResolvedValue(stored);
	saveGlobalSettings.mockReset().mockResolvedValue(undefined);
});

describe("patchGlobalSettings", () => {
	it("merges a patch fired before the first sync into the host's settings", async () => {
		const { patchGlobalSettings } = await import("../global-settings-cache");

		await expect(patchGlobalSettings({ hiddenControls: ["bug-hunters"] })).resolves.toBe(true);

		expect(saveGlobalSettings).toHaveBeenCalledWith({ ...stored, hiddenControls: ["bug-hunters"] });
	});
});

