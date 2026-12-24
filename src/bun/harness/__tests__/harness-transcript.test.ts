import { appendFileSync, mkdirSync, mkdtempSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { clipToolArgs, fitTranscriptBudget, SHORTENED_LIMIT, TRANSCRIPT_BODY_BUDGET, THINKING_LIMIT, TOOL_PATCH_LIMIT, TOOL_TEXT_LIMIT, toolResultView } from "../tool-view";
import { LEGACY_ASK_USER_BATCH_REASON, LEGACY_ASK_USER_SHOWN } from "../ask-user";
import { tokensOf } from "../context-tokens";
import { CANCELLED_TOOL_REASON } from "../tool-abort";
import { QUESTION_NOTE_TYPE } from "../question-note";
import { APPROVAL_MESSAGE_TYPE, CHANGED_AFTER_APPROVAL_REASON, DENIED_BATCH_REASON, DENIED_REASON, NEVER_ASKED_REASON, PARKED_BATCH_REASON, PARKED_REASON, TOOL_REPLACED_REASON } from "../approvals";
import { readHarnessUsage } from "../session-usage";
import { collapseSkillCommand, findHarnessSessionFile, findSubagentSessionFile, liveSubagentSessionFile, readHarnessTranscript as readPage, readHarnessTranscriptFile, readUserMessageImage, readUserMessageText, subagentFileIn, withoutQuestionCuts } from "../transcript";
import { SUBAGENT_DIR } from "../protocol";
import { THINKING_TIMES_FILE } from "../thinking-times";

const readHarnessTranscript = async (dir: string, sessionId: string) => (await readPage(dir, sessionId)).messages;
/** A message's text: the user's as typed, an assistant's text blocks joined. */
const plain = (message: HarnessTranscriptMessage) =>
	message.role === "user" ? message.text : message.role === "compaction" ? "[compaction]" : message.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n\n");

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
	it("reads the active branch oldest first, with thinking, and each tool call carrying its result", async () => {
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
			assistant("a3", "r", [
				{ type: "thinking", thinking: "hmm" },
				{ type: "thinking", thinking: "[Reasoning redacted]", redacted: true, thinkingSignature: "opaque" },
				{ type: "text", text: "Done." },
				{ type: "text", text: "Bye." },
			]),
		]);
		expect(await readHarnessTranscript(dir, SESSION)).toEqual([
			{ id: "u1", role: "user", text: "Hello", at: at(1) },
			{ id: "a1", role: "assistant", blocks: [{ kind: "text", text: "Hi **there**" }], at: at(2), model: "fake/fake-text" },
			{ id: "u2", role: "user", text: "Run it", images: [{ index: 0, mimeType: "image/png" }], at: at(1) },
			{
				id: "a2",
				role: "assistant",
				blocks: [{ kind: "tool", id: "c", name: "bash", args: {}, result: { text: "out", isError: false } }],
				at: at(2),
				model: "fake/fake-text",
			},
			{
				id: "a3",
				role: "assistant",
				blocks: [
					{ kind: "thinking", text: "hmm" },
					{ kind: "thinking", text: "", redacted: true },
					{ kind: "text", text: "Done." },
					{ kind: "text", text: "Bye." },
				],
				at: at(2),
				model: "fake/fake-text",
			},
		]);
	});

	it("leaves a tool with no result yet open, and clips a huge result, an image and an edit's patch for the wire", async () => {
		const huge = "x".repeat(TOOL_TEXT_LIMIT * 3);
		const toolResult = (id: string, parentId: string, toolCallId: string, content: unknown, extra: object = {}) =>
			JSON.stringify({ type: "message", id, parentId, timestamp: at(3), message: { role: "toolResult", toolCallId, content, ...extra } });
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [
				{ type: "toolCall", id: "big", name: "bash", arguments: { command: "yes", timeout: 5 } },
				{ type: "toolCall", id: "img", name: "read", arguments: { path: "shot.png" } },
				{ type: "toolCall", id: "ed", name: "edit", arguments: { path: "a.ts", content: huge } },
				{ type: "toolCall", id: "open", name: "bash", arguments: { command: "sleep 9" } },
				{ type: "toolCall", id: "big-ed", name: "edit", arguments: { path: "b.ts" } },
			]),
			toolResult("r1", "a1", "big", [{ type: "text", text: huge }], { isError: true }),
			toolResult("r2", "r1", "img", [{ type: "text", text: "Read image" }, { type: "image", data: "AAAA".repeat(1000), mimeType: "image/png" }]),
			toolResult("r3", "r2", "ed", [{ type: "text", text: "Edited" }], { details: { patch: "--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n", diff: "x" } }),
			toolResult("r4", "r3", "big-ed", [{ type: "text", text: "Edited" }], { details: { patch: `+${"y".repeat(TOOL_PATCH_LIMIT * 2)}` } }),
		]);
		const [, reply] = await readHarnessTranscript(dir, SESSION);
		const tools = reply.role === "assistant" ? reply.blocks : [];
		const [big, img, ed, open, bigEdit] = tools as Extract<(typeof tools)[number], { kind: "tool" }>[];
		expect(big.result?.isError).toBe(true);
		expect(big.result?.text.length).toBeLessThan(TOOL_TEXT_LIMIT + 100);
		expect(big.result?.text).toMatch(/characters not shown/);
		expect(big.args).toEqual({ command: "yes", timeout: 5 });
		expect(img.result?.text).toBe("Read image\n[image: image/png]");
		expect(ed.result).toEqual({ text: "Edited", isError: false, patch: "--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n" });
		expect(String(ed.args.content).length).toBeLessThan(TOOL_TEXT_LIMIT + 100);
		expect(open).toEqual({ kind: "tool", id: "open", name: "bash", args: { command: "sleep 9" } });
		expect(bigEdit.result?.patch?.length).toBeLessThan(TOOL_PATCH_LIMIT + 100);
	});

	it("ships only the args a card shows, clips long thinking, and parses an image result without its base64", async () => {
		const toolResult = (id: string, parentId: string, toolCallId: string, content: unknown) =>
			JSON.stringify({ type: "message", id, parentId, timestamp: at(3), message: { role: "toolResult", toolCallId, content } });
		const image = "QUJD".repeat(500_000);
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [
				{ type: "thinking", thinking: "t".repeat(THINKING_LIMIT * 3) },
				{ type: "toolCall", id: "ed", name: "edit", arguments: { path: "a.ts", edits: [{ oldText: "x", newText: "y" }], oldText: "x", newText: "y" } },
				{ type: "toolCall", id: "mcp", name: "custom_tool", arguments: { query: "q", depth: 2 } },
				{ type: "toolCall", id: "shot", name: "read", arguments: { path: "s.png" } },
			]),
			toolResult("r1", "a1", "shot", [{ type: "image", data: image, mimeType: "image/png" }]),
		]);
		const parse = vi.spyOn(JSON, "parse");
		try {
			const [, reply] = await readHarnessTranscript(dir, SESSION);
			const blocks = reply.role === "assistant" ? reply.blocks : [];
			expect(blocks[0].kind === "thinking" && blocks[0].text.length).toBeLessThan(THINKING_LIMIT + 100);
			expect(blocks[1]).toMatchObject({ kind: "tool", args: { path: "a.ts" } });
			expect(blocks[1].kind === "tool" && Object.keys(blocks[1].args)).toEqual(["path"]);
			// A tool the view does not know shows all of its args.
			expect(blocks[2]).toMatchObject({ kind: "tool", args: { query: "q", depth: 2 } });
			expect(blocks[3]).toMatchObject({ kind: "tool", result: { text: "[image: image/png]" } });
			const longest = Math.max(...parse.mock.calls.map(([text]) => String(text).length));
			expect(longest).toBeLessThan(image.length / 10);
		} finally {
			parse.mockRestore();
		}
	});

	it("bounds a whole transcript response: a long run of big tool results comes back shortened at the old end", async () => {
		const lines = [header, user("u1", null, "go")];
		let parent = "u1";
		for (let i = 0; i < 40; i++) {
			lines.push(assistant(`a${i}`, parent, [{ type: "toolCall", id: `c${i}`, name: "edit", arguments: { path: `f${i}.ts` } }]));
			lines.push(JSON.stringify({ type: "message", id: `r${i}`, parentId: `a${i}`, timestamp: at(3), message: { role: "toolResult", toolCallId: `c${i}`, content: [{ type: "text", text: "Edited" }], details: { patch: `+${"p".repeat(TOOL_PATCH_LIMIT)}` } } }));
			parent = `r${i}`;
		}
		const messages = await readHarnessTranscript(session(lines), SESSION);
		const tools = messages.flatMap((message) => (message.role === "assistant" ? message.blocks : []));
		expect(tools[0]).toMatchObject({ kind: "tool", shortened: true });
		expect(tools[tools.length - 1]).not.toHaveProperty("shortened");
		expect(JSON.stringify(messages).length).toBeLessThan(TRANSCRIPT_BODY_BUDGET * 1.2);
	});

	it("keeps tool and thinking bodies whole newest first up to the budget, and shortens older ones, never the text", () => {
		const big = "o".repeat(5_000);
		const reply = (id: string): Extract<HarnessTranscriptMessage, { role: "assistant" }> => ({
			id,
			at: "",
			role: "assistant",
			blocks: [
				{ kind: "text", text: `text ${id} ${big}` },
				{ kind: "thinking", text: big },
				{ kind: "tool", id: `t-${id}`, name: "bash", args: { command: "ls" }, result: { text: big, isError: false, patch: big } },
			],
		});
		const messages = ["m1", "m2", "m3"].map(reply);
		// Each message carries 5 000 of thinking and about 10 000 of tool body.
		const fitted = fitTranscriptBudget(messages, 26_000);
		const [oldest, middle, newest] = fitted.map((message) => (message.role === "assistant" ? message.blocks : []));
		expect(newest).toEqual(reply("m3").blocks);
		// The middle message crosses the budget: its last block still fits, what comes before it does not.
		expect(middle[2]).toEqual(reply("m2").blocks[2]);
		expect(middle[1]).toMatchObject({ kind: "thinking", shortened: true });
		expect(oldest[2]).toMatchObject({ kind: "tool", shortened: true });
		expect(oldest[2].kind === "tool" && oldest[2].result!.text.length).toBeLessThan(SHORTENED_LIMIT + 100);
		for (const blocks of [oldest, middle, newest]) expect(blocks[0].kind === "text" && blocks[0].text.length).toBeGreaterThan(5_000);
		expect(messages).toEqual(["m1", "m2", "m3"].map(reply));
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
		const messages = await readHarnessTranscript(dir, SESSION);
		expect(messages.map((m) => ({ id: m.id, text: plain(m), error: m.role === "assistant" ? m.error : undefined, stopped: m.role === "assistant" ? m.stopped : undefined }))).toEqual([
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

	it("returns only the newest messages and parses no line outside them, however large the session", async () => {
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
			// Three messages a turn (question, tool call, answer): the 50 newest start at turn 183's tool call.
			expect(messages.slice(0, 3).map((m) => m.id)).toEqual(["c183", "a183", "u184"]);
			expect(messages[47]).toMatchObject({ id: "u199", text: "вопрос 199" });
			const call = messages[0];
			expect(call.role === "assistant" && call.blocks[0].kind === "tool" && call.blocks[0].result?.text.length).toBeLessThan(TOOL_TEXT_LIMIT + 100);
			const long = plain(messages.find((m) => m.id === "a189") as HarnessTranscriptMessage);
			expect(long.length === 70_010 && long === `ответ 189 ${"й".repeat(70_000)}`).toBe(true);
			// The entries on the path back to the 50th message, tool results included, and nothing of an older turn.
			expect(parse.mock.calls.length).toBe(16 * 4 + 3);
			expect(parse.mock.calls.some(([text]) => /"id":"(u183|r182|a182)"/.test(String(text)))).toBe(false);
		} finally {
			parse.mockRestore();
		}
		const whole = await readPage(dir, SESSION, 10_000);
		expect(whole.truncated).toBe(false);
		expect(whole.messages).toHaveLength(600);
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
			expect(messages.map((m) => [m.id, plain(m).length])).toEqual([
				["u1", big.length],
				["c1", 0],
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

describe("images the user attached (A1)", () => {
	const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3000, 7)]).toString("base64");
	const image = (data = png, mimeType = "image/png") => ({ type: "image", data, mimeType });

	it("names a message's images by place and type and never ships their bytes, an image-only message included", async () => {
		const dir = session([
			header,
			user("u1", null, [{ type: "text", text: "Look" }, image(), { type: "text", text: "and this" }, image(png, "image/jpeg")]),
			assistant("a1", "u1", [{ type: "text", text: "Seen." }]),
			user("u2", "a1", [image()]),
		]);
		const messages = await readHarnessTranscript(dir, SESSION);
		expect(messages.map((message) => (message.role === "user" ? { text: message.text, images: message.images } : null))).toEqual([
			{ text: "Look\n\nand this", images: [{ index: 0, mimeType: "image/png", bytes: 3008 }, { index: 1, mimeType: "image/jpeg", bytes: 3008 }] },
			null,
			{ text: "", images: [{ index: 0, mimeType: "image/png", bytes: 3008 }] },
		]);
		expect(JSON.stringify(messages)).not.toContain(png.slice(0, 64));
	});

	it("leaves out the size notes pi adds to a large screenshot's message, and only those", async () => {
		const note = (scale: string) => `[Image: original 1290x2796, displayed at 923x2000. Multiply coordinates by ${scale} to map to original image.]`;
		const shown = async (text: string, images: unknown[] = [image()]) => {
			const dir = session([header, user("u1", null, [{ type: "text", text }, ...images])]);
			const [message] = await readHarnessTranscript(dir, SESSION);
			return { text: message?.role === "user" ? message.text : null, read: (await readUserMessageText(dir, SESSION, "u1"))?.text };
		};
		const both = (text: string) => ({ text, read: text });
		expect(await shown(`look\n\n${note("1.40")}\n${note("1.40")}`, [image(), image()])).toEqual(both("look"));
		expect(await shown(`\n\n[Image converted from image/bmp to image/png.]\n${note("1.40")}`)).toEqual(both(""));
		// The user's own words stay: a note in the middle, one with no image beside it, and pi saying it dropped an image.
		for (const [text, images] of [[`${note("1.40")}\n\nwhat is this line?`, [image()]], [`look\n\n${note("1.40")}`, []], ["look\n\n[Image omitted: could not be resized below the inline image size limit.]", [image()]]] as const) {
			expect(await shown(text, [...images])).toEqual(both(text));
		}
	});

	it("indexes images among every image block, as the reader counts them, so one without a type never shifts the rest (review 2693 n3)", async () => {
		const dir = session([header, user("u1", null, [{ type: "text", text: "Look" }, image(), { type: "image", data: png }, image(png, "image/jpeg")])]);
		const [message] = await readHarnessTranscript(dir, SESSION);
		expect(message.role === "user" && message.images).toEqual([{ index: 0, mimeType: "image/png", bytes: 3008 }, { index: 2, mimeType: "image/jpeg", bytes: 3008 }]);
		expect(await readUserMessageImage(dir, SESSION, "u1", 2)).toBe(`data:image/jpeg;base64,${png}`);
	});

	it("tells each image's size and pixel size from its head, cut or kept, and never a size for bytes it cannot place", async () => {
		const ihdr = Buffer.alloc(8);
		ihdr.writeUInt32BE(1440, 0);
		ihdr.writeUInt32BE(900, 4);
		const real = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), ihdr, Buffer.alloc(5000, 1)]).toString("base64");
		const small = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 32, 0, 16, 0]).toString("base64");
		const dir = session([header, user("u1", null, [image(real), image(small, "image/gif"), image("AAAA".repeat(100))])]);
		const [message] = await readHarnessTranscript(dir, SESSION);
		expect(message.role === "user" && message.images).toEqual([
			{ index: 0, mimeType: "image/png", bytes: 5024, width: 1440, height: 900 },
			{ index: 1, mimeType: "image/gif", bytes: 10, width: 32, height: 16 },
			{ index: 2, mimeType: "image/png", bytes: 300 },
		]);
		expect(JSON.stringify(message)).not.toContain(real.slice(0, 64));
	});

	it("reads a user message's text and time for the paste reader, and nothing else's", async () => {
		const dir = session([header, user("u1", null, [{ type: "text", text: "one" }, image(), { type: "text", text: "two" }]), assistant("a1", "u1", [{ type: "text", text: "ok" }])]);
		expect(await readUserMessageText(dir, SESSION, "u1")).toEqual({ text: "one\n\ntwo", at: expect.any(String) });
		expect(await readUserMessageText(dir, SESSION, "a1")).toBeNull();
		expect(await readUserMessageText(dir, SESSION, "gone")).toBeNull();
	});

	it("cuts an attached image's bytes before the parse, and keeps a tool argument that is merely named data (review 2693 W1)", async () => {
		const big = "QUJD".repeat(500_000);
		const blob = "QUJD".repeat(80);
		const dir = session([
			header,
			user("u1", null, [{ type: "text", text: "Look" }, image(big)]),
			assistant("a1", "u1", [{ type: "toolCall", id: "up", name: "upload_blob", arguments: { name: "x.bin", data: blob } }]),
		]);
		const parse = vi.spyOn(JSON, "parse");
		try {
			const [, reply] = await readHarnessTranscript(dir, SESSION);
			const longest = Math.max(...parse.mock.calls.map(([text]) => String(text).length));
			expect(longest).toBeLessThan(big.length / 10);
			expect(reply.role === "assistant" && reply.blocks[0]).toMatchObject({ kind: "tool", args: { name: "x.bin", data: blob } });
		} finally {
			parse.mockRestore();
		}
	});

	it("reads one attached image as a data URL, by entry and place, and nothing it should not", async () => {
		const dir = session([
			header,
			user("u1", null, [{ type: "text", text: "Look" }, image(), image(png, "image/svg+xml")]),
			assistant("a1", "u1", [{ type: "text", text: "Seen." }]),
			JSON.stringify({ type: "message", id: "r1", parentId: "a1", timestamp: at(3), message: { role: "toolResult", toolCallId: "t", content: [image()] } }),
		]);
		expect(await readUserMessageImage(dir, SESSION, "u1", 0)).toBe(`data:image/png;base64,${png}`);
		// A type the composer never sends is not served back as one.
		expect(await readUserMessageImage(dir, SESSION, "u1", 1)).toBeNull();
		expect(await readUserMessageImage(dir, SESSION, "u1", 2)).toBeNull();
		expect(await readUserMessageImage(dir, SESSION, "u1", -1)).toBeNull();
		expect(await readUserMessageImage(dir, SESSION, "a1", 0)).toBeNull();
		// An image a tool returned is not the user's to open from a message (review 2693 N9, M6).
		expect(await readUserMessageImage(dir, SESSION, "r1", 0)).toBeNull();
		expect(await readUserMessageImage(dir, SESSION, "gone", 0)).toBeNull();
		expect(await readUserMessageImage(dir, "dev3-none", "u1", 0)).toBeNull();
	});
});

