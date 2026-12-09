import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WORKER_NAMES } from "../worker-names";

const SRC = join(__dirname, "..");

describe("worker names", () => {
	it("gives every dev3 Worker a name", () => {
		const unnamed = readdirSync(SRC)
			.filter((f) => f.endsWith(".ts"))
			.filter((f) => /new Worker\((?![^)]*\bname:)/.test(readFileSync(join(SRC, f), "utf8")))
			.filter((f) => f !== "worker-names.ts");
		expect(unnamed).toEqual([]);
	});

	it("uses distinct names", () => {
		const names = Object.values(WORKER_NAMES);
		expect(new Set(names).size).toBe(names.length);
	});
});
