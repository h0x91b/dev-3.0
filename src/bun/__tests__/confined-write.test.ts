import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertWriteStaysInside } from "../confined-write";

const ROOT = join(tmpdir(), `dev3-confined-write-${process.pid}`);
const WT = join(ROOT, "wt");
const OUTSIDE = join(ROOT, "outside");

beforeEach(() => {
	mkdirSync(WT, { recursive: true });
	mkdirSync(OUTSIDE, { recursive: true });
});
afterEach(() => rmSync(ROOT, { recursive: true, force: true }));

describe("assertWriteStaysInside", () => {
	it("allows plain and missing paths inside the root", () => {
		expect(() => assertWriteStaysInside(WT, join(WT, ".dev3", "config.json"))).not.toThrow();
		mkdirSync(join(WT, ".dev3"));
		expect(() => assertWriteStaysInside(WT, join(WT, ".dev3", "config.json"))).not.toThrow();
	});

	it("allows a symlink that stays inside the root", () => {
		mkdirSync(join(WT, "shared"));
		symlinkSync(join(WT, "shared"), join(WT, ".dev3"));
		expect(() => assertWriteStaysInside(WT, join(WT, ".dev3", "config.json"))).not.toThrow();
	});

	it.each([
		["a .dev3 folder symlink", () => symlinkSync(OUTSIDE, join(WT, ".dev3")), ".dev3/config.json"],
		["a .gitignore symlink", () => { writeFileSync(join(OUTSIDE, "gi"), ""); symlinkSync(join(OUTSIDE, "gi"), join(WT, ".gitignore")); }, ".gitignore"],
		["a config file symlink", () => { mkdirSync(join(WT, ".dev3")); symlinkSync(join(OUTSIDE, "x.json"), join(WT, ".dev3", "config.json")); }, ".dev3/config.json"],
		["a broken symlink", () => symlinkSync(join(ROOT, "missing"), join(WT, ".dev3")), ".dev3/config.json"],
	])("refuses %s that leaves the root", (_what, arrange, rel) => {
		arrange();
		expect(() => assertWriteStaysInside(WT, join(WT, rel))).toThrow(/symlink/);
	});

	it("refuses a target outside the root outright", () => {
		expect(() => assertWriteStaysInside(WT, join(OUTSIDE, "config.json"))).toThrow(/outside/);
	});
});