describe("toolResultView: the whole text's line count (parity slice 7)", () => {
	const result = (text: string) => ({ content: [{ type: "text", text }] });
	it("counts the lines of a text it clips, before and after the transcript budget shortens it, and adds nothing to a short one", () => {
		const long = Array.from({ length: 2_000 }, (_, i) => `line ${i}`).join("\n");
		const view = toolResultView(result(long), false, { toolName: "read" });
		expect(view.lines).toBe(2_000);
		expect(toolResultView(result("a\nb\n"), false, { toolName: "read" }).lines).toBeUndefined();
		const short = toolResultView(result(Array.from({ length: 300 }, (_, i) => `l${i}`).join("\n")), false, { toolName: "read" });
		expect(short.lines).toBeUndefined();
		const [fitted] = fitTranscriptBudget([{ id: "a", at: "", role: "assistant", blocks: [{ kind: "tool", id: "t", name: "read", args: {}, result: short }] }], 0);
		expect(fitted.role === "assistant" && fitted.blocks[0].kind === "tool" && fitted.blocks[0].result?.lines).toBe(300);
	});
});

describe("toolResultView: calls dev3 held back (review 2576 N1)", () => {
	const result = (text: string) => ({ content: [{ type: "text", text }] });
	it("marks a call the batch rule or a cancel kept from running as not run, and nothing else", () => {
		expect(toolResultView(result(LEGACY_ASK_USER_BATCH_REASON), true).notRun).toBe(true);
		expect(toolResultView(result(CANCELLED_TOOL_REASON), true).notRun).toBe(true);
		expect(toolResultView(result(PARKED_REASON), true).notRun).toBe(true);
		expect(toolResultView(result(PARKED_BATCH_REASON), true).notRun).toBe(true);
		// Review 2590 W2: a declined call, and one changed after its approval, did not fail either.
		expect(toolResultView(result(DENIED_REASON), true).notRun).toBe(true);
		expect(toolResultView(result(DENIED_BATCH_REASON), true).notRun).toBe(true);
		for (const reason of [CHANGED_AFTER_APPROVAL_REASON, NEVER_ASKED_REASON, TOOL_REPLACED_REASON]) expect(toolResultView(result(reason), true).notRun).toBe(true);
		expect(toolResultView(result("ENOENT: no such file"), true).notRun).toBeUndefined();
		expect(toolResultView(result(CANCELLED_TOOL_REASON), false).notRun).toBeUndefined();
	});
});

