import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
