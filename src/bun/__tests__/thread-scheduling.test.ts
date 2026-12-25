import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { info, warn } = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info, warn, error: vi.fn() }) }));

import { bindThreadScheduling, raiseAppThread, type ThreadScheduling } from "../thread-scheduling";

describe("app thread scheduling", () => {
	beforeEach(() => {
		info.mockReset();
		warn.mockReset();
	});

	it.each(["linux", "win32"] as const)("binds nothing on %s", async (platform) => {
		expect(await bindThreadScheduling(platform)).toBeNull();
		raiseAppThread(null);
		expect(info).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
	});

	it("says in the log whether the raise worked", () => {
		const scheduling = (ok: boolean): ThreadScheduling => ({ threadId: "7", raise: () => ok, thread: () => ({ cpuMs: 1, priority: 47, maxPriority: 63 }), footprintMb: () => 1 });
		raiseAppThread(scheduling(true));
		expect(info).toHaveBeenCalledWith(expect.any(String), { priority: 47 });
		expect(warn).not.toHaveBeenCalled();
		raiseAppThread(scheduling(false));
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("is raised by the desktop entry", () => {
		expect(readFileSync(resolve(__dirname, "../index.ts"), "utf8")).toMatch(/^raiseAppThread\(threadScheduling\);$/m);
	});
});
