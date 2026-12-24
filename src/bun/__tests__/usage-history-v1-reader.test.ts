import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readHistoryV1 } from "../usage-history-v1-reader";

const dir = mkdtempSync(join(tmpdir(), "usage-v1-reader-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Every part joined back per path, with the size of the largest one. */
function read(text: string, chunkBytes: number) {
	const file = join(dir, "history.json");
	writeFileSync(file, text);
	const fd = openSync(file, "r");
	const values: Record<string, unknown> = {};
	let largest = 0;
	try {
		for (const part of readHistoryV1(fd, chunkBytes)) {
			if (!("values" in part)) { values[part.path] = part.value; continue; }
			largest = Math.max(largest, part.values.length);
			values[part.path] = [...(values[part.path] as unknown[] | undefined) ?? [], ...part.values];
		}
	} finally {
		closeSync(fd);
	}
	return { values, largest };
}

const tricky = [
	["claude:[\"a\\\\\",\"],}{[\"]", { model: "м-\u{1F600}", counts: { a: [1, [2]] }, note: "\"" }],
	["b", { model: "x,y", nested: { version: 3 } }],
	["c", null],
];

describe("readHistoryV1", () => {
	it("returns what JSON.parse does wherever the pieces are cut", () => {
		const history = { version: 1, claude: tricky, codex: [], superseded: { claude: ["k,1", "k\"2"], codex: [] }, later: { x: 1 } };
		for (const text of [JSON.stringify(history), JSON.stringify(history, null, 2)]) {
			for (let chunk = 1; chunk <= 40; chunk++) {
				expect(read(text, chunk).values, `chunk ${chunk}`).toEqual({
					version: 1, claude: tricky, codex: [], "superseded.claude": ["k,1", "k\"2"], "superseded.codex": [],
				});
			}
		}
	});

	it("never holds more than a piece of a long array", () => {
		const records = Array.from({ length: 5_000 }, (_, i) => [`key-${i}`, { i }]);
		const { values, largest } = read(JSON.stringify({ version: 1, records, superseded: [] }), 4_096);
		expect(values.records).toEqual(records);
		expect(largest).toBeLessThan(400);
	});

	it("rejects a cut-off or malformed history", () => {
		for (const text of ["", "{truncated", "[]", "{\"version\":1,\"claude\":[[\"a\",{}]", "{\"version\":1,\"claude\":[1}}", "{\"version\":1,\"claude\":[1,,2]}"]) {
			expect(() => read(text, 8), text).toThrow();
		}
	});
});
