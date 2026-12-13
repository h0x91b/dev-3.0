import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const buildInfo = vi.hoisted(() => ({ BUILD_ELECTROBUN_VERSION: "1.18.1" }));
vi.mock("../../shared/build-info.generated", () => buildInfo);
vi.mock("../tmux", () => ({
	tmux: {
		binaryPath: vi.fn(() => "/bundle/tmux"),
		probeVersion: vi.fn(),
	},
}));

import { tmux } from "../tmux";
import { getRuntimeVersions } from "../runtime-versions";

describe("getRuntimeVersions", () => {
	const savedHeadless = process.env.DEV3_HEADLESS;

	beforeEach(() => {
		vi.clearAllMocks();
		delete process.env.DEV3_HEADLESS;
		buildInfo.BUILD_ELECTROBUN_VERSION = "1.18.1";
	});
	afterEach(() => {
		if (savedHeadless === undefined) delete process.env.DEV3_HEADLESS;
		else process.env.DEV3_HEADLESS = savedHeadless;
	});

	it("reports the running Bun, the installed Electrobun and the selected tmux binary", async () => {
		vi.mocked(tmux.probeVersion).mockResolvedValue("tmux 3.6a");
		expect(await getRuntimeVersions()).toEqual({
			bun: Bun.version,
			electrobun: "1.18.1",
			tmux: "3.6a",
		});
		expect(tmux.probeVersion).toHaveBeenCalledWith("/bundle/tmux");
	});

	it("omits Electrobun when running headless (dev3 remote has no Electrobun shell)", async () => {
		process.env.DEV3_HEADLESS = "1";
		vi.mocked(tmux.probeVersion).mockResolvedValue("tmux 3.6a");
		const versions = await getRuntimeVersions();
		expect(versions).not.toHaveProperty("electrobun");
		expect(versions.tmux).toBe("3.6a");
	});

	it("omits tmux when the binary does not answer -V", async () => {
		vi.mocked(tmux.probeVersion).mockResolvedValue(undefined);
		expect(await getRuntimeVersions()).not.toHaveProperty("tmux");
	});

	it("omits Electrobun when the build recorded no version (dependencies were not installed)", async () => {
		buildInfo.BUILD_ELECTROBUN_VERSION = "";
		vi.mocked(tmux.probeVersion).mockResolvedValue("tmux 3.6a");
		expect(await getRuntimeVersions()).not.toHaveProperty("electrobun");
	});
});