describe("approvals in the transcript (H4b-2a)", () => {
	const toolResult = (id: string, parentId: string, toolCallId: string, text: string, n: number) =>
		JSON.stringify({ type: "message", id, parentId, timestamp: at(n), message: { role: "toolResult", toolCallId, isError: true, content: [{ type: "text", text }] } });
	const approval = (id: string, parentId: string, details: object) =>
		JSON.stringify({ type: "custom_message", customType: APPROVAL_MESSAGE_TYPE, content: "told", display: true, details, id, parentId, timestamp: at(6) });

	it("shows what came of a parked batch, with the calls dev3 ran, and hides the cut after parking", async () => {
		const ran = { id: "c0:approved", name: "bash", args: { command: "ls" }, result: { content: [{ type: "text", text: "a.ts" }] }, isError: false, durationMs: 12 };
		const dir = session([
			header,
			user("u1", null, "clean up"),
			assistant("a1", "u1", [{ type: "toolCall", id: "c0", name: "bash", arguments: { command: "ls" } }, { type: "toolCall", id: "c1", name: "x", arguments: {} }], { stopReason: "toolUse" }),
			toolResult("r0", "a1", "c0", PARKED_REASON, 3),
			toolResult("r1", "r0", "c1", "Tool x not found", 3),
			assistant("cut", "r1", [], { stopReason: "aborted" }, 4),
			user("u2", "cut", "I approved those calls: go on.", 5),
			approval("ap", "u2", { decision: "run", parked: ["c0", "c1"], ran: [ran] }),
			JSON.stringify({ type: "custom_message", customType: "someone.else", content: "x", display: true, details: { decision: "run" }, id: "other", parentId: "ap", timestamp: at(7) }),
			assistant("a2", "other", [{ type: "text", text: "done" }], {}, 8),
		]);
		const messages = await readHarnessTranscript(dir, SESSION);
		expect(messages.map((message) => message.id)).toEqual(["u1", "a1", "u2", "ap", "a2"]);
		expect(messages[1]).toMatchObject({ role: "assistant", blocks: [{ id: "c0", result: { notRun: true } }, { id: "c1", result: { isError: true } }] });
		expect(messages[3]).toEqual({
			id: "ap",
			at: at(6),
			role: "approval",
			decision: "run",
			parked: ["c0", "c1"],
			blocks: [{ kind: "tool", id: "c0:approved", name: "bash", args: { command: "ls" }, result: { text: "a.ts", isError: false, exitCode: 0, durationMs: 12 } }],
		});
	});
});

describe("withoutQuestionCuts (review 2576 B1)", () => {
	const asked = (isError = false): HarnessTranscriptMessage => ({
		id: "a1",
		at: "",
		role: "assistant",
		blocks: [{ kind: "tool", id: "q", name: "ask_user", args: { question: "Which?" }, result: { text: LEGACY_ASK_USER_SHOWN, isError } }],
	});
	const cut: HarnessTranscriptMessage = { id: "a2", at: "", role: "assistant", blocks: [], stopped: true };

	it("drops the empty aborted message dev3's cut leaves after an asked question, and nothing else", () => {
		expect(withoutQuestionCuts([asked(), cut])).toEqual([asked()]);
		// A question that failed asked nothing: a stop after it is the user's.
		expect(withoutQuestionCuts([asked(true), cut])).toEqual([asked(true), cut]);
		// Today a turn goes on after its question, so an aborted message after one is a real stop.
		const pending = asked();
		if (pending.role === "assistant" && pending.blocks[0].kind === "tool") pending.blocks[0].result = { text: "Asked: question q-1 is pending", isError: false };
		expect(withoutQuestionCuts([pending, cut])).toHaveLength(2);
		expect(withoutQuestionCuts([{ id: "u", at: "", role: "user", text: "hi" }, cut])).toHaveLength(2);
		expect(withoutQuestionCuts([asked(), { ...cut, blocks: [{ kind: "text", text: "partial" }] }])).toHaveLength(2);
		expect(withoutQuestionCuts([asked(), { ...cut, error: "boom" }])).toHaveLength(2);
	});

	it("leaves the cut out of the transcript a view reads", async () => {
		const dir = session([
			header,
			user("u1", null, "set it up"),
			assistant("a1", "u1", [{ type: "toolCall", id: "q", name: "ask_user", arguments: { question: "Which?", options: ["a", "b"] } }], { stopReason: "toolUse" }),
			JSON.stringify({ type: "message", id: "r", parentId: "a1", timestamp: at(3), message: { role: "toolResult", toolCallId: "q", content: [{ type: "text", text: LEGACY_ASK_USER_SHOWN }] } }),
			assistant("a2", "r", [], { stopReason: "aborted" }, 4),
		]);
		expect((await readHarnessTranscript(dir, SESSION)).map((message) => message.id)).toEqual(["u1", "a1"]);
	});

	it("marks a message sent beside a waiting question, and its later answer, from dev3's notes after them", async () => {
		const note = (id: string, parentId: string, kind: string, n: number, customType = QUESTION_NOTE_TYPE) =>
			JSON.stringify({ type: "custom_message", customType, content: "[dev3] …", display: false, details: { kind, toolCallId: "q" }, id, parentId, timestamp: at(n) });
		const dir = session([
			header,
			user("u1", null, "set it up"),
			assistant("a1", "u1", [{ type: "toolCall", id: "q", name: "ask_user", arguments: { question: "Which?", options: ["a", "b"] } }], { stopReason: "toolUse" }),
			JSON.stringify({ type: "message", id: "r", parentId: "a1", timestamp: at(3), message: { role: "toolResult", toolCallId: "q", content: [{ type: "text", text: "shown" }] } }),
			user("u2", "r", "a", 4),
			note("n2", "u2", "aside", 4),
			assistant("a2", "n2", [{ type: "text", text: "noted" }], {}, 5),
			user("u3", "a2", "b", 6),
			note("n3", "u3", "answer", 6),
			assistant("a3", "n3", [{ type: "text", text: "b it is" }], {}, 7),
			user("u4", "a3", "thanks", 8),
			note("n4", "u4", "aside", 8, "someone.else"),
		]);
		const messages = await readHarnessTranscript(dir, SESSION);
		expect(messages.map((message) => message.id)).toEqual(["u1", "a1", "u2", "a2", "u3", "a3", "u4"]);
		expect(messages.map((message) => (message.role === "user" ? (message.question ?? null) : "-"))).toEqual([null, "-", { kind: "aside", toolCallId: "q" }, "-", { kind: "answer", toolCallId: "q" }, "-", null]);
	});
});

