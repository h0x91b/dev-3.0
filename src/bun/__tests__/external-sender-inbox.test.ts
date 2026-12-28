import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-inbox-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home }));
const watchers = vi.hoisted(() => ({ opened: 0, closed: 0 }));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const watch = (...args: Parameters<typeof fs.watch>) => {
		const watcher = fs.watch(...args);
		watchers.opened += 1;
		watcher.once("close", () => { watchers.closed += 1; });
		return watcher;
	};
	return { ...fs, watch };
});
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskAcrossProjects: vi.fn(async (id: string) =>
		id === "worker-task" ? { project: { id: "proj-1" }, task: { id: "worker-task", seq: 26, title: "Worker", projectId: "proj-1" } } : null),
}));

import { type SenderInboxItem, parseSenderInboxRow } from "../../shared/external-senders";
import { postToSenderInbox, pruneSenderInbox, resetSenderInboxPruneState, resetSenderLeases, senderInboxDir, waitForSenderItems } from "../external-sender-inbox";
import { externalSenderHandlers } from "../cli-socket/external-sender-commands";

const SENDER = "openclaw:home:main";
const dir = () => senderInboxDir(SENDER);

function reply(body = "done", extra: Partial<SenderInboxItem> = {}) {
	return { fromTaskId: "worker-task", fromSeq: 26, fromProjectId: "proj-1", subject: "result", body, ...extra };
}

function stamp(d: Date): string {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function rowsOf(file: string) {
	return readFileSync(file, "utf8").split("\n").map(parseSenderInboxRow).filter(Boolean);
}

beforeEach(() => {
	rmSync(`${home}/external-senders`, { recursive: true, force: true });
	writeFileSync(`${home}/external-senders.json`, JSON.stringify({ senders: { [SENDER]: { label: "OpenClaw" } } }));
	resetSenderInboxPruneState();
	resetSenderLeases();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("post and wait", () => {
	it("stores a reply under the colon-free slug, 0600, and hands it straight back", async () => {
		const item = postToSenderInbox(SENDER, reply("hello", { inReplyTo: "m-1" }));
		expect(dir()).toMatch(/external-senders\/openclaw__home__main$/);
		const file = `${dir()}/${stamp(new Date())}.jsonl`;
		expect(statSync(file).mode & 0o777).toBe(0o600);
		const result = await waitForSenderItems(SENDER, { timeoutMs: 5_000 });
		expect(result.items).toEqual([expect.objectContaining({ id: item.id, body: "hello", inReplyTo: "m-1" })]);
		expect(result.cursor).toMatch(/^\d{4}-\d{2}-\d{2}:\d+$/);
		expect(result.more).toBe(false);
	});

	it("skips what the cursor already covered, while a null cursor sees every unacked item again, and rejects a cursor it never handed out", async () => {
		postToSenderInbox(SENDER, reply("one"));
		const first = await waitForSenderItems(SENDER, {});
		postToSenderInbox(SENDER, reply("two"));
		const next = await waitForSenderItems(SENDER, { cursor: first.cursor });
		expect(next.items.map((i) => i.body)).toEqual(["two"]);
		const again = await waitForSenderItems(SENDER, { cursor: null });
		expect(again.items.map((i) => i.body)).toEqual(["one", "two"]);
		await expect(waitForSenderItems(SENDER, { cursor: "garbage" })).rejects.toThrow(/Invalid inbox cursor/);
	});
});

describe("parking", () => {
	it("resolves when ANOTHER instance appends to the shared file", async () => {
		const parked = waitForSenderItems(SENDER, { timeoutMs: 10_000 });
		await new Promise((r) => setTimeout(r, 50));
		// A second app version writes the row itself; no in-process wake-up exists for it.
		const row = { v: 1, kind: "item", id: "other-instance-1", at: new Date().toISOString(), ...reply("from elsewhere") };
		mkdirSync(dir(), { recursive: true });
		appendFileSync(`${dir()}/${stamp(new Date())}.jsonl`, `${JSON.stringify(row)}\n`);
		const result = await parked;
		expect(result.items.map((i) => i.id)).toEqual(["other-instance-1"]);
	});

	it("keeps one directory watcher for the whole wait and closes it at the end", async () => {
		Object.assign(watchers, { opened: 0, closed: 0 });
		const result = await waitForSenderItems(SENDER, { timeoutMs: 1_200 });
		expect(result.items).toEqual([]);
		await vi.waitFor(() => expect(watchers).toEqual({ opened: 1, closed: 1 }));
	});
});

describe("limits", () => {
	it("writes a pruned row before deleting a day-file past 30 days, reports it once, then moves the cursor past it", async () => {
		mkdirSync(dir(), { recursive: true });
		const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
		const oldFile = `${dir()}/${stamp(old)}.jsonl`;
		writeFileSync(oldFile, `${JSON.stringify({ v: 1, kind: "item", id: "ancient", at: old.toISOString(), ...reply() })}\n`);
		pruneSenderInbox(SENDER);
		// The pruned row is written before the day-file past 30 days is deleted.
		expect(existsSync(oldFile)).toBe(false);
		expect(rowsOf(`${dir()}/${stamp(new Date())}.jsonl`)).toEqual([expect.objectContaining({ kind: "pruned", day: stamp(old), unacked: 1 })]);
		const first = await waitForSenderItems(SENDER, { timeoutMs: 300 });
		expect(first.items).toEqual([]);
		expect(first.pruned).toEqual([expect.objectContaining({ day: stamp(old), unacked: 1 })]);
		const next = await waitForSenderItems(SENDER, { cursor: first.cursor });
		expect(next).toEqual({ items: [], cursor: first.cursor, more: false });
	});

	it("returns an item that lands during a cursorless wait's last poll instead of skipping it", async () => {
		vi.useFakeTimers();
		const parked = waitForSenderItems(SENDER, { timeoutMs: 1_500 });
		await vi.advanceTimersByTimeAsync(1_200);
		// Appended by another instance: no local wake-up, caught only by the final scan.
		const row = { v: 1, kind: "item", id: "late-row", at: new Date().toISOString(), ...reply("late") };
		appendFileSync(`${dir()}/${stamp(new Date())}.jsonl`, `${JSON.stringify(row)}\n`);
		await vi.advanceTimersByTimeAsync(400);
		expect((await parked).items.map((i) => i.id)).toEqual(["late-row"]);
	});
});

describe("socket handlers", () => {
	it("refuses an unregistered sender on every handler", async () => {
		for (const method of ["sender.post", "sender.wait", "sender.ack"]) {
			await expect(externalSenderHandlers[method]({ senderId: "ghost", clientId: "c", ids: ["x"], sourceTaskId: "worker-task", text: "t", subject: "s" }))
				.rejects.toThrow(/^Unknown external sender/);
		}
	});
});
