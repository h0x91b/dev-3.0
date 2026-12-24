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

	it("keeps no list past a pass: a sign-in, a new model or a changed window shows at the next look", () => {
		let now = [{ provider: "a", id: "x", window: 1 }];
		const lookup = modelLookup({ getModels: () => now, getModel: (provider: string, id: string) => now.find((model) => model.provider === provider && model.id === id) });
		const all = () => lookup.forAll((models) => models.map((model) => lookup.get(model.provider, model.id)));
		expect(all()).toEqual(now);
		now = [{ provider: "a", id: "x", window: 2 }, { provider: "b", id: "y", window: 3 }];
		expect([lookup.get("a", "x")?.window, lookup.get("b", "y")?.window]).toEqual([2, 3]);
		expect(all()).toEqual(now);
		now = [];
		expect(lookup.get("a", "x")).toBeUndefined();
		expect(all()).toEqual([]);
	});
});
