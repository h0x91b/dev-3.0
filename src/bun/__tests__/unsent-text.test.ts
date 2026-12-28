import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UnsentTextStore } from "../unsent-text";

let root = "";
let store: UnsentTextStore;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "unsent-"));
	store = new UnsentTextStore(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const key = "task-1/draft";
const save = (value: unknown, more: { base?: number; sendId?: string; idleMs?: number } = {}) => store.save({ key, base: 0, idleMs: 0, by: "win", value, ...more });
const files = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));

describe("unsent text on disk", () => {
	it("is readable by the user only, and a page cannot pick another folder", () => {
		store.putBlob(key, "picture");
		save({ text: "secret" });
		expect(files()).toHaveLength(2);
		if (process.platform !== "win32") {
			for (const file of files()) expect(statSync(file).mode & 0o777).toBe(0o600);
			expect(statSync(join(root, "task-1")).mode & 0o777).toBe(0o700);
		}
		expect(() => store.save({ key: "../data/draft", base: 0, idleMs: 0, by: "win", value: { text: "x" } })).toThrow();
	});

	it("a taken message leaves no words behind, and a save that arrives after it cannot bring them back", () => {
		const paste = store.putBlob(key, "long paste");
		save({ text: "send me", pastes: [{ blob: paste }] });
		store.take({ key, text: "send me", id: "s1", by: "win", base: 0, pastes: ["long paste"] });
		expect(store.list()).toEqual([]);
		expect(files().map((file) => readFileSync(file, "utf8")).join()).not.toMatch(/send me|long paste/);
		save({ text: "send me\n\nand this" }, { sendId: "s1" });
		expect(store.list()[0].value).toEqual({ text: "and this" });
	});

	it("a send leaves another window's own text alone, also when it begins with the same words", () => {
		save({ text: "First" });
		const { rev } = store.list()[0];
		store.save({ key, base: rev, idleMs: 0, by: "other", value: { text: "Firstly" } });
		store.take({ key, text: "First", id: "s1", by: "win", base: rev });
		expect(store.value(key)).toEqual({ text: "Firstly" });
	});

	it("never writes over text another window changed since", () => {
		save({ text: "one" });
		const { rev } = store.list()[0];
		expect(save({ text: "stale" }, { base: rev - 1, idleMs: 60_000 })).toEqual({ conflict: true, rev, value: { text: "one" }, older: true });
		expect(store.list()[0].value).toEqual({ text: "one" });
	});

	it("goes with its task, and a late save of that task's page does not come back", () => {
		save({ text: "bye" });
		store.save({ key: "task-2/draft", base: 0, idleMs: 0, by: "win", value: { text: "stays" } });
		store.forget("task-1");
		save({ text: "bye" });
		expect(store.list().map((entry) => entry.key)).toEqual(["task-2/draft"]);
	});
});