it("keeps dev3's crash continuation in order without treating a matching prompt or malformed note as one", async () => {
	const content = "The previous turn was interrupted. Continue.";
	const note = { type: "custom_message", customType: "dev3-crash-continuation", timestamp: at(2), content };
	const dir = session([
		header,
		user("u1", null, content),
		JSON.stringify({ ...note, id: "bad", parentId: "u1", content: [] }),
		JSON.stringify({ ...note, id: "n", parentId: "bad" }),
		assistant("a", "n", [{ type: "text", text: "Done" }]),
	]);
	const messages = await readHarnessTranscript(dir, SESSION);
	expect(messages.map((message) => message.role)).toEqual(["user", "crash-continuation", "assistant"]);
	expect(messages[1]).toEqual({ id: "n", at: at(2), role: "crash-continuation", blocks: [{ kind: "text", text: content }] });
});

it("shows the user which images a refusal left out, in order", async () => {
	const note = { type: "custom_message", customType: "dev3-images-left-out", timestamp: at(2), content: "dev3: left out", details: { provider: "p", model: "m", images: ["k"], attached: 1, returned: 0, toolImages: false } };
	const dir = session([header, user("u1", null, "look"), JSON.stringify({ ...note, id: "n", parentId: "u1" }), assistant("a", "n", [{ type: "text", text: "Done" }])]);
	const messages = await readHarnessTranscript(dir, SESSION);
	expect(messages.map((message) => message.id)).toEqual(["u1", "n", "a"]);
	expect(messages[1]).toEqual({ id: "n", at: at(2), role: "images-left-out", attached: true, returned: false, toolImages: false, tooMany: false, blocks: [{ kind: "text", text: "dev3: left out" }] });
});

describe("compaction and skill commands in the transcript (H8 item 6)", () => {
	const compaction = (id: string, parentId: string, tokensBefore: unknown) =>
		JSON.stringify({ type: "compaction", id, parentId, timestamp: at(4), summary: "short", firstKeptEntryId: "u2", tokensBefore });

	it("marks where pi compacted, with the size it compacted from, and keeps the messages above it", async () => {
		const dir = session([header, user("u1", null, "One"), assistant("a1", "u1", [{ type: "text", text: "Two" }]), compaction("c1", "a1", 42000), user("u2", "c1", "Three")]);
		const messages = await readHarnessTranscript(dir, SESSION);
		expect(messages.map(plain)).toEqual(["One", "Two", "[compaction]", "Three"]);
		expect(messages[2]).toEqual({ id: "c1", at: at(4), role: "compaction", tokensBefore: 42000 });
	});

	it("shows a skill command as the user typed it, not the skill file pi expanded it into", async () => {
		const expanded = '<skill name="tdd" location="/h/.agents/skills/tdd/SKILL.md">\nReferences are relative to /h/.agents/skills/tdd.\n\nBody\n</skill>';
		const dir = session([header, user("u1", null, `${expanded}\n\nfix the parser`), assistant("a1", "u1", [{ type: "text", text: "ok" }]), user("u2", "a1", expanded)]);
		expect((await readHarnessTranscript(dir, SESSION)).map(plain)).toEqual(["/skill:tdd fix the parser", "ok", "/skill:tdd"]);
	});

	it("leaves text that only mentions a skill tag alone", () => {
		expect(collapseSkillCommand('see <skill name="x" location="y">\nb\n</skill>')).toBe('see <skill name="x" location="y">\nb\n</skill>');
	});
});

describe("readHarnessUsage (/usage)", () => {
	const usage = (input: number, output: number, cacheRead: number, cost: number) => ({ usage: { input, output, cacheRead, cacheWrite: 0, totalTokens: input + output + cacheRead, cost: { total: cost } } });

	it("sums the active branch, gives a subagent's and a codemode call's cost to the reply that called it, and reads the newest context", async () => {
		const dir = session([
			header,
			user("u1", null, "One"),
			assistant("a1", "u1", [{ type: "toolCall", id: "c", name: "subagent", arguments: {} }], usage(100, 10, 0, 0.5)),
			JSON.stringify({ type: "message", id: "r", parentId: "a1", timestamp: at(3), message: { role: "toolResult", toolCallId: "c", toolName: "subagent", content: [], details: { usage: { input: 1, output: 1, cost: 0.25 } }, usage: { cost: { total: 0.125 } } } }),
			assistant("a-old", "u1", [{ type: "text", text: "abandoned" }], usage(9999, 9999, 0, 99)),
			assistant("a2", "r", [{ type: "text", text: "Done" }], { ...usage(200, 20, 1000, 1), provider: "other", model: "m2" }),
		]);
		expect(await readHarnessUsage(dir, SESSION)).toEqual({
			tokens: { input: 301, output: 31, cacheRead: 1000, cacheWrite: 0 },
			contextTokens: 1220,
			model: { provider: "other", id: "m2" },
			costByProvider: { fake: 0.875, other: 1 },
			apiCost: 0,
			subagentOnSubscription: false,
			replies: 2,
			freedTokens: 0,
			contextFreed: 0,
		});
	});

	it("knows no context after a compaction until the next reply, and skips a reply that failed before the model answered", async () => {
		const compacted = session([header, user("u1", null, "One"), assistant("a1", "u1", [{ type: "text", text: "x" }], usage(500, 5, 0, 0)), JSON.stringify({ type: "compaction", id: "c1", parentId: "a1", timestamp: at(4), summary: "s", firstKeptEntryId: "u1", tokensBefore: 505 })]);
		expect((await readHarnessUsage(compacted, SESSION)).contextTokens).toBeNull();
		const failed = session([header, user("u1", null, "One"), assistant("a1", "u1", [{ type: "text", text: "x" }], usage(500, 5, 0, 0)), user("u2", "a1", "Two"), assistant("a2", "u2", [], { stopReason: "error", errorMessage: "boom", ...usage(0, 0, 0, 0) })]);
		expect((await readHarnessUsage(failed, SESSION)).contextTokens).toBe(505);
	});

	it("reads the newest recorded limits in tokens, and none from an entry that names no window", async () => {
		const limits = (id: string, parentId: string, data: object) => JSON.stringify({ type: "custom", customType: "dev3-context-limits", id, parentId, timestamp: at(1), data });
		const old = limits("l1", "u1", { soft: 0.8, compactsAt: 0.94, repeat: true });
		const read = async (...lines: string[]) => (await readHarnessUsage(session([header, user("u1", null, "One"), ...lines]), SESSION)).limits;
		expect(await read(old)).toBeUndefined();
		expect(await read(old, limits("l2", "l1", { soft: 350 / 600, compactsAt: 400 / 600, target: 160 / 600, window: 600_000 }))).toEqual({ window: 600_000, cleanupAt: 350_000, compactAt: 400_000 });
		// A later turn on another model: its entry has no window, so no older one is shown.
		expect(await read(limits("l1", "u1", { soft: 0.5, compactsAt: null, window: 600_000 }), limits("l2", "l1", { soft: 0.8, compactsAt: 0.94 }))).toBeUndefined();
	});

	it("is empty with no session file", async () => {
		expect(await readHarnessUsage(mkdtempSync(join(tmpdir(), "harness-usage-")), SESSION)).toEqual({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costByProvider: {}, apiCost: 0, subagentOnSubscription: false, replies: 0, freedTokens: 0, contextFreed: 0 });
	});

	it("counts what a compaction and a branch summary spent on the reply before them, and a `usage` entry on its own provider (review 2669 S1, review 2671 nit 2)", async () => {
		const dir = session([
			header,
			user("u1", null, "One"),
			assistant("a1", "u1", [{ type: "text", text: "x" }], usage(100, 10, 0, 0.5)),
			JSON.stringify({ type: "compaction", id: "c1", parentId: "a1", timestamp: at(4), summary: "s", firstKeptEntryId: "u1", tokensBefore: 110, usage: { input: 110, output: 20, cost: { total: 0.25 } } }),
			JSON.stringify({ type: "branch_summary", id: "b1", parentId: "c1", timestamp: at(5), fromId: "a1", summary: "b", usage: { input: 5, output: 5, cost: { total: 0.125 } } }),
			JSON.stringify({ type: "usage", id: "w1", parentId: "b1", timestamp: at(5), kind: "cache_warm", provider: "warm", model: "m", usage: { input: 1, output: 0, cost: { total: 0.0625 } } }),
			user("u2", "w1", "Two", 6),
			assistant("a2", "u2", [{ type: "text", text: "y" }], { ...usage(50, 5, 0, 1), provider: "other", model: "m2" }, 7),
		]);
		expect(await readHarnessUsage(dir, SESSION)).toMatchObject({ tokens: { input: 266, output: 40, cacheRead: 0, cacheWrite: 0 }, costByProvider: { fake: 0.875, other: 1, warm: 0.0625 }, replies: 2 });
	});

	it("follows a subagent's own billing, and reads it from the subagent tool only (review 2669 S3)", async () => {
		const child = (id: string, parentId: string, details: object, toolName = "subagent") =>
			JSON.stringify({ type: "message", id, parentId, timestamp: at(3), message: { role: "toolResult", toolCallId: id, toolName, content: [], details: { usage: { input: 7, output: 3, cacheRead: 0, cacheWrite: 0, ...details } } } });
		const dir = session([
			header,
			user("u1", null, "One"),
			assistant("a1", "u1", [{ type: "toolCall", id: "c", name: "subagent", arguments: {} }], usage(100, 10, 0, 0.5)),
			child("r1", "a1", { cost: 0.25, priced: true, billing: "api" }),
			child("r2", "r1", { cost: 9, priced: true, billing: "subscription" }),
			child("r3", "r2", { cost: 9, priced: false, billing: "api" }),
			child("r4", "r3", { cost: 9, priced: true, billing: "api" }, "mcp_lookup"),
			assistant("a2", "r4", [{ type: "text", text: "Done" }], usage(200, 20, 0, 1)),
		]);
		expect(await readHarnessUsage(dir, SESSION)).toMatchObject({ tokens: { input: 321, output: 39 }, costByProvider: { fake: 1.5 }, apiCost: 0.25, subagentOnSubscription: true });
	});
});

