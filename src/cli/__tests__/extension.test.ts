import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionStatusEntry, ExtensionStatusReport } from "../../shared/extension-status";
import { CLI_EXIT_CODE_EXTENSION_PROBLEM, CLI_EXIT_CODE_EXTENSION_WAIT_TIMEOUT } from "../../shared/cli-exit-codes";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { statusExitCode, waitForVerdict } from "../commands/extension";

const entry = (patch: Partial<ExtensionStatusEntry> = {}): ExtensionStatusEntry => ({
	id: "demo", name: "Demo", version: "1.0.0", state: "running", verdict: "ok", codeHash: "a", rendered: [], notRendered: [], ...patch,
});
const report = (...extensions: ExtensionStatusEntry[]): ExtensionStatusReport => ({ enabled: true, lockedBy: null, apiVersion: "1.4.0", extensions });
const pending = entry({ state: "not-loaded", verdict: "pending" });
const broken = entry({ state: "failed", verdict: "problem", failure: { extensionId: "demo", kind: "render", message: "boom", itemId: "demo:main", at: "", lastAt: "", count: 1 } });

/** A clock that only moves when the wait sleeps. */
function fakeClock() {
	let now = 0;
	return { now: () => now, sleep: async (ms: number) => void (now += ms) };
}

let out = "";
beforeEach(() => {
	out = "";
	vi.spyOn(process.stdout, "write").mockImplementation((text) => ((out += String(text)), true));
	vi.spyOn(process.stderr, "write").mockImplementation((text) => ((out += String(text)), true));
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new Error(`exit ${code}`);
	});
});
afterEach(() => vi.restoreAllMocks());

describe("waitForVerdict", () => {
	it("returns a verdict once it has held, not the first good reading", async () => {
		const readings = [pending, entry(), broken];
		const clock = fakeClock();
		const result = await waitForVerdict(async () => report(readings.length > 1 ? readings.shift()! : readings[0]), 10_000, clock);
		expect(result).toEqual({ report: report(broken), timedOut: false });
		expect(clock.now()).toBeLessThan(2_000);
	});
});

describe("dev3 extension status", () => {
	it.each([
		["a broken one", report(broken), undefined, false, CLI_EXIT_CODE_EXTENSION_PROBLEM],
		["one switched off among others", report(entry({ state: "disabled", verdict: "inactive" })), undefined, false, 0],
		["a timeout", report(pending), undefined, true, CLI_EXIT_CODE_EXTENSION_WAIT_TIMEOUT],
	])("exit code for %s", (_name, data, id, timedOut, code) => {
		expect(statusExitCode(data, id, timedOut)).toBe(code);
	});
});

