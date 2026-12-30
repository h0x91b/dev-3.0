import { expect, it } from "vitest";
import { DAMAGED_NOTE, keepHistorySound, soundEntry } from "../sound-history";

type Entry = Record<string, unknown> & { id: string };
const at = "2026-12-29T10:00:00.000Z";
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const reply = (content: unknown): Entry => ({ type: "message", id: "a", timestamp: at, message: { role: "assistant", api: "x", provider: "p", model: "m", stopReason: "toolUse", usage, timestamp: 1, content } });
const result = (content: unknown, more = {}): Entry => ({ type: "message", id: "r", timestamp: at, message: { role: "toolResult", toolCallId: "c1", toolName: "t", isError: false, timestamp: 1, content, ...more } });
const note = { type: "text", text: DAMAGED_NOTE };

function session(entries: Entry[], write: (line: string) => void = () => {}) {
	const manager = {
		fileEntries: entries,
		byId: new Map(entries.map((entry) => [entry.id, entry])),
		_appendEntry(entry: Entry) {
			write(JSON.stringify(entry));
			this.fileEntries.push(entry);
			this.byId.set(entry.id, entry);
		},
	};
	keepHistorySound(manager);
	return manager;
}

it("opens a chat that holds damaged parts, keeping every sound one, its order and its calls", () => {
	const good = result([{ type: "text", text: "fine" }]);
	const { fileEntries, byId } = session([good, result([{ type: "text" }, null, { type: "text", text: "kept" }]), reply([{ type: "toolCall", id: "c1" }]), { ...reply([]), id: "gone", message: null }]);
	expect(fileEntries[0]).toBe(good);
	expect(fileEntries[1].message).toMatchObject({ toolCallId: "c1", content: [note, note, { type: "text", text: "kept" }] });
	expect(fileEntries[2].message).toMatchObject({ content: [{ type: "toolCall", id: "c1", name: "unknown", arguments: {} }], usage });
	expect(fileEntries[3]).toMatchObject({ type: "custom", id: "gone" });
	expect(byId.get("r")).toBe(fileEntries[1]);
});

it("never writes a damaged part, nor lets details that cannot be written end the turn", () => {
	const lines: string[] = [];
	const manager = session([], (line) => lines.push(line));
	const details: Record<string, unknown> = {};
	details.self = details;
	manager._appendEntry(result([{ type: "text", text: null }], { details }));
	manager._appendEntry({ type: "custom_message", id: "m", timestamp: at, customType: "x", content: 7 });
	expect(lines.map((line) => JSON.parse(line)).map((entry) => entry.message?.content ?? entry.content)).toEqual([[note], [note]]);
});

it("passes a full disk on, and leaves an image that is read from its file unread", () => {
	const manager = session([], () => {
		throw Object.assign(new Error("full"), { code: "ENOSPC" });
	});
	expect(() => manager._appendEntry(result([]))).toThrow("full");
	const image = Object.defineProperty({ type: "image", mimeType: "image/png" }, "data", { enumerable: true, get: () => { throw new Error("read"); } });
	const entry = result([image]);
	expect(soundEntry(entry)).toBe(entry);
});