describe("toolResultView: a subagent's summary (H9 slice 4)", () => {
	const details = { subagentId: "run-1:sub:2", toolCallId: "call_1", label: "scan\u202Elogs", role: "scout", model: "fake\u202E/m", outcome: "settled", usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, cost: 0.5, priced: true, billing: "api" }, durationMs: 1200, queuedMs: 0, notRun: [{ name: "bash" }, { name: "edit" }], sessionFile: "subagents/x.jsonl" };
	const result = (over: object = {}) => ({ content: [{ type: "text", text: "answer" }], details: { ...details, ...over } });

	it("carries the child's card from a subagent result, every field checked and no path", () => {
		expect(toolResultView(result(), false, { toolName: "subagent", entryId: "r9" }).subagent).toEqual({
			subagentId: "run-1:sub:2",
			entryId: "r9",
			cardId: "run-1:sub:2",
			label: "scan⟨U+202E⟩logs",
			role: "scout",
			model: "fake⟨U+202E⟩/m",
			modelLabel: null,
			outcome: "settled",
			usage: details.usage,
			durationMs: 1200,
			notRun: 2,
		});
		// The display name and tool count, when the child's result carries them; a bad count reads as none.
		expect(toolResultView(result({ modelLabel: "Haiku\u202E 5.5", toolCalls: 3 }), false, { toolName: "subagent" }).subagent).toMatchObject({ modelLabel: "Haiku⟨U+202E⟩ 5.5", toolCalls: 3 });
		expect(toolResultView(result({ toolCalls: -2 }), false, { toolName: "subagent" }).subagent).toMatchObject({ toolCalls: 0 });
		expect(toolResultView(result({ role: "root", outcome: "won", model: 7, label: "", durationMs: -4, notRun: "x", usage: { input: "9", cost: Number.NaN, billing: "card" } }), false, { toolName: "subagent" }).subagent).toEqual({
			subagentId: "run-1:sub:2",
			cardId: "run-1:sub:2",
			label: "subagent",
			role: "worker",
			model: null,
			modelLabel: null,
			outcome: "error",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, priced: false, billing: "api" },
			durationMs: 0,
			notRun: 0,
		});
	});

	it("reads an outcome only from the closed set, never from the prototype (review 2676 R2)", () => {
		for (const outcome of ["toString", "constructor", "__proto__", "won"]) expect(toolResultView(result({ outcome }), false, { toolName: "subagent" }).subagent?.outcome).toBe("error");
		for (const outcome of ["settled", "aborted", "interrupted", "error", "refused"]) expect(toolResultView(result({ outcome }), false, { toolName: "subagent" }).subagent?.outcome).toBe(outcome);
	});

	it("pairs a result stored before v1.67 with its own block: no toolCallId in it, and ids that repeat (review 2676 R1)", async () => {
		const old = (label: string, subagentId: string) => ({ subagentId, label, role: "worker", outcome: "settled", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 }, durationMs: 5, queuedMs: 0, notRun: [] });
		const call = (id: string, parentId: string, callId: string) => assistant(id, parentId, [{ type: "toolCall", id: callId, name: "subagent", arguments: { task: "t" } }]);
		const stored = (id: string, parentId: string, callId: string, details: object) =>
			JSON.stringify({ type: "message", id, parentId, timestamp: at(3), message: { role: "toolResult", toolCallId: callId, toolName: "subagent", content: [{ type: "text", text: "a" }], details } });
		const dir = session([
			header,
			user("u1", null, "one"),
			call("a1", "u1", "call_1"),
			stored("r1", "a1", "call_1", old("first", "call_1")),
			user("u2", "r1", "two"),
			call("a2", "u2", ""),
			stored("r2", "a2", "", old("second", "subagent-1")),
			user("u3", "r2", "three"),
			call("a3", "u3", ""),
			stored("r3", "a3", "", old("third", "subagent-1")),
		]);
		const { messages } = await readPage(dir, SESSION);
		const cards = messages.flatMap((message) => (message.role === "assistant" ? message.blocks : [])).flatMap((block) => (block.kind === "tool" ? [block.result?.subagent] : []));
		expect(cards.map((card) => [card?.subagentId, card?.label, card?.entryId, card?.cardId])).toEqual([
			["call_1", "first", "r1", "entry:r1"],
			["subagent-1", "second", "r2", "entry:r2"],
			["subagent-1", "third", "r3", "entry:r3"],
		]);
		expect(cards[0]?.usage).toEqual({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, priced: false, billing: "api" });
	});

	it("shows a subagent's answer, task and label with nothing hidden or reordered (review 2679 W2)", async () => {
		const spoof = "Find the race \u202Eexe.dab\u202C then report";
		expect(toolResultView({ content: [{ type: "text", text: `lock.ts:42 \u202Eecar\u202C` }], details }, false, { toolName: "subagent" }).text).toBe("lock.ts:42 ⟨U+202E⟩ecar⟨U+202C⟩");
		expect(toolResultView({ content: [{ type: "text", text: "a\u202Eb" }] }, false, { toolName: "bash" }).text).toBe("a\u202Eb");
		expect(clipToolArgs("subagent", { task: spoof, label: "x\u202Ey", role: "scout" })).toEqual({ task: "Find the race ⟨U+202E⟩exe.dab⟨U+202C⟩ then report", label: "x⟨U+202E⟩y", role: "scout" });
		// Clipped again once visible: the limit plus clipMiddle's own marker, never the tenfold growth.
		expect((clipToolArgs("subagent", { task: "\u202E".repeat(TOOL_TEXT_LIMIT) }).task as string).length).toBeLessThan(TOOL_TEXT_LIMIT + 64);
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [{ type: "toolCall", id: "call_1", name: "subagent", arguments: { task: spoof, label: "l" } }]),
			JSON.stringify({ type: "message", id: "r1", parentId: "a1", timestamp: at(3), message: { role: "toolResult", toolCallId: "call_1", toolName: "subagent", content: [{ type: "text", text: "\u202Eecar" }], details } }),
		]);
		const { messages } = await readPage(dir, SESSION);
		const block = messages.flatMap((message) => (message.role === "assistant" ? message.blocks : [])).find((b) => b.kind === "tool");
		expect(block).toMatchObject({ args: { task: "Find the race ⟨U+202E⟩exe.dab⟨U+202C⟩ then report" }, result: { text: "⟨U+202E⟩ecar" } });
	});

	it("carries none for another tool's result, or one that names no subagent", () => {
		expect(toolResultView(result(), false, { toolName: "bash" }).subagent).toBeUndefined();
		expect(toolResultView(result(), false).subagent).toBeUndefined();
		for (const subagentId of [undefined, "", 7, "x".repeat(201)]) expect(toolResultView(result({ subagentId }), false, { toolName: "subagent" }).subagent).toBeUndefined();
	});

	it("reaches the stored transcript's tool block", async () => {
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [{ type: "toolCall", id: "call_1", name: "subagent", arguments: { task: "t" } }]),
			JSON.stringify({ type: "message", id: "r1", parentId: "a1", timestamp: at(3), message: { role: "toolResult", toolCallId: "call_1", toolName: "subagent", content: [{ type: "text", text: "answer" }], details } }),
		]);
		const { messages } = await readPage(dir, SESSION);
		const block = messages.flatMap((message) => (message.role === "assistant" ? message.blocks : [])).find((b) => b.kind === "tool");
		expect(block).toMatchObject({ kind: "tool", id: "call_1", name: "subagent", result: { text: "answer", subagent: { subagentId: "run-1:sub:2", notRun: 2 } } });
	});
});

