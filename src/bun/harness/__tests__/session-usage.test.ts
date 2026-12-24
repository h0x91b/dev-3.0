import { appendFileSync, copyFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readHarnessUsage } from "../session-usage";

let bytesRead = 0;
vi.mock("node:fs/promises", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs/promises")>();
	const open: typeof real.open = async (...args) => {
		const file = await real.open(...args);
		const read = file.read.bind(file) as (...input: unknown[]) => Promise<{ bytesRead: number }>;
		file.read = (async (...input: unknown[]) => {
			const result = await read(...input);
			bytesRead += result.bytesRead;
			return result;
		}) as unknown as typeof file.read;
		return file;
	};
	return { ...real, open };
});

let dir = "";
let file = "";
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-session-usage-"));
	file = join(dir, "2026-01-01T00-00-00-000Z_s1.jsonl");
	bytesRead = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lines = (...entries: object[]) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
const header = { type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" };
const user = (id: string, parentId: string | null, text: string) => ({ type: "message", id, parentId, timestamp: "", message: { role: "user", content: [{ type: "text", text }] } });
const reply = (id: string, parentId: string, input: number) => ({ type: "message", id, parentId, timestamp: "", message: { role: "assistant", provider: "fake", model: "m", content: [{ type: "text", text: id }], usage: { input, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: input + 1, cost: { total: 0.5 } } } });
const read = () => readHarnessUsage(dir, "s1");

it("reads only the lines written since the last read", async () => {
	writeFileSync(file, lines(header, user("u1", null, "x".repeat(500_000)), reply("a1", "u1", 100)));
	expect(await read()).toMatchObject({ replies: 1, tokens: { input: 100 } });
	expect(bytesRead).toBeGreaterThan(500_000);

	bytesRead = 0;
	appendFileSync(file, lines(user("u2", "a1", "Two"), reply("a2", "u2", 200)));
	expect(await read()).toMatchObject({ replies: 2, tokens: { input: 300, output: 2 }, contextTokens: 201, costByProvider: { fake: 1 } });
	expect(bytesRead).toBeLessThan(5_000);
});

it("counts what a later edit takes out of a line read long ago", async () => {
	writeFileSync(file, lines(header, user("u1", null, "word ".repeat(4_000)), reply("a1", "u1", 5_000)));
	expect((await read()).freedTokens).toBe(0);
	appendFileSync(file, lines(reply("a2", "a1", 5_100), { type: "context_edit", id: "e1", parentId: "a2", timestamp: "", targetId: "u1", replacement: null }));
	const edited = await read();
	expect(edited.freedTokens).toBeGreaterThan(1_000);
	expect(edited.contextFreed).toBe(edited.freedTokens);
});

it("follows the branch the newest line is on, though the other one was counted before", async () => {
	writeFileSync(file, lines(header, user("u1", null, "One"), reply("a1", "u1", 100)));
	await read();
	appendFileSync(file, lines(reply("b1", "u1", 7)));
	expect(await read()).toMatchObject({ replies: 1, tokens: { input: 7 } });
});

it("takes a last line without its line break, and reads it again once it is whole", async () => {
	const last = lines(reply("a1", "u1", 100));
	writeFileSync(file, lines(header, user("u1", null, "One")) + last.slice(0, 40));
	expect((await read()).replies).toBe(0);
	appendFileSync(file, last.slice(40, -1));
	expect((await read()).replies).toBe(1);
	appendFileSync(file, `\n${lines(reply("a2", "a1", 50))}`);
	expect(await read()).toMatchObject({ replies: 2, tokens: { input: 150 } });
});

it("starts over for a file put in its place, written anew or cut short", async () => {
	writeFileSync(file, lines(header, user("u1", null, "One"), reply("a1", "u1", 100)));
	await read();
	writeFileSync(`${file}.new`, lines(header, user("u1", null, "One"), reply("a1", "u1", 300), reply("a2", "a1", 1)));
	renameSync(`${file}.new`, file);
	expect(await read()).toMatchObject({ replies: 2, tokens: { input: 301 } });
	// The same file, longer than before, with other lines.
	writeFileSync(file, lines(header, user("u9", null, "Nine".repeat(200)), reply("a9", "u9", 9)));
	expect(await read()).toMatchObject({ replies: 1, tokens: { input: 9 } });
	writeFileSync(file, lines(header));
	expect((await read()).replies).toBe(0);
});

it("answers two reads at once with the same numbers", async () => {
	writeFileSync(file, lines(header, user("u1", null, "One"), reply("a1", "u1", 100)));
	const [first, second] = await Promise.all([read(), read()]);
	expect(second).toEqual(first);
	expect(first.replies).toBe(1);
});

const edit = (id: string, parentId: string, targetId: string, content: string | null) => ({ type: "context_edit", id, parentId, timestamp: "", targetId, replacement: content === null ? null : { content } });
/** The same file read by nobody before, as after a restart. */
const cold = async () => {
	copyFileSync(file, join(dir, "2026-01-01T00-00-00-000Z_cold.jsonl"));
	return readHarnessUsage(dir, "cold");
};

it("gives a chat read line by line the numbers of one read at once, whatever each line is", async () => {
	const provider = { type: "usage", provider: "warm", usage: { input: 3, cost: { total: 0.25 } } };
	const child = (id: string, parentId: string, billing: string) => ({ type: "message", id, parentId, timestamp: "", message: { role: "toolResult", toolName: "subagent", toolCallId: id, content: [], details: { usage: { input: 5, output: 2, cost: 0.125, priced: true, billing } } } });
	const failed = { ...reply("aaaaaa07", "aaaaaa06", 0), message: { role: "assistant", provider: "fake", model: "m2", content: [], usage: { input: 0, output: 0, cost: { total: 0 } } } };
	const entries = [
		header,
		user("aaaaaa01", null, "word ".repeat(900)),
		reply("aaaaaa02", "aaaaaa01", 900),
		child("aaaaaa03", "aaaaaa02", "api"),
		child("aaaaaa04", "aaaaaa03", "subscription"),
		{ ...provider, id: "aaaaaa05", parentId: "aaaaaa04", timestamp: "" },
		user("aaaaaa06", "aaaaaa05", "more ".repeat(300)),
		failed,
		// pi leaves its failed attempt out: nothing the agent freed.
		edit("aaaaaa08", "aaaaaa07", "aaaaaa07", null),
		reply("aaaaaa09", "aaaaaa08", 1_300),
		edit("aaaaaa0a", "aaaaaa09", "aaaaaa01", "kept ".repeat(100)),
		edit("aaaaaa0b", "aaaaaa0a", "aaaaaa01", null),
		reply("aaaaaa0c", "aaaaaa0b", 500),
		user("not-pi-id", "aaaaaa0c", "odd ".repeat(200)),
		edit("aaaaaa0d", "not-pi-id", "aaaaaa01", "back"),
		{ type: "compaction", id: "aaaaaa0e", parentId: "aaaaaa0d", timestamp: "", summary: "", usage: { input: 11, output: 1, cost: { total: 0.0625 } } },
		reply("aaaaaa0f", "aaaaaa0e", 200),
		edit("aaaaaa10", "aaaaaa0f", "not-pi-id", null),
		// The user edits an earlier message: another branch.
		user("bbbbbb01", "aaaaaa02", "Other"),
		reply("bbbbbb02", "bbbbbb01", 40),
	];
	writeFileSync(file, "");
	const seen = [];
	for (const entry of entries) {
		appendFileSync(file, lines(entry));
		const warm = await read();
		expect(warm).toEqual(await cold());
		seen.push(warm);
	}
	expect(seen[8]).toMatchObject({ freedTokens: 0, contextTokens: 901, model: { id: "m2" } });
	expect(seen[17]).toMatchObject({ replies: 5, apiCost: 0.125, subagentOnSubscription: true, costByProvider: { fake: 2.0625, warm: 0.25 }, contextTokens: 201 });
	expect(seen[17].freedTokens).toBeGreaterThan(1_000);
	expect(seen[17].contextFreed).toBeGreaterThan(150);
	expect(seen[19]).toMatchObject({ replies: 2, tokens: { input: 940 }, freedTokens: 0, subagentOnSubscription: false });
});

it("takes an unfinished line of another branch, and goes back when it was never written whole", async () => {
	writeFileSync(file, lines(header, user("u1", null, "One"), reply("a1", "u1", 100), reply("a2", "a1", 50)));
	await read();
	appendFileSync(file, lines(reply("b1", "u1", 7)).slice(0, -1));
	expect(await read()).toMatchObject({ replies: 1, tokens: { input: 7 } });
	writeFileSync(file, lines(header, user("u1", null, "One"), reply("a1", "u1", 100), reply("a2", "a1", 50), reply("a3", "a2", 1)));
	expect(await read()).toMatchObject({ replies: 3, tokens: { input: 151 } });
});
