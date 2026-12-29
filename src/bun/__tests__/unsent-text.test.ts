import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnsentTextStore } from "../unsent-text";

let root = "";
let store: UnsentTextStore;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "unsent-"));
	store = new UnsentTextStore(root);
});
afterEach(() => vi.waitFor(() => rmSync(root, { recursive: true, force: true })));

const key = "task-1/draft";
const save = (value: unknown, more: { base?: number; sendId?: string; idleMs?: number } = {}) => store.save({ key, base: 0, idleMs: 0, by: "win", value, ...more });
const files = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));

describe("unsent text on disk", () => {
	it("is readable by the user only, and a page cannot pick another folder", async () => {
		const picture = store.putBlob(key, "picture");
		save({ text: "secret" });
		await Promise.all([store.written(key), store.written(key, picture)]);
		expect(files()).toHaveLength(2);
		if (process.platform !== "win32") {
			for (const file of files()) expect(statSync(file).mode & 0o777).toBe(0o600);
			expect(statSync(join(root, "task-1")).mode & 0o777).toBe(0o700);
		}
		expect(() => store.save({ key: "../data/draft", base: 0, idleMs: 0, by: "win", value: { text: "x" } })).toThrow();
	});

	it("a taken message leaves no words behind, and a save that arrives after it cannot bring them back", async () => {
		const paste = store.putBlob(key, "long paste");
		save({ text: "send me", pastes: [{ blob: paste }] });
		await store.written(key);
		store.take({ key, text: "send me", id: "s1", by: "win", base: 0, pastes: ["long paste"] });
		expect(store.list()).toEqual([]);
		await Promise.all([store.written(key), store.written(key, paste)]);
		expect(files().map((file) => readFileSync(file, "utf8")).join()).not.toMatch(/send me|long paste/);
		save({ text: "send me\n\nand this" }, { sendId: "s1" });
		expect(store.list()[0].value).toEqual({ text: "and this" });
	});

	it("an answered save, and at a quit every save, is on disk for the next dev3", async () => {
		save({ text: "answered" });
		await store.written(key);
		expect(new UnsentTextStore(root).value(key)).toEqual({ text: "answered" });
		// The first is being written as the second comes: the quit must leave the second.
		save({ text: "under way" }, { base: store.list()[0].rev });
		save({ text: "the last words" }, { base: store.list()[0].rev });
		const landed = store.written(key);
		store.flushSync();
		expect(new UnsentTextStore(root).value(key)).toEqual({ text: "the last words" });
		await landed;
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(new UnsentTextStore(root).value(key)).toEqual({ text: "the last words" });
	});

	it("tells the page when it could not write, and then takes the same text again", async () => {
		writeFileSync(join(root, "task-1"), "in the way");
		save({ text: "keep me" });
		await expect(store.written(key)).rejects.toThrow();
		rmSync(join(root, "task-1"));
		expect(save({ text: "keep me" })).toEqual({ rev: expect.any(Number) });
		await store.written(key);
		expect(new UnsentTextStore(root).value(key)).toEqual({ text: "keep me" });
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