describe("findSubagentSessionFile (H9 slice 3)", () => {
	const result = (id: string, parentId: string, details: object, toolName = "subagent") =>
		JSON.stringify({ type: "message", id, parentId, timestamp: at(3), message: { role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text: "answer" }], details } });
	const childName = "2026-12-12T00-00-01-000Z_dev3-t1-sub-abc.jsonl";
	const withChild = (lines: string[]) => {
		const dir = session(lines);
		mkdirSync(join(dir, SUBAGENT_DIR));
		writeFileSync(join(dir, SUBAGENT_DIR, childName), `${[header, user("cu", null, "child task"), assistant("ca", "cu", [{ type: "text", text: "child answer" }])].join("\n")}\n`);
		return dir;
	};

	it("finds the newest result naming the subagent, and reads the child's own transcript from it", async () => {
		const dir = withChild([
			header,
			user("u1", null, "go"),
			result("r-old", "u1", { subagentId: "call_1", sessionFile: `${SUBAGENT_DIR}/missing.jsonl` }),
			result("r-other", "r-old", { subagentId: "call_2", sessionFile: `${SUBAGENT_DIR}/${childName}` }),
			result("r-new", "r-other", { subagentId: "call_1", sessionFile: `${SUBAGENT_DIR}/${childName}` }),
		]);
		const file = await findSubagentSessionFile(dir, SESSION, "call_1");
		expect(file).toBe(join(dir, SUBAGENT_DIR, childName));
		const { messages } = await readHarnessTranscriptFile(file as string);
		expect(messages.map(plain)).toEqual(["child task", "child answer"]);
	});

	it("reads exactly the result its entry id names, where an old session repeats the subagent id (review 2679 W1)", async () => {
		const other = "2026-12-12T00-00-02-000Z_dev3-t1-sub-def.jsonl";
		const dir = withChild([
			header,
			user("u1", null, "go"),
			result("r-a", "u1", { subagentId: "subagent-1", sessionFile: `${SUBAGENT_DIR}/${childName}` }),
			result("r-b", "r-a", { subagentId: "subagent-1", sessionFile: `${SUBAGENT_DIR}/${other}` }),
		]);
		writeFileSync(join(dir, SUBAGENT_DIR, other), `${header}\n`);
		expect(await findSubagentSessionFile(dir, SESSION, "subagent-1")).toBe(join(dir, SUBAGENT_DIR, other));
		expect(await findSubagentSessionFile(dir, SESSION, "subagent-1", "r-a")).toBe(join(dir, SUBAGENT_DIR, childName));
		expect(await findSubagentSessionFile(dir, SESSION, "subagent-1", "r-b")).toBe(join(dir, SUBAGENT_DIR, other));
		// The entry must still name this subagent.
		expect(await findSubagentSessionFile(dir, SESSION, "subagent-2", "r-a")).toBeNull();
		expect(await findSubagentSessionFile(dir, SESSION, "subagent-1", "u1")).toBeNull();
	});

	it("is null for an unknown id, or one only another tool's result names", async () => {
		const dir = withChild([header, user("u1", null, "go"), result("r", "u1", { subagentId: "call_1", sessionFile: `${SUBAGENT_DIR}/${childName}` }, "bash")]);
		expect(await findSubagentSessionFile(dir, SESSION, "call_1")).toBeNull();
		expect(await findSubagentSessionFile(dir, SESSION, "nope")).toBeNull();
	});

	it("never reads a file outside the task's subagent folder, nor through a link", async () => {
		const dir = withChild([header]);
		writeFileSync(join(dir, "elsewhere.jsonl"), "{}\n");
		symlinkSync(join(dir, "elsewhere.jsonl"), join(dir, SUBAGENT_DIR, "link.jsonl"));
		expect(subagentFileIn(dir, `${SUBAGENT_DIR}/${childName}`)).toBe(join(dir, SUBAGENT_DIR, childName));
		expect(subagentFileIn(dir, `${SUBAGENT_DIR}/../elsewhere.jsonl`)).toBeNull();
		expect(subagentFileIn(dir, join(dir, "elsewhere.jsonl"))).toBeNull();
		expect(subagentFileIn(dir, "/etc/passwd")).toBeNull();
		expect(subagentFileIn(dir, `${SUBAGENT_DIR}/link.jsonl`)).toBeNull();
		expect(subagentFileIn(dir, `${SUBAGENT_DIR}/nested/${childName}`)).toBeNull();
		expect(subagentFileIn(dir, `${SUBAGENT_DIR}/notes.txt`)).toBeNull();
	});

	it("finds a live child by its session id, through the same check: a linked file is refused (review 2676 W2)", () => {
		const dir = withChild([header]);
		writeFileSync(join(dir, "elsewhere.jsonl"), "{}\n");
		symlinkSync(join(dir, "elsewhere.jsonl"), join(dir, SUBAGENT_DIR, "2026-12-12T00-00-02-000Z_dev3-t1-sub-link.jsonl"));
		expect(liveSubagentSessionFile(dir, "dev3-t1-sub-abc")).toBe(join(dir, SUBAGENT_DIR, childName));
		expect(liveSubagentSessionFile(dir, "dev3-t1-sub-link")).toBeNull();
		expect(liveSubagentSessionFile(dir, "dev3-t1-sub-none")).toBeNull();
	});

	it("refuses a subagent folder that is itself a link, stored or live (review 2676 W2)", async () => {
		const dir = withChild([header, user("u1", null, "go"), result("r", "u1", { subagentId: "run-1:sub:1", sessionFile: `${SUBAGENT_DIR}/${childName}` })]);
		const outside = mkdtempSync(join(tmpdir(), "dev3-outside-"));
		renameSync(join(dir, SUBAGENT_DIR), join(outside, SUBAGENT_DIR));
		symlinkSync(join(outside, SUBAGENT_DIR), join(dir, SUBAGENT_DIR));
		expect(await findSubagentSessionFile(dir, SESSION, "run-1:sub:1")).toBeNull();
		expect(liveSubagentSessionFile(dir, "dev3-t1-sub-abc")).toBeNull();
		expect(subagentFileIn(dir, `${SUBAGENT_DIR}/${childName}`)).toBeNull();
	});
});

describe("edited messages in the transcript (H8 item 8, review 2683)", () => {
	const custom = (id: string, parentId: string, customType: string, n = 3) => JSON.stringify({ type: "custom", id, parentId, timestamp: at(n), customType, data: {} });
	const change = (id: string, parentId: string, type: string) => JSON.stringify({ type, id, parentId, timestamp: at(3), ...(type === "model_change" ? { provider: "fake", modelId: "fake-reasoning" } : { thinkingLevel: "high" }) });
	const edited = [
		header,
		user("u1", null, "one"),
		assistant("a1", "u1", [{ type: "text", text: "first reply" }]),
		user("u2", "a1", "two", 3),
		assistant("a2", "u2", [{ type: "text", text: "replaced reply" }], {}, 4),
		custom("m1", "a1", "dev3-edit", 5),
		change("t1", "m1", "thinking_level_change"),
		change("c1", "t1", "model_change"),
		user("u3", "c1", "two, deeper", 6),
		assistant("a3", "u3", [{ type: "text", text: "new reply" }], {}, 7),
	];

	it("marks a message edited when pi recorded a model or effort change after the marker (W2)", async () => {
		const messages = await readHarnessTranscript(session(edited), SESSION);
		expect(messages.map((m) => [plain(m), m.role === "user" ? m.edited === true : null])).toEqual([
			["one", false],
			["first reply", null],
			["two, deeper", true],
			["new reply", null],
		]);
	});

	it.each(["dev3-context-limits", "dev3-meter-style", "dev3-meter-stamp"])("marks it edited when the turn pinned %s for the meter between the marker and the message", async (type) => {
		const pinned = [...edited.slice(0, 6), custom("l1", "m1", type, 5), user("u3", "l1", "two, deeper", 6)];
		const messages = await readHarnessTranscript(session(pinned), SESSION);
		expect(messages.map((m) => [plain(m), m.role === "user" ? m.edited === true : null])).toEqual([
			["one", false],
			["first reply", null],
			["two, deeper", true],
		]);
	});

	it("keeps the mark when the edited message is the oldest on a page (N1)", async () => {
		const page = await readPage(session(edited), SESSION, 2);
		expect(page.truncated).toBe(true);
		expect(page.messages.map((m) => [plain(m), m.role === "user" ? m.edited === true : null])).toEqual([
			["two, deeper", true],
			["new reply", null],
		]);
	});

	it("follows an undone edit back to the message it meant to replace (W1)", async () => {
		const undone = [...edited.slice(0, 6), custom("x1", "a2", "dev3-edit-undone", 6)];
		const messages = await readHarnessTranscript(session(undone), SESSION);
		expect(messages.map((m) => [plain(m), m.role === "user" ? m.edited === true : null])).toEqual([
			["one", false],
			["first reply", null],
			["two", false],
			["replaced reply", null],
		]);
	});
});

