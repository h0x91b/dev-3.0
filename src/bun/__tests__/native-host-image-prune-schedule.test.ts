import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { pruneStagedHostImages } = vi.hoisted(() => ({ pruneStagedHostImages: vi.fn(async () => {}) }));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../native-host-runtime", () => ({ pruneStagedHostImages }));

import { scheduleStartupHostImagePrune, STARTUP_HOST_IMAGE_PRUNE_DELAY_MS } from "../native-host-image-prune-schedule";

describe("scheduleStartupHostImagePrune", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		pruneStagedHostImages.mockClear();
	});

	afterEach(() => vi.useRealTimers());

	it("prunes only after the startup delay", async () => {
		scheduleStartupHostImagePrune();
		await vi.advanceTimersByTimeAsync(STARTUP_HOST_IMAGE_PRUNE_DELAY_MS - 1);
		expect(pruneStagedHostImages).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(pruneStagedHostImages).toHaveBeenCalledTimes(1);
	});
});
