import { appendFileSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { findHarnessSessionFile, readHarnessTranscript as readPage } from "../transcript";

const readHarnessTranscript = async (dir: string, sessionId: string) => (await readPage(dir, sessionId)).messages;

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
	it("reads user and assistant text on the active branch, oldest first", async () => {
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
		expect(await readHarnessTranscript(dir, SESSION)).toEqual([
			{ id: "u1", role: "user", text: "Hello", at: at(1) },
			{ id: "a1", role: "assistant", text: "Hi **there**", at: at(2), model: "fake/fake-text" },
			{ id: "u2", role: "user", text: "Run it", at: at(1) },
			{ id: "a3", role: "assistant", text: "Done.\n\nBye.", at: at(2), model: "fake/fake-text" },
		]);
	});

	it("keeps a failed assistant message with its error, and a stopped one marked as stopped", async () => {
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [], { stopReason: "error", errorMessage: "401 from the provider" }),
			user("u2", "a1", "again"),
			assistant("a2", "u2", [{ type: "text", text: "partial" }], { stopReason: "aborted", errorMessage: "Request was aborted" }),
			user("u3", "a2", "and stop at once"),
			assistant("a3", "u3", [], { stopReason: "aborted" }),
		]);
		expect((await readHarnessTranscript(dir, SESSION)).map(({ id, text, error, stopped }) => ({ id, text, error, stopped }))).toEqual([
			{ id: "u1", text: "go", error: undefined, stopped: undefined },
			{ id: "a1", text: "", error: "401 from the provider", stopped: undefined },
			{ id: "u2", text: "again", error: undefined, stopped: undefined },
			// Stopping is the user's own act, not a failure: no error, whatever pi's message says.
			{ id: "a2", text: "partial", error: undefined, stopped: true },
			{ id: "u3", text: "and stop at once", error: undefined, stopped: undefined },
			{ id: "a3", text: "", error: undefined, stopped: true },
		]);
	});

	it("skips a torn last line, and survives a parent cycle", async () => {
		const dir = session([header, user("u1", "a1", "loop"), assistant("a1", "u1", [{ type: "text", text: "back" }])]);
		appendFileSync(join(findHarnessSessionFile(dir, SESSION) as string), '{"type":"message","id":"torn"');
		expect((await readHarnessTranscript(dir, SESSION)).map((m) => m.id)).toEqual(["u1", "a1"]);
	});

	it("is empty with no session file, and reads the newest of several", async () => {
		const empty = mkdtempSync(join(tmpdir(), "harness-transcript-"));
		expect(await readHarnessTranscript(empty, SESSION)).toEqual([]);
		expect(await readHarnessTranscript(join(empty, "missing"), SESSION)).toEqual([]);
		const dir = session([header, user("old", null, "old")], `2026-12-11T00-00-00-000Z_${SESSION}.jsonl`);
		writeFileSync(join(dir, `2026-12-12T00-00-00-000Z_${SESSION}.jsonl`), `${header}\n${user("new", null, "new")}\n`);
		writeFileSync(join(dir, `2026-12-13T00-00-00-000Z_dev3-other.jsonl`), `${header}\n${user("x", null, "x")}\n`);
		expect((await readHarnessTranscript(dir, SESSION)).map((m) => m.id)).toEqual(["new"]);
	});

	it("ignores an entry outside the tree written last, instead of reading it as the whole conversation", async () => {
		const dir = session([header, user("u1", null, "hi"), assistant("a1", "u1", [{ type: "text", text: "yo" }])]);
		appendFileSync(join(findHarnessSessionFile(dir, SESSION) as string), `${JSON.stringify({ type: "future_root", id: "x", timestamp: at(3) })}\n`);
		expect((await readHarnessTranscript(dir, SESSION)).map((m) => m.id)).toEqual(["u1", "a1"]);
	});

	it("returns only the newest messages and parses no line it skips, however large the session", async () => {
		const toolOutput = "ж".repeat(40_000);
		const lines = [header];
		let parent: string | null = null;
		for (let turn = 0; turn < 200; turn++) {
			lines.push(user(`u${turn}`, parent, `вопрос ${turn}`));
			lines.push(assistant(`c${turn}`, `u${turn}`, [{ type: "toolCall", id: `k${turn}`, name: "bash", arguments: {} }]));
			lines.push(
				JSON.stringify({ type: "message", id: `r${turn}`, parentId: `c${turn}`, timestamp: at(3), message: { role: "toolResult", toolCallId: `k${turn}`, content: [{ type: "text", text: toolOutput }] } }),
			);
			lines.push(assistant(`a${turn}`, `r${turn}`, [{ type: "text", text: `ответ ${turn} ${"й".repeat(turn % 7 === 0 ? 70_000 : 10)}` }]));
			parent = `a${turn}`;
		}
		const dir = session(lines);
		const parse = vi.spyOn(JSON, "parse");
		try {
			const { messages, truncated } = await readPage(dir, SESSION, 50);
			expect(truncated).toBe(true);
			expect(messages).toHaveLength(50);
			expect(messages[0]).toMatchObject({ id: "u175", text: "вопрос 175" });
			expect(messages[47]).toMatchObject({ id: "a198", text: `ответ 198 ${"й".repeat(10)}` });
			const long = messages.find((m) => m.id === "a189")?.text ?? "";
			expect(long.length === 70_010 && long === `ответ 189 ${"й".repeat(70_000)}`).toBe(true);
			// Only the user and assistant entries on the path back to the 50th message: no tool output, no older turn.
			expect(parse.mock.calls.length).toBe(75);
			expect(parse.mock.calls.some(([text]) => String(text).includes('"role":"toolResult"'))).toBe(false);
		} finally {
			parse.mockRestore();
		}
		const whole = await readPage(dir, SESSION, 10_000);
		expect(whole.truncated).toBe(false);
		expect(whole.messages).toHaveLength(400);
	}, 30_000);

	it("copies a line megabytes long about once, not once per chunk read before its start", async () => {
		const big = "з".repeat(6_000_000);
		const dir = session([
			header,
			user("u1", null, big),
			assistant("c1", "u1", [{ type: "toolCall", id: "k", name: "bash", arguments: {} }]),
			JSON.stringify({ type: "message", id: "r1", parentId: "c1", timestamp: at(3), message: { role: "toolResult", toolCallId: "k", content: [{ type: "text", text: big }] } }),
			assistant("a1", "r1", [{ type: "text", text: "done" }]),
		]);
		const fileBytes = statSync(findHarnessSessionFile(dir, SESSION) as string).size;
		const concat = vi.spyOn(Buffer, "concat");
		try {
			const messages = await readHarnessTranscript(dir, SESSION);
			expect(messages.map((m) => [m.id, m.text.length])).toEqual([
				["u1", big.length],
				["a1", 4],
			]);
			// Joining each chunk onto the growing rest of its line copied 2.2 GB here; once per line is ~12 MB.
			const copied = concat.mock.results.reduce((sum, result) => sum + (result.value as Buffer).length, 0);
			expect(copied).toBeLessThan(fileBytes);
		} finally {
			concat.mockRestore();
		}
	}, 30_000);
});