describe("the agent's own context edits (H10c)", () => {
	const result = (id: string, parentId: string, toolCallId: string, text: string) =>
		JSON.stringify({ type: "message", id, parentId, timestamp: at(3), message: { role: "toolResult", toolCallId, content: [{ type: "text", text }] } });
	const edit = (id: string, parentId: string, targetId: string, replacement: string | null) =>
		JSON.stringify({ type: "context_edit", id, parentId, timestamp: at(4), targetId, replacement: replacement === null ? null : { content: [{ type: "text", text: replacement }] } });
	const big = "x".repeat(400);
	const BIG = tokensOf(big);
	const edited = () =>
		session([
			header,
			user("u1", null, "Go"),
			assistant("a1", "u1", [{ type: "toolCall", id: "c1", name: "read", arguments: {} }]),
			result("r1", "a1", "c1", big),
			assistant("a2", "r1", [{ type: "text", text: "t" }, { type: "toolCall", id: "c2", name: "read", arguments: {} }]),
			result("r2", "a2", "c2", big),
			assistant("a3", "r2", [{ type: "text", text: "done" }]),
			edit("e1", "a3", "r1", "short"),
			// Shortened first, then dropped with its reply: the newest edit wins.
			edit("e2", "e1", "r2", "tiny"),
			edit("e3", "e2", "a2", null),
			edit("e4", "e3", "r2", null),
			user("u2", "e4", "More"),
		]);

	it("marks a dropped reply and a shortened result with what the agent reads instead", async () => {
		const messages = await readHarnessTranscript(edited(), SESSION);
		const byId = new Map(messages.map((message) => [message.id, message]));
		const a1 = byId.get("a1");
		const a2 = byId.get("a2");
		expect(a1?.role === "assistant" && a1.dropped).toBeFalsy();
		expect(a1?.role === "assistant" && a1.blocks[0]?.kind === "tool" && a1.blocks[0].result?.contextReplacement).toBe("short");
		expect(a2?.role === "assistant" && a2.dropped).toBe(true);
		expect(a2?.role === "assistant" && a2.blocks[1]?.kind === "tool" && a2.blocks[1].result?.contextReplacement).toBeUndefined();
		expect(byId.get("a3")?.role === "assistant" && (byId.get("a3") as { dropped?: true }).dropped).toBeFalsy();
	});

	it("sums what the edits freed in the usage, each entry once by its newest edit", async () => {
		// r1 to "short", then a2 and r2 whole (r2's earlier shortening is superseded).
		expect((await readHarnessUsage(edited(), SESSION)).freedTokens).toBe(BIG - tokensOf("short") + tokensOf([{ type: "text", text: "t" }, { type: "toolCall", name: "read", arguments: {} }]) + BIG);
	});

	// Review 2691 W1: pi omits a failed attempt and its results with the same null edit, right after them, before it retries:
	// on an error, and on a `length` stop in overflow recovery. The agent's edit comes after the newer reply that asked for it.
	const omittedByPi = (stopReason: string) =>
		session([
			header,
			user("u1", null, "Go"),
			assistant("a1", "u1", [{ type: "toolCall", id: "c1", name: "read", arguments: {} }], { stopReason, errorMessage: "overloaded" }),
			result("r1", "a1", "c1", big),
			edit("e1", "r1", "a1", null),
			edit("e2", "e1", "r1", null),
			assistant("a2", "e2", [{ type: "text", text: "done after a retry" }]),
			user("u2", "a2", "More"),
		]);
	const droppedByAgent = (stopReason: string) =>
		session([
			header,
			user("u1", null, "Go"),
			assistant("a1", "u1", [{ type: "toolCall", id: "c1", name: "read", arguments: {} }], { stopReason, errorMessage: "stopped" }),
			result("r1", "a1", "c1", big),
			user("u2", "r1", "Tidy up"),
			assistant("a2", "u2", [{ type: "toolCall", id: "c2", name: "context_edit", arguments: {} }]),
			edit("e1", "a2", "a1", null),
			edit("e2", "e1", "r1", null),
			user("u3", "e2", "More"),
		]);
	const markedAndFreed = async (file: string) => {
		const a1 = (await readHarnessTranscript(file, SESSION)).find((message) => message.id === "a1") as { dropped?: true };
		return { dropped: a1.dropped === true, freed: (await readHarnessUsage(file, SESSION)).freedTokens };
	};

	it.each(["error", "length"])("leaves pi's own omission of a %s attempt unmarked and uncounted", async (stopReason) => {
		expect(await markedAndFreed(omittedByPi(stopReason))).toEqual({ dropped: false, freed: 0 });
	});

	it.each(["aborted", "error", "stop"])("marks and counts the agent's own drop of a reply that ended with %s", async (stopReason) => {
		const { dropped, freed } = await markedAndFreed(droppedByAgent(stopReason));
		expect(dropped).toBe(true);
		// The result goes with its reply.
		expect(freed).toBeGreaterThanOrEqual(tokensOf(big));
	});
});

describe("a topic folded again from the same message (review 2728 W2)", () => {
	const edit = (id: string, parentId: string, targetId: string, replacement: string | null) =>
		JSON.stringify({ type: "context_edit", id, parentId, timestamp: at(4), targetId, replacement: replacement === null ? null : { content: [{ type: "text", text: replacement }] } });
	const fold = (id: string, parentId: string, entries: string[], done: string) =>
		JSON.stringify({ type: "custom", id, parentId, timestamp: at(4), customType: "dev3-context-fold", data: { kind: "topic", from: "u1", entries, keep: [], done, decided: "", open: "", userMessages: entries.filter((e) => e.startsWith("u")).length, freedTokens: 10 } });

	it("shows the newest fold on the marker, with every message it covers", async () => {
		const messages = await readHarnessTranscript(
			session([
				header,
				user("u1", null, "One"),
				assistant("a1", "u1", [{ type: "text", text: "first" }]),
				user("u2", "a1", "Two"),
				assistant("a2", "u2", [{ type: "text", text: "second" }]),
				edit("e1", "a2", "u1", "[Topic folded]"),
				edit("e2", "e1", "a1", null),
				fold("f1", "e2", ["u1", "a1"], "older"),
				edit("e3", "f1", "u2", null),
				edit("e4", "e3", "a2", null),
				fold("f2", "e4", ["u1", "a1", "u2", "a2"], "newer"),
				user("u3", "f2", "Three"),
			]),
			SESSION,
		);
		const head = messages.find((message) => message.id === "u1");
		expect(head?.role === "user" && head.topicFold).toMatchObject({ messages: 4, userMessages: 2, done: "newer" });
		expect(messages.filter((message) => message.topic === "u1").map((message) => message.id)).toEqual(["u1", "a1", "u2", "a2"]);
	});
});

