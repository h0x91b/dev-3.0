import { appendFileSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toolResultView } from "../tool-view";
import { readHarnessUsage } from "../session-usage";
import { findHarnessSessionFile, readHarnessTranscript as readPage, subagentFileIn } from "../transcript";
import { SUBAGENT_DIR } from "../protocol";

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

	it("skips a torn last line, and survives a parent cycle", async () => {
		const dir = session([header, user("u1", "a1", "loop"), assistant("a1", "u1", [{ type: "text", text: "back" }])]);
		appendFileSync(join(findHarnessSessionFile(dir, SESSION) as string), '{"type":"message","id":"torn"');
		expect((await readHarnessTranscript(dir, SESSION)).map((m) => m.id)).toEqual(["u1", "a1"]);
	});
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
});

describe("findSubagentSessionFile (H9 slice 3)", () => {
	const childName = "2026-12-12T00-00-01-000Z_dev3-t1-sub-abc.jsonl";
	const withChild = (lines: string[]) => {
		const dir = session(lines);
		mkdirSync(join(dir, SUBAGENT_DIR));
		writeFileSync(join(dir, SUBAGENT_DIR, childName), `${[header, user("cu", null, "child task"), assistant("ca", "cu", [{ type: "text", text: "child answer" }])].join("\n")}\n`);
		return dir;
	};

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
});

