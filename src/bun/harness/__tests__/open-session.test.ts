import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openStoredSession } from "../open-session";
import type { HarnessSessionCost } from "../protocol";

let dir = "";
const file = () => join(dir, "2026-12-25T00-00-00-000Z_dev3-chat.jsonl");
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-open-session-"));
	writeFileSync(file(), `${JSON.stringify({ type: "session", version: 3, id: "dev3-chat", timestamp: "2026-12-25T00:00:00.000Z", cwd: dir })}\n`);
	appendFileSync(file(), `${JSON.stringify({ type: "message", id: "00000001", parentId: null, timestamp: "2026-12-25T00:00:01.000Z", message: { role: "user", content: "SECRET words", timestamp: 1 } })}\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("opening a stored session", () => {
	it("parses the file inside the load window, so a long one never reads as a hung worker", async () => {
		const steps: string[] = [];
		const manager = { open: (path: string, at: string) => (steps.push("open"), SessionManager.open(path, at)) };
		const window = async <T>(load: () => Promise<T>) => {
			steps.push("window opens");
			try {
				return await load();
			} finally {
				steps.push("window closes");
			}
		};
		const session = await openStoredSession(manager, file(), dir, window);
		expect(steps).toEqual(["window opens", "open", "window closes"]);
		expect(session.getSessionId()).toBe("dev3-chat");
		steps.length = 0;
		await expect(openStoredSession({ open: () => { throw new Error("torn"); } }, file(), dir, window)).rejects.toThrow("torn");
		expect(steps).toEqual(["window opens", "window closes"]);
	});

	it("says what it cost in sizes, and nothing of what the chat holds", async () => {
		const opened = vi.fn<(cost: HarnessSessionCost) => void>();
		await openStoredSession(SessionManager, file(), dir, (load) => load(), opened);
		expect(opened).toHaveBeenCalledWith({ bytes: expect.any(Number), entries: 2, openMs: expect.any(Number), heapMb: expect.any(Number) });
		expect(opened.mock.calls[0][0].bytes).toBeGreaterThan(200);
	});
});
