import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import type { ExtensionStatusEntry, ExtensionStatusReport } from "../../shared/extension-status";
import { CLI_EXIT_CODE_EXTENSION_PROBLEM, CLI_EXIT_CODE_EXTENSION_WAIT_TIMEOUT, CLI_EXIT_CODE_USAGE_ERROR } from "../../shared/cli-exit-codes";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { sendRequest } from "../socket-client";
import { handleExtension, handleExtensionOffline, selfExecArgs, statusExitCode, waitForVerdict } from "../commands/extension";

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

const status = (positional: string[] = [], flags: Record<string, string> = {}) => handleExtension("status", { positional, flags }, "/tmp/test.sock");
const answer = (data: ExtensionStatusReport) => vi.mocked(sendRequest).mockResolvedValue({ id: "1", ok: true, data });

describe("waitForVerdict", () => {
	it("returns a verdict once it has held, not the first good reading", async () => {
		const readings = [pending, entry(), broken];
		const clock = fakeClock();
		const result = await waitForVerdict(async () => report(readings.length > 1 ? readings.shift()! : readings[0]), 10_000, clock);
		expect(result).toEqual({ report: report(broken), timedOut: false });
		expect(clock.now()).toBeLessThan(2_000);
	});

	it("gives up at the deadline and says so", async () => {
		const clock = fakeClock();
		expect(await waitForVerdict(async () => report(pending), 3_000, clock)).toEqual({ report: report(pending), timedOut: true });
		expect(clock.now()).toBe(3_000);
	});
});

describe("dev3 extension status", () => {
	it("exits 0 when all is well and prints what was never shown", async () => {
		answer(report(entry({ notRendered: ["demo:side"] })));
		await expect(status()).rejects.toThrow("exit 0");
		expect(out).toContain("not shown yet: demo:side");
	});

	it.each([
		["a broken one", report(broken), undefined, false, CLI_EXIT_CODE_EXTENSION_PROBLEM],
		["a named one that is not installed", report(), "demo", false, CLI_EXIT_CODE_EXTENSION_PROBLEM],
		["a named one that is switched off", report(entry({ state: "disabled", verdict: "inactive" })), "demo", false, CLI_EXIT_CODE_EXTENSION_PROBLEM],
		["one switched off among others", report(entry({ state: "disabled", verdict: "inactive" })), undefined, false, 0],
		["one still pending", report(pending), undefined, false, 0],
		["a timeout", report(pending), undefined, true, CLI_EXIT_CODE_EXTENSION_WAIT_TIMEOUT],
		["a timeout beside a broken one", report(pending, broken), undefined, true, CLI_EXIT_CODE_EXTENSION_PROBLEM],
	])("exit code for %s", (_name, data, id, timedOut, code) => {
		expect(statusExitCode(data, id, timedOut)).toBe(code);
	});

	it("--json is the whole report for the named extension", async () => {
		answer(report(broken, entry({ id: "other" })));
		await expect(status(["demo"], { json: "true" })).rejects.toThrow(`exit ${CLI_EXIT_CODE_EXTENSION_PROBLEM}`);
		expect(JSON.parse(out).extensions).toEqual([broken]);
	});

	it.each([[{ timeout: "5" }], [{ wait: "true", timeout: "0" }], [{ wait: "true", timeout: "999" }], [{ wait: "5" }]] as Record<string, string>[][])("refuses %o", async (flags) => {
		await expect(status([], flags)).rejects.toThrow(`exit ${CLI_EXIT_CODE_USAGE_ERROR}`);
	});

	it("knows only its three subcommands", async () => {
		await expect(handleExtension("validate", { positional: [], flags: {} }, "/tmp/test.sock")).rejects.toThrow(`exit ${CLI_EXIT_CODE_USAGE_ERROR}`);
	});
});

describe("dev3 extension types and dev", () => {
	it("prints the types to stdout", async () => {
		await handleExtensionOffline("types", { positional: [], flags: {} });
		expect(out).toContain("export interface ExtensionPlugin");
	});

	it("refuses a folder without a manifest, and a conversation that is not a file", async () => {
		const dir = `${process.env.DEV3_TEST_ROOT}/extension-cli`;
		mkdirSync(dir, { recursive: true });
		await expect(handleExtensionOffline("dev", { positional: [dir], flags: {} })).rejects.toThrow(`exit ${CLI_EXIT_CODE_USAGE_ERROR}`);
		expect(out).toContain("has no dev3-extension.json");
		writeFileSync(`${dir}/dev3-extension.json`, "{}");
		await expect(handleExtensionOffline("dev", { positional: [dir], flags: { conversation: `${dir}/none.json` } })).rejects.toThrow(`exit ${CLI_EXIT_CODE_USAGE_ERROR}`);
		expect(out).toContain("--conversation needs a JSON file");
	});

	it("starts its host the same way it was started itself", () => {
		expect(selfExecArgs(["bun", "/repo/main.ts", "extension"], "/usr/bin/bun", ["x"])).toEqual(["/repo/main.ts", "x"]);
		expect(selfExecArgs(["dev3", "/$bunfs/root/dev3", "extension"], "/usr/local/bin/dev3", ["x"])).toEqual(["x"]);
	});
});
