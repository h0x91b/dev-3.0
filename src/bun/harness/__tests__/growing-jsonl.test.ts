import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

	it("gives the same array while the file is unchanged, and a new one once it grew", () => {
		writeFileSync(path, rows(0, 2));
		const before = read();
		expect(read()).toBe(before);
		appendFileSync(path, row(2));
		const after = read();
		expect(after).not.toBe(before);
		expect(after[0]).toBe(before[0]);
		expect(after[1]).toBe(before[1]);
		expect(before.map((each) => each.n)).toEqual([0, 1]);
		expect(numbers()).toEqual([0, 1, 2]);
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
		let seen: readonly Row[] = [];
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
