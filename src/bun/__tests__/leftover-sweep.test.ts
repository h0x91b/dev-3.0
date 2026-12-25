import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock("../logger", () => ({ createLogger: () => Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [level, (...line: unknown[]) => logged.push([level, ...line])])) }));

import { noteOutputFile, OUTPUT_KEEP_DAYS, type SweepOptions, sweepLeftovers, sweepMayDelete } from "../leftover-sweep";

const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const UUID = "0b2f1c9e-7a51-4a0e-9d9b-2f3f3a6f1a11";
const TASK = "11111111-2222-4333-8444-555555555555";
const SESSION = `2026-12-01T10-00-00-000Z_dev3-${TASK}.jsonl`;
let root = "";
const at = (...parts: string[]) => join(root, ...parts);
/** A file last written `days` ago. */
function put(path: string, content = "x", days = 2): string {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, content);
	const time = new Date(NOW - days * DAY_MS);
	utimesSync(path, time, time);
	return path;
}
const sweep = (over: Partial<SweepOptions> = {}) => sweepLeftovers({ dataDirs: [at("data", "p")], outputLists: at("lists"), temp: at("tmp"), now: NOW, alive: () => false, chatRuns: () => false, ...over });

beforeEach(() => {
	logged.length = 0;
	root = mkdtempSync(join(tmpdir(), "dev3-leftover-sweep-"));
	put(at("data", "p", "tasks.json"), '[{"id":"a"}]');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a half-written board", () => {
	const temp = () => at("data", "p", "tasks.json.tmp-68852-11");

	it("goes once its writer is dead, it is a day old and the board is whole", async () => {
		put(temp());
		expect(await sweep()).toMatchObject({ removed: 1, kept: 0 });
		expect(readdirSync(at("data", "p"))).toEqual(["tasks.json"]);
	});

	it("stays while a process has the writer's number, however old it is", async () => {
		put(temp(), "x", 90);
		const alive = vi.fn(() => true);
		expect((await sweep({ alive })).removed).toBe(0);
		expect(alive).toHaveBeenCalledWith(68852);
	});

	it("stays for its first day", async () => {
		put(temp(), "x", 0.9);
		expect((await sweep()).removed).toBe(0);
	});

	it.each([["missing", null], ["empty", ""], ["cut short", '[{"id":"a"']])("stays, and is logged, while the board is %s: it may be the only good copy", async (_, board) => {
		rmSync(at("data", "p", "tasks.json"));
		if (board !== null) put(at("data", "p", "tasks.json"), board);
		put(temp());
		expect(await sweep()).toMatchObject({ removed: 0, kept: 1 });
		expect(existsSync(temp())).toBe(true);
		expect(logged).toEqual([["warn", expect.stringContaining("Kept a leftover copy"), expect.anything()]]);
	});

	it("is known by its whole name: nothing else in the folder is touched", async () => {
		const others = ["tasks.json.lock", "tasks copy.json", "tasks.json.tmp-1", "tasks.json.tmp-1-2-3", "tasks.json.tmp-1-2.bak", "messages.json.tmp-1-2", "xtasks.json.tmp-1-2", "tasks-backups/tasks.json.tmp-1-2"];
		for (const name of others) put(at("data", "p", name));
		expect(await sweep()).toMatchObject({ removed: 0, kept: 0 });
		for (const name of others) expect(existsSync(at("data", "p", name)), name).toBe(true);
	});

	it("is never a link or a folder", async () => {
		const target = put(at("precious"));
		symlinkSync(target, temp());
		mkdirSync(at("data", "p", "tasks.json.tmp-68852-12"));
		expect((await sweep()).removed).toBe(0);
		expect(existsSync(target)).toBe(true);
	});
});

