import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ listHarnessModels: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

import { _resetHarnessModels, cachedHarnessModels, harnessModelLists, loadHarnessModels } from "../model-lists";

const OPUS = { provider: "anthropic", id: "opus", contextWindow: 200_000 };

describe("harness model lists", () => {
	beforeEach(() => {
		_resetHarnessModels();
		request.listHarnessModels.mockReset();
	});

	it("keeps nothing from a failed read, so the next one asks again", async () => {
		request.listHarnessModels.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([OPUS]);
		await expect(loadHarnessModels("acc")).rejects.toThrow("offline");
		expect(cachedHarnessModels("acc")).toBeNull();
		await expect(loadHarnessModels("acc")).resolves.toEqual([OPUS]);
		expect(request.listHarnessModels).toHaveBeenCalledTimes(2);
	});

	const account = (id: string) => ({ id, label: id, signedIn: true });
	const statusOf = (id: string) => harnessModelLists([account(id)])[0].status;

	it("drops an answer asked for before the accounts changed and reads the account again", async () => {
		let late!: (list: unknown[]) => void;
		request.listHarnessModels.mockImplementationOnce(() => new Promise((resolve) => (late = resolve))).mockResolvedValue([OPUS]);
		const read = loadHarnessModels("acc");
		window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged"));
		late([{ provider: "openai", id: "someone-elses" }]);
		await expect(read).resolves.toEqual([OPUS]);
		expect(cachedHarnessModels("acc")).toEqual([OPUS]);
	});

	it("keeps naming a model from the old list after the accounts changed, but routes nothing on it", async () => {
		request.listHarnessModels.mockResolvedValue([OPUS]);
		await loadHarnessModels("acc");
		window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged"));
		expect(cachedHarnessModels("acc")).toEqual([OPUS]);
		expect(statusOf("acc")).toBe("loading");
	});
});

