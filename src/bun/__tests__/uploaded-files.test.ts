import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { home } = vi.hoisted(() => ({ home: { path: "" } }));
vi.mock("../paths", () => ({ get DEV3_HOME() { return home.path; } }));
vi.mock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock("../data", () => ({ getProject: async () => ({ id: "p1", path: "/a/b" }), loadProjects: async () => [{ id: "p0", path: "/never/used" }, { id: "p1", path: "/a/b" }] }));

import { removeBrokenUploads, saveUploadStream } from "../uploaded-files";

async function* chunks(...parts: Array<string | Uint8Array | Error>): AsyncGenerator<Uint8Array> {
	for (const part of parts) {
		if (part instanceof Error) throw part;
		yield typeof part === "string" ? new TextEncoder().encode(part) : part;
	}
}

const uploads = () => readdirSync(join(home.path, "worktrees", "a-b", "uploads"));

beforeEach(() => { home.path = mkdtempSync(join(tmpdir(), "dev3-uploads-")); });
afterEach(() => { rmSync(home.path, { recursive: true, force: true }); });

describe("saveUploadStream", () => {
	it("writes the chunks in order under the file's own name", async () => {
		const saved = await saveUploadStream("p1", chunks("one ", "two"), { filename: "../../notes.txt" });
		expect(readFileSync(saved!.path, "utf8")).toBe("one two");
		expect(uploads()).toEqual([expect.stringMatching(/^upload-\d+-[0-9a-f]{4}-notes\.txt$/)]);
	});

	it("leaves nothing behind when the connection breaks", async () => {
		await expect(saveUploadStream("p1", chunks("half", new Error("The connection was closed.")), { filename: "a.bin" })).rejects.toThrow("closed");
		expect(uploads()).toEqual([]);
	});

	it("stops at the limit even when the page did not state a size, and leaves nothing", async () => {
		let sent = 0;
		async function* endless() { while (true) { sent += 1; yield new Uint8Array(4); } }
		await expect(saveUploadStream("p1", endless(), { filename: "a.bin" }, 10)).rejects.toThrow("max 100 MB");
		expect(sent).toBe(3);
		expect(uploads()).toEqual([]);
	});

	it("keeps no file for an empty upload", async () => {
		expect(await saveUploadStream("p1", chunks(), { filename: "a.bin" })).toBeNull();
		expect(uploads()).toEqual([]);
	});
});

describe("removeBrokenUploads", () => {
	it("removes only our own unfinished files that nobody wrote to for a day", async () => {
		const dir = join(home.path, "worktrees", "a-b", "uploads");
		mkdirSync(dir, { recursive: true });
		const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
		const put = (name: string, at = old) => { writeFileSync(join(dir, name), "x"); utimesSync(join(dir, name), at, at); };
		const broken = [".upload-1798193961135-08ff-my file.bin.part", ".upload-1798193961135-08ff.png.part"];
		const kept = ["upload-1798193961135-08ff-mine.part", ".upload-notes.part", ".other.part"];
		broken.forEach((name) => put(name));
		kept.forEach((name) => put(name));
		mkdirSync(join(dir, ".upload-1798193961135-08ff-folder.part"));
		symlinkSync(join(dir, kept[0]!), join(dir, ".upload-1798193961135-08ff-link.part"));

		// Two days on, so that the folder and the link are old enough too.
		await removeBrokenUploads(Date.now() + 48 * 60 * 60 * 1000);
		expect(uploads().sort()).toEqual([...kept, ".upload-1798193961135-08ff-folder.part", ".upload-1798193961135-08ff-link.part"].sort());
	});

	it("leaves an upload that may still be running", async () => {
		const dir = join(home.path, "worktrees", "a-b", "uploads");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, ".upload-1798193961135-08ff-a.bin.part"), "x");
		await removeBrokenUploads();
		expect(uploads()).toHaveLength(1);
	});
});
