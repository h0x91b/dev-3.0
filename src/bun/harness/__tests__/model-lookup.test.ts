import { describe, expect, it, vi } from "vitest";
import { modelLookup } from "../model-lookup";

describe("an account's models by name", () => {
	const models = [{ provider: "a", id: "x/1", window: 1 }, { provider: "b", id: "x/1", window: 2 }];
	const runtime = () => ({ getModels: vi.fn(() => models), getModel: vi.fn((provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id)) });

	it("reads pi's list once for a pass over all models, however many lookups it makes", () => {
		const pi = runtime();
		const lookup = modelLookup(pi);
		const windows = lookup.forAll((all) => all.map((model) => lookup.get(model.provider, model.id)?.window));
		expect(windows).toEqual([1, 2]);
		expect(lookup.forAll(() => lookup.get("a", "gone"))).toBeUndefined();
		expect({ lists: pi.getModels.mock.calls.length, lookups: pi.getModel.mock.calls.length }).toEqual({ lists: 2, lookups: 0 });
	});

	it("asks pi anew outside a pass, also after one that threw", () => {
		const pi = runtime();
		const lookup = modelLookup(pi);
		expect(() => lookup.forAll(() => { throw new Error("stop"); })).toThrow("stop");
		expect(lookup.get("b", "x/1")?.window).toBe(2);
		expect(pi.getModel).toHaveBeenCalledTimes(1);
	});
});
