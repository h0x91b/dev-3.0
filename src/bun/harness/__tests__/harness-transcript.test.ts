import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findHarnessSessionFile, readHarnessTranscript } from "../transcript";

const SESSION = "dev3-t1";
const at = (n: number) => `2026-12-12T00:00:0${n}.000Z`;
const header = JSON.stringify({ type: "session", version: 3, id: "s", timestamp: at(0), cwd: "/wt" });
const user = (id: string, parentId: string | null, content: unknown, n = 1) =>
	JSON.stringify({ type: "message", id, parentId, timestamp: at(n), message: { role: "user", content, timestamp: 0 } });
const assistant = (id: string, parentId: string, content: unknown, extra: object = {}, n = 2) =>
	JSON.stringify({
		type: "message",
		id,
		parentId,
		timestamp: at(n),
		message: { role: "assistant", content, provider: "fake", model: "fake-text", stopReason: "stop", ...extra },
	});

function session(lines: string[], name = `2026-12-12T00-00-00-000Z_${SESSION}.jsonl`): string {
	const dir = mkdtempSync(join(tmpdir(), "harness-transcript-"));
	writeFileSync(join(dir, name), `${lines.join("\n")}\n`);
	return dir;
}

describe("harness transcript", () => {
	it("reads user and assistant text on the active branch, oldest first", () => {
		const dir = session([
			header,
			JSON.stringify({ type: "message", id: "sys", parentId: null, timestamp: at(0), message: { role: "system", content: "", sections: {} } }),
			user("u1", "sys", "Hello"),
			assistant("a1", "u1", [{ type: "text", text: "Hi **there**" }]),
			// An abandoned branch from u1: not on the path to the newest entry.
			assistant("a-old", "u1", [{ type: "text", text: "abandoned" }]),
			user("u2", "a1", [{ type: "text", text: "Run it" }, { type: "image", data: "x", mimeType: "image/png" }]),
			assistant("a2", "u2", [{ type: "toolCall", id: "c", name: "bash", arguments: {} }]),
			JSON.stringify({ type: "message", id: "r", parentId: "a2", timestamp: at(3), message: { role: "toolResult", toolCallId: "c", content: [{ type: "text", text: "out" }] } }),
			assistant("a3", "r", [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Done." }, { type: "text", text: "Bye." }]),
		]);
		expect(readHarnessTranscript(dir, SESSION)).toEqual([
			{ id: "u1", role: "user", text: "Hello", at: at(1) },
			{ id: "a1", role: "assistant", text: "Hi **there**", at: at(2), model: "fake/fake-text" },
			{ id: "u2", role: "user", text: "Run it", at: at(1) },
			{ id: "a3", role: "assistant", text: "Done.\n\nBye.", at: at(2), model: "fake/fake-text" },
		]);
	});

	it("keeps a failed or aborted assistant message, with its error", () => {
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [], { stopReason: "error", errorMessage: "401 from the provider" }),
			user("u2", "a1", "again"),
			assistant("a2", "u2", [{ type: "text", text: "partial" }], { stopReason: "aborted" }),
		]);
		expect(readHarnessTranscript(dir, SESSION).map(({ id, text, error }) => ({ id, text, error }))).toEqual([
			{ id: "u1", text: "go", error: undefined },
			{ id: "a1", text: "", error: "401 from the provider" },
			{ id: "u2", text: "again", error: undefined },
			{ id: "a2", text: "partial", error: "aborted" },
		]);
	});

	it("skips a torn last line, and survives a parent cycle", () => {
		const dir = session([header, user("u1", "a1", "loop"), assistant("a1", "u1", [{ type: "text", text: "back" }])]);
		appendFileSync(join(findHarnessSessionFile(dir, SESSION) as string), '{"type":"message","id":"torn"');
		expect(readHarnessTranscript(dir, SESSION).map((m) => m.id)).toEqual(["u1", "a1"]);
	});

	it("is empty with no session file, and reads the newest of several", () => {
		const empty = mkdtempSync(join(tmpdir(), "harness-transcript-"));
		expect(readHarnessTranscript(empty, SESSION)).toEqual([]);
		expect(readHarnessTranscript(join(empty, "missing"), SESSION)).toEqual([]);
		const dir = session([header, user("old", null, "old")], `2026-12-11T00-00-00-000Z_${SESSION}.jsonl`);
		writeFileSync(join(dir, `2026-12-12T00-00-00-000Z_${SESSION}.jsonl`), `${header}\n${user("new", null, "new")}\n`);
		writeFileSync(join(dir, `2026-12-13T00-00-00-000Z_dev3-other.jsonl`), `${header}\n${user("x", null, "x")}\n`);
		expect(readHarnessTranscript(dir, SESSION).map((m) => m.id)).toEqual(["new"]);
	});
});
