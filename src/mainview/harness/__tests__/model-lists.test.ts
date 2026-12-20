import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ listHarnessModels: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

import { _resetHarnessModels, cachedHarnessModels, loadHarnessModels } from "../model-lists";

const OPUS = { provider: "anthropic", id: "opus", contextWindow: 200_000 };

describe("harness model lists", () => {
	beforeEach(() => {
		_resetHarnessModels();
		request.listHarnessModels.mockReset();
	});

	it("joins a read already under way and keeps its list for the next caller", async () => {
		request.listHarnessModels.mockResolvedValue([OPUS]);
		const [a, b] = await Promise.all([loadHarnessModels("acc"), loadHarnessModels("acc")]);
		expect(a).toBe(b);
		expect(request.listHarnessModels).toHaveBeenCalledTimes(1);
		expect(cachedHarnessModels("acc")).toEqual([OPUS]);
	});

	it("keeps nothing from a failed read, so the next one asks again", async () => {
		request.listHarnessModels.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([OPUS]);
		await expect(loadHarnessModels("acc")).rejects.toThrow("offline");
		expect(cachedHarnessModels("acc")).toBeNull();
		await expect(loadHarnessModels("acc")).resolves.toEqual([OPUS]);
		expect(request.listHarnessModels).toHaveBeenCalledTimes(2);
	});
});
