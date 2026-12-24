import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGrowingJsonl } from "../growing-jsonl";

type Row = { type: string; n?: number; text?: string };
const isRow = (value: unknown): value is Row => typeof (value as Row | null)?.type === "string";

/** What a reader with no memory finds. */
function readAll(path: string): Row[] {
	return readFileSync(path, "utf8").split("\n").flatMap((line) => {
		try {
			const row: unknown = JSON.parse(line);
			return isRow(row) ? [row] : [];
		} catch {
			return [];
		}
	});
}

describe("readGrowingJsonl", () => {
	let dir: string;
	let path: string;
	const read = () => readGrowingJsonl(path, isRow);
	const row = (n: number, text = "") => `${JSON.stringify({ type: "row", n, text })}\n`;
	const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(from + i)).join("");
	const numbers = () => read().map((each) => each.n);

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dev3-growing-"));
		path = join(dir, "rows.jsonl");
	});
	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(dir, { recursive: true, force: true });
	});

	it("parses each line once", () => {
		writeFileSync(path, rows(0, 100));
		expect(read()).toHaveLength(100);
		const parse = vi.spyOn(JSON, "parse");
		expect(read()).toHaveLength(100);
		expect(parse).not.toHaveBeenCalled();
		appendFileSync(path, row(100));
		expect(numbers()[100]).toBe(100);
		expect(parse).toHaveBeenCalledTimes(1);
	});

	it("gives each caller its own array: a later append does not grow an earlier one", () => {
		writeFileSync(path, rows(0, 2));
		const before = read();
		appendFileSync(path, row(2));
		const after = read();
		after.reverse();
		expect(before.map((each) => each.n)).toEqual([0, 1]);
		expect(numbers()).toEqual([0, 1, 2]);
	});

	it("returns nothing for a missing file, and forgets one that was removed", () => {
		expect(read()).toEqual([]);
		writeFileSync(path, rows(0, 3));
		expect(read()).toHaveLength(3);
		rmSync(path);
		expect(read()).toEqual([]);
		writeFileSync(path, row(9));
		expect(numbers()).toEqual([9]);
	});

	it("throws for what is no file, also after it was one", () => {
		writeFileSync(path, rows(0, 3));
		read();
		rmSync(path);
		mkdirSync(path);
		expect(read).toThrow();
	});

	it("reads a truncated file anew, and what is appended to it", () => {
		writeFileSync(path, rows(0, 50));
		read();
		truncateSync(path, Buffer.byteLength(rows(0, 10)) + 7);
		expect(numbers()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
		appendFileSync(path, `\n${row(77)}`);
		expect(numbers()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 77]);
		truncateSync(path, 0);
		expect(read()).toEqual([]);
	});

	it("reads a file cut and grown past its old size between two reads anew", () => {
		writeFileSync(path, rows(0, 10));
		read();
		truncateSync(path, 0);
		appendFileSync(path, rows(100, 150));
		expect(numbers()).toEqual(Array.from({ length: 50 }, (_, i) => 100 + i));
	});

	it("reads a file put in its place anew, longer or of the same size", () => {
		writeFileSync(path, rows(0, 10));
		read();
		for (const next of [rows(10, 20), rows(10, 40)]) {
			writeFileSync(`${path}.new`, next);
			renameSync(`${path}.new`, path);
			expect(read()).toEqual(readAll(path));
		}
	});

	it("reads a file written over with as many bytes anew", () => {
		writeFileSync(path, rows(0, 10));
		read();
		const { ino } = statSync(path);
		writeFileSync(path, rows(0, 10).replace('"n":3', '"n":8'));
		utimesSync(path, new Date(), new Date(Date.now() + 5000));
		expect(statSync(path).ino).toBe(ino);
		expect(numbers()).toEqual([0, 1, 2, 8, 4, 5, 6, 7, 8, 9]);
	});

	it("counts a last line without a break, once, and drops a torn one", () => {
		writeFileSync(path, rows(0, 2) + row(2).trimEnd());
		expect(numbers()).toEqual([0, 1, 2]);
		expect(numbers()).toEqual([0, 1, 2]);
		appendFileSync(path, `\n${row(3)}{"type":"row","n":4`);
		expect(numbers()).toEqual([0, 1, 2, 3]);
		appendFileSync(path, `\n${row(5)}`);
		expect(numbers()).toEqual([0, 1, 2, 3, 5]);
	});

	it("matches a full read at every byte of a file that arrives piece by piece", () => {
		const whole = Buffer.from(`${row(1, "привет ✓ 🐈")}42\n\n${row(2, "x".repeat(300))}{"type":"torn\n${row(3, "é")}${row(4).trimEnd()}`);
		writeFileSync(path, "");
		for (let at = 0; at < whole.length; at++) {
			appendFileSync(path, whole.subarray(at, at + 1));
			expect(read()).toEqual(readAll(path));
		}
		expect(numbers()).toEqual([1, 2, 3, 4]);
	});

	it("loses and repeats nothing while two other processes append", async () => {
		writeFileSync(path, "");
		const writer = (from: number) =>
			new Promise<void>((resolve, reject) => {
				const code = `const fs=require("fs");for(let n=${from};n<${from + 1500};n++)fs.appendFileSync(process.argv[1],JSON.stringify({type:"row",n,text:"y".repeat(n%700)})+"\\n")`;
				spawn("node", ["-e", code, path], { stdio: "ignore" }).on("error", reject).on("exit", (status) => (status ? reject(new Error(`writer ended with ${status}`)) : resolve()));
			});
		let writing = true;
		const writers = Promise.all([writer(0), writer(10_000)]).finally(() => {
			writing = false;
		});
		let seen: Row[] = [];
		while (writing) {
			const now = read();
			expect(now.slice(0, seen.length)).toEqual(seen);
			seen = now;
			await new Promise((resolve) => setTimeout(resolve, 2));
		}
		await writers;
		expect(read()).toEqual(readAll(path));
		expect(new Set(numbers()).size).toBe(3000);
	}, 30_000);
});
