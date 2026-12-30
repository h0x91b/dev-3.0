import { describe, expect, it, vi } from "vitest";
import { clearToStop } from "../commands/remote-stop-gate";

const server = { pid: 4242, socketPath: "/s" };
const build = { name: "Build", elapsedMs: 60_000, task: null };

/** `answers`: what `remote.stopWait` says, poll by poll; the server is gone after them. */
function world({ choice = "", running = [build], answers = [] as { waiting: boolean; commands: unknown[] }[] } = {}) {
	const left = [...answers];
	const request = vi.fn(async (method: string) => ({ ok: true, data: method === "remote.restartCommands" ? { commands: running } : method === "remote.stopWait" ? left.shift() : {} }));
	const ask = vi.fn(async () => choice);
	return { request, ask, given: { terminal: true, ask, request, alive: () => left.length > 0, print: () => {}, pollMs: 1 } };
}

describe("stopping a remote server that runs agents' commands", () => {
	it("waits for them on Enter, and keeps the server when the user or the app calls it off", async () => {
		const waits = world({ answers: [{ waiting: true, commands: [build] }, { waiting: true, commands: [] }] });
		expect(await clearToStop(server, "stop", 1_000, waits.given)).toBe("gone");
		expect(waits.request).toHaveBeenCalledWith("remote.stopWhenDone", { cliPid: process.pid });
		expect(await clearToStop(server, "restart", 1_000, world({ answers: [{ waiting: false, commands: [build] }, { waiting: false, commands: [] }] }).given)).toBe("kept");
		const cancelled = world({ choice: "c" });
		expect(await clearToStop(server, "stop", 1_000, cancelled.given)).toBe("kept");
		expect(cancelled.request).toHaveBeenCalledOnce();
	});

	it("holds up no script, no server without such commands and none that does not answer", async () => {
		for (const given of [{ ...world().given, terminal: false }, world({ running: [] }).given, { ...world().given, request: async () => { throw new Error("no answer"); } }]) {
			expect(await clearToStop(server, "stop", 1_000, given)).toBe("signal");
		}
		expect(await clearToStop(server, "stop", 1_000, world({ choice: "n" }).given)).toBe("signal");
	});
});