describe("tool and thinking times (parity slice 6)", () => {
	const result = (id: string, parentId: string, toolCallId: string, text: string, extra: object = {}) =>
		JSON.stringify({ type: "message", id, parentId, timestamp: at(3), message: { role: "toolResult", toolCallId, toolName: "bash", isError: false, content: [{ type: "text", text }], timestamp: 0, ...extra } });
	const call = (id: string, name = "bash") => ({ type: "toolCall", id, name, arguments: { command: id } });
	const toolBlocks = (messages: HarnessTranscriptMessage[]) => messages.flatMap((message) => (message.role === "assistant" ? message.blocks : [])).flatMap((block) => (block.kind === "tool" ? [block] : []));
	const thinkingBlocks = (messages: HarnessTranscriptMessage[]) => messages.flatMap((message) => (message.role === "assistant" ? message.blocks : [])).filter((block) => block.kind === "thinking");

	it("carries pi's time and a bash call's exit code on each result, and dev3's thinking time by the reply's content index", async () => {
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [{ type: "text", text: "First," }, { type: "thinking", thinking: "plan" }, { type: "thinking", thinking: "" }, { type: "thinking", thinking: "", redacted: true }, call("c1")], { timestamp: 1_000, stopReason: "toolUse" }),
			result("r1", "a1", "c1", "ok", { durationMs: 640 }),
			assistant("a2", "r1", [{ type: "thinking", thinking: "again" }, { type: "text", text: "Done." }], { timestamp: 2_000 }, 4),
		]);
		// Index 2 is a hidden block pi stores empty: no card, so its time goes nowhere.
		writeFileSync(join(dir, THINKING_TIMES_FILE), `${JSON.stringify({ at: 1_000, blocks: { "1": 4_200, "2": 50, "3": 800 } })}\n${JSON.stringify({ at: 2_000, blocks: { "0": 300 } })}\n`);
		const messages = await readHarnessTranscript(dir, SESSION);
		expect(thinkingBlocks(messages)).toEqual([
			{ kind: "thinking", text: "plan", durationMs: 4_200 },
			{ kind: "thinking", text: "", redacted: true, durationMs: 800 },
			{ kind: "thinking", text: "again", durationMs: 300 },
		]);
		expect(toolBlocks(messages).map((block) => block.result)).toEqual([{ text: "ok", isError: false, durationMs: 640, exitCode: 0 }]);
	});

	it("leaves both out of an old session: no time on its results, no timestamp or no dev3 record for its replies", async () => {
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [{ type: "thinking", thinking: "untimed" }, call("c1"), call("c2")], { stopReason: "toolUse" }),
			result("r1", "a1", "c1", "ok"),
			result("r2", "r1", "c2", "ok", { durationMs: -5 }),
			assistant("a2", "r2", [{ type: "thinking", thinking: "unrecorded" }, { type: "text", text: "Done." }], { timestamp: 2_000 }, 4),
		]);
		writeFileSync(join(dir, THINKING_TIMES_FILE), `{"at":2000,"blocks":{"0":"soon"}}\n${JSON.stringify({ at: 9_999, blocks: { "0": 1 } })}\n{"at":20`);
		const messages = await readHarnessTranscript(dir, SESSION);
		expect(thinkingBlocks(messages)).toEqual([
			{ kind: "thinking", text: "untimed" },
			{ kind: "thinking", text: "unrecorded" },
		]);
		expect(toolBlocks(messages).map((block) => block.result)).toEqual([
			{ text: "ok", isError: false, exitCode: 0 },
			{ text: "ok", isError: false, exitCode: 0 },
		]);
	});

	it("reads a failed bash call's exit code from pi's last line, and none for a timeout, another tool or a call that never ran", async () => {
		const failed = (id: string, toolCallId: string, text: string, toolName = "bash") => result(id, "prev", toolCallId, text, { isError: true, toolName, durationMs: 30 });
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [call("c1"), call("c2"), call("c3", "read"), call("c4"), call("c5")], { stopReason: "toolUse" }),
			failed("r1", "c1", "make: *** [all] Error 2\n\nCommand exited with code 2").replace('"parentId":"prev"', '"parentId":"a1"'),
			failed("r2", "c2", "partial\n\nCommand timed out after 5 seconds").replace('"parentId":"prev"', '"parentId":"r1"'),
			failed("r3", "c3", "Command exited with code 1", "read").replace('"parentId":"prev"', '"parentId":"r2"'),
			failed("r4", "c4", PARKED_REASON).replace('"parentId":"prev"', '"parentId":"r3"'),
			failed("r5", "c5", "Command exited with code 3 because\nmore").replace('"parentId":"prev"', '"parentId":"r4"'),
		]);
		const results = toolBlocks(await readHarnessTranscript(dir, SESSION)).map((block) => block.result);
		expect(results.map((r) => r?.exitCode)).toEqual([2, undefined, undefined, undefined, undefined]);
		expect(results.map((r) => r?.durationMs)).toEqual([30, 30, 30, undefined, 30]);
	});

	it("pairs each of a reply's parallel calls with its own time, whichever finished first", async () => {
		const dir = session([
			header,
			user("u1", null, "go"),
			assistant("a1", "u1", [call("c1"), call("c2"), call("c3")], { stopReason: "toolUse" }),
			result("r2", "a1", "c2", "two", { durationMs: 20 }),
			result("r3", "r2", "c3", "three", { durationMs: 1_500, isError: true, content: [{ type: "text", text: "Command exited with code 127" }] }),
			result("r1", "r3", "c1", "one", { durationMs: 900 }),
		]);
		const blocks = toolBlocks(await readHarnessTranscript(dir, SESSION));
		expect(blocks.map((block) => [block.id, block.result?.durationMs, block.result?.exitCode])).toEqual([
			["c1", 900, 0],
			["c2", 20, 0],
			["c3", 1_500, 127],
		]);
	});
});

describe("the context the agent's edits freed since the newest reply (live meter)", () => {
	const measured = (total: number) => ({ usage: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: total, cost: { total: 0 } } });
	const withheld = { usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } } };
	const result = (id: string, parentId: string, toolCallId: string, text: string) =>
		JSON.stringify({ type: "message", id, parentId, timestamp: at(3), message: { role: "toolResult", toolCallId, toolName: "read", content: [{ type: "text", text }] } });
	const edit = (id: string, parentId: string, targetId: string, replacement: string | null) =>
		JSON.stringify({ type: "context_edit", id, parentId, timestamp: at(4), targetId, replacement: replacement === null ? null : { content: [{ type: "text", text: replacement }] } });
	const call = (id: string, name = "read") => ({ type: "toolCall", id, name, arguments: {} });
	const big = "x".repeat(400);
	const BIG = tokensOf(big);
	const SHORTENED = BIG - tokensOf("short");
	const A2 = tokensOf([{ type: "text", text: "y".repeat(40) }, call("c2")]);
	const before = [
		header,
		user("u1", null, "Go"),
		assistant("a1", "u1", [call("c1")], measured(1_000)),
		result("r1", "a1", "c1", big),
		assistant("a2", "r1", [{ type: "text", text: "y".repeat(40) }, call("c2")], measured(1_200)),
		result("r2", "a2", "c2", big),
		assistant("a3", "r2", [call("c3", "context_edit")], measured(5_000)),
		result("x3", "a3", "c3", "Queued 3 edits"),
	];
	// The batch a3 asked for, committed at its step's end: r1 shortened, a2 dropped with r2.
	const batch = [edit("e1", "x3", "r1", "short"), edit("e2", "e1", "a2", null), edit("e3", "e2", "r2", null)];
	const read = async (lines: string[]) => {
		const usage = await readHarnessUsage(session(lines), SESSION);
		return { contextTokens: usage.contextTokens, contextFreed: usage.contextFreed };
	};

	it("is nothing before an edit is committed: a queued or refused edit writes no entry", async () => {
		expect(await read(before)).toEqual({ contextTokens: 5_000, contextFreed: 0 });
	});

	it("counts a committed batch against the reply that measured the context", async () => {
		const { contextTokens, contextFreed } = await read([...before, ...batch]);
		expect(contextTokens).toBe(5_000);
		expect(contextFreed).toBe(SHORTENED + A2 + BIG);
	});

	it("adds the old meter lines the next request left out, and nothing of them once a reply measured it", async () => {
		const stamp = (cut?: unknown) => JSON.stringify({ type: "custom", customType: "dev3-meter-stamp", id: "s1", parentId: "e3", timestamp: at(5), data: { text: "time 09:00:00 · turn 1s", day: "2026-12-22", turnAt: 1, size: 9, ...(cut ? { cut } : {}) } });
		expect((await read([...before, ...batch, stamp({ from: "r1", tokens: 700 })])).contextFreed).toBe(SHORTENED + A2 + BIG + 700);
		expect((await read([...before, ...batch, stamp()])).contextFreed).toBe(SHORTENED + A2 + BIG);
		const measuredAgain = assistant("a4", "s1", [{ type: "text", text: "done" }], measured(4_000));
		expect(await read([...before, ...batch, stamp({ from: "r1", tokens: 700 }), measuredAgain])).toEqual({ contextTokens: 4_000, contextFreed: 0 });
	});

	it("adds a later edit while the next usage is withheld, each entry once, from its size at the measure", async () => {
		const lines = [
			...before,
			...batch,
			// A reply that reported no usage (and so measured nothing), a refused edit that committed nothing, another reply.
			assistant("a4", "e3", [call("c4", "context_edit")], withheld),
			result("x4", "a4", "c4", "Nothing was edited"),
			assistant("a5", "x4", [call("c5", "context_edit")], withheld),
			result("x5", "a5", "c5", "Queued 2 edits"),
			// r1 dropped after its shortening: freed once, whole. x4 is newer than the measure: never counted in it.
			edit("e4", "x5", "a1", null),
			edit("e5", "e4", "r1", null),
			edit("e6", "e5", "x4", "x"),
		];
		expect(await read(lines)).toEqual({ contextTokens: 5_000, contextFreed: BIG + A2 + BIG + tokensOf([call("c1")]) });
	});

	it("drops the estimate once a reply measures the context again, so nothing is taken off twice", async () => {
		const lines = [...before, ...batch, assistant("a4", "e3", [{ type: "text", text: "done" }], measured(4_790))];
		expect(await read(lines)).toEqual({ contextTokens: 4_790, contextFreed: 0 });
	});

	it("frees nothing when no context is known, and leaves pi's omission of a failed attempt out", async () => {
		const compacted = [...before, ...batch, JSON.stringify({ type: "compaction", id: "k", parentId: "e3", timestamp: at(5), summary: "s", firstKeptEntryId: "u1", tokensBefore: 5_000 })];
		expect(await read(compacted)).toEqual({ contextTokens: null, contextFreed: 0 });
		const omitted = [
			...before,
			assistant("f1", "x3", [call("cf")], { stopReason: "error", errorMessage: "overloaded", ...withheld }),
			result("rf", "f1", "cf", big),
			edit("o1", "rf", "f1", null),
			edit("o2", "o1", "rf", null),
		];
		expect(await read(omitted)).toEqual({ contextTokens: 5_000, contextFreed: 0 });
	});
});
