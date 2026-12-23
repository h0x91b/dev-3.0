import { describe, expect, it } from "vitest";
import type { ExtensionStatusEntry } from "../../../shared/extension-status";
import { RELOAD_TIMEOUT_MS, ReloadTracker } from "../reload-tracker";

const entry = (patch: Partial<ExtensionStatusEntry>): ExtensionStatusEntry => ({
	id: "demo", name: "Demo", version: "1.0.0", state: "running", verdict: "ok", codeHash: null, rendered: [], notRendered: [], ...patch,
});
const failure = { extensionId: "demo", kind: "render", message: "boom", itemId: "demo:main", at: "", lastAt: "", count: 1 } as const;
const failed = entry({ state: "failed", verdict: "problem", failure });

/** Feeds the same reading every 100 ms and returns every verdict it caused. */
function run(tracker: ReloadTracker, reading: ExtensionStatusEntry, from: number, to: number, windows = 1) {
	const verdicts = [];
	for (let now = from; now <= to; now += 100) {
		const verdict = tracker.observe({ entry: reading, windows, now });
		if (verdict) verdicts.push(verdict);
	}
	return verdicts;
}

describe("one outcome per version", () => {
	it("is ok only once the target view was drawn and stayed up, and only once", () => {
		const tracker = new ReloadTracker();
		tracker.begin("demo:main");
		expect(run(tracker, entry({}), 0, 2000)).toEqual([]);
		expect(run(tracker, entry({ rendered: ["demo:main"] }), 2100, 9000)).toEqual([{ kind: "outcome", result: "ok" }]);
	});

	it("a view that draws and then crashes in its first effects is a failure, not an ok", () => {
		const tracker = new ReloadTracker();
		tracker.begin("demo:main");
		expect(run(tracker, entry({ rendered: ["demo:main"] }), 0, 300)).toEqual([]);
		expect(run(tracker, failed, 400, 2000)).toEqual([{ kind: "outcome", result: "failed", failure }]);
	});

	it("reports a crash after the outcome once, separately", () => {
		const tracker = new ReloadTracker();
		tracker.begin(null);
		run(tracker, entry({}), 0, 1000);
		expect(run(tracker, failed, 1100, 5000)).toEqual([{ kind: "late-failure", failure }]);
	});

	it("does not count time with no window open towards the timeout", () => {
		const tracker = new ReloadTracker();
		tracker.begin("demo:main");
		const pending = entry({ state: "not-loaded", verdict: "pending" });
		expect(run(tracker, pending, 0, RELOAD_TIMEOUT_MS * 3, 0)).toEqual([]);
		expect(run(tracker, pending, RELOAD_TIMEOUT_MS * 3, RELOAD_TIMEOUT_MS * 5)).toEqual([expect.objectContaining({ result: "timeout" })]);
	});

	it("waits longer for conversation items, but never requires them", () => {
		const tracker = new ReloadTracker();
		tracker.begin(null, ["demo:card"]);
		expect(run(tracker, entry({}), 0, 2000)).toEqual([]);
		expect(run(tracker, entry({}), 2100, 4000)).toEqual([{ kind: "outcome", result: "ok" }]);
	});
});
