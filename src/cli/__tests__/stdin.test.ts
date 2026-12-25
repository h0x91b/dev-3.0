import { describe, expect, it } from "vitest";
import { Buffer } from "node:buffer";
import { Readable } from "node:stream";
import { readStdin } from "../stdin";

describe("readStdin", () => {
	it("keeps a multibyte character intact when a chunk boundary splits its bytes", async () => {
		const bytes = Buffer.from("Проверка 🙂", "utf-8");
		const input = Readable.from([bytes.subarray(0, 1), bytes.subarray(1, 19), bytes.subarray(19)]);

		expect(await readStdin(input)).toBe("Проверка 🙂");
	});
});