describe("a copy of a chat", () => {
	const chat = (...parts: string[]) => at("data", "p", "harness", TASK, ...parts);
	const whole = '{"type":"session","version":3}\n{"type":"message"}\n';

	it("goes from the chat, its other chats and their images", async () => {
		put(chat(SESSION), whole);
		put(chat(`${SESSION}.tmp-${UUID}`));
		put(chat("chats", "c1", SESSION), whole);
		put(chat("chats", "c1", `${SESSION}.tmp-${UUID}`));
		const image = "a".repeat(64);
		put(chat("images", image));
		put(chat("images", `${image}.tmp-${UUID}`));
		expect(await sweep()).toMatchObject({ removed: 3, kept: 0 });
		expect(readFileSync(chat(SESSION), "utf8")).toBe(whole);
		expect(existsSync(chat("images", image))).toBe(true);
	});

	it("stays while a turn of the chat runs, while it is fresh, and while the session is missing or torn", async () => {
		const copy = put(chat(`${SESSION}.tmp-${UUID}`));
		expect(await sweep()).toMatchObject({ removed: 0, kept: 1 });
		put(chat(SESSION), `${whole}{"type":"mess`);
		expect(await sweep()).toMatchObject({ removed: 0, kept: 1 });
		put(chat(SESSION), whole);
		expect(await sweep({ chatRuns: (dir) => dir === chat() })).toMatchObject({ removed: 0, kept: 0 });
		put(copy, "x", 0.5);
		expect(await sweep()).toMatchObject({ removed: 0, kept: 0 });
	});

	it("leaves the ledger, the locks and files of another shape alone", async () => {
		for (const name of ["runs.jsonl", "run.lock", `runs.jsonl.tmp-${UUID}`, `${SESSION}.tmp-1234`, `${SESSION}.bak`]) put(chat(name), whole, 90);
		put(chat(SESSION), whole, 90);
		expect(await sweep()).toMatchObject({ removed: 0, kept: 0 });
	});
});

describe("a command's full output", () => {
	const ours = () => at("tmp", "pi-bash-0123456789abcdef.log");
	const theirs = () => at("tmp", "pi-bash-fedcba9876543210.log");
	const noted = (days: number) => new Date(NOW - days * DAY_MS);

	it("goes a week after a chat of ours made it, and the user's own pi keeps its files", async () => {
		for (const path of [ours(), theirs()]) put(path, "x", 30);
		await noteOutputFile(ours(), at("lists"), noted(OUTPUT_KEEP_DAYS - 1));
		expect((await sweep()).removed).toBe(0);
		await noteOutputFile(ours(), at("lists"), noted(OUTPUT_KEEP_DAYS + 2));
		expect((await sweep()).removed).toBe(1);
		expect([existsSync(ours()), existsSync(theirs())]).toEqual([false, true]);
		expect(readdirSync(at("lists"))).toHaveLength(1);
	});

	it("is deleted only from the temp folder, by its exact name, whatever a list says", async () => {
		const elsewhere = put(at("home", "pi-bash-0123456789abcdef.log"), "x", 30);
		const other = put(at("tmp", "notes.log"), "x", 30);
		put(at("lists", "2026-12-01.txt"), `${elsewhere}\n${other}\n${at("tmp", "..", "data", "p", "tasks.json")}\n`);
		expect((await sweep()).removed).toBe(0);
		for (const path of [elsewhere, other, at("data", "p", "tasks.json")]) expect(existsSync(path)).toBe(true);
	});

	it("notes nothing that is not such a file, and survives a folder it cannot write", async () => {
		await noteOutputFile("/etc/passwd", at("lists"));
		expect(existsSync(at("lists"))).toBe(false);
		if (process.getuid?.() === 0 || process.platform === "win32") return;
		mkdirSync(at("locked"));
		chmodSync(at("locked"), 0o500);
		await noteOutputFile(ours(), at("locked", "lists"));
		chmodSync(at("locked"), 0o700);
		expect(logged[0]?.[0]).toBe("warn");
	});
});

describe("the first sweep on a machine", () => {
	it("deletes nothing and logs every path; the next one, a day later, deletes them and logs them again", async () => {
		const temp = put(at("data", "p", "tasks.json.tmp-68852-11"));
		const mark = at("mark.json");
		expect(await sweepMayDelete(mark, NOW)).toBe(false);
		expect((await sweep({ rehearse: true })).removed).toBe(1);
		expect(existsSync(temp)).toBe(true);
		expect(logged).toEqual([["info", "Would remove a leftover file", { path: temp, sizeMb: 0 }]]);
		expect(await sweepMayDelete(mark, NOW + DAY_MS / 24), "a restart an hour later").toBe(false);
		expect(await sweepMayDelete(mark, NOW + DAY_MS)).toBe(true);
		await sweep();
		expect(existsSync(temp)).toBe(false);
		expect(logged[1]).toEqual(["info", "Removed a leftover file", { path: temp, sizeMb: 0 }]);
	});

	it("starts over from a mark it cannot read", async () => {
		put(at("mark.json"), "{");
		expect(await sweepMayDelete(at("mark.json"), NOW)).toBe(false);
		expect(await sweepMayDelete(at("mark.json"), NOW + DAY_MS)).toBe(true);
	});
});
