import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readHarnessSignIns } from "../accounts";
import { unchangedRead } from "../unchanged-read";

let root = "";
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "unchanged-"));
	// As if every file here had been written long ago: only its stamp can tell a change.
	vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(root, { recursive: true, force: true });
});

it("reads an unchanged file once, and drops a signed-out or switched sign-in at the very next call", () => {
	const file = join(root, "a.json");
	writeFileSync(file, "one");
	const read = vi.fn(() => "one");
	unchangedRead([file], read);
	unchangedRead([file], read);
	expect(read).toHaveBeenCalledTimes(1);

	const auth = join(root, "auth.json");
	const account = "acc";
	const dir = join(root, "accounts");
	renameSync(mkdtempSync(join(root, "d-")), dir);
	renameSync(mkdtempSync(join(root, "d-")), join(dir, account));
	const put = (body: object) => { writeFileSync(auth, JSON.stringify(body)); renameSync(auth, join(dir, account, "auth.json")); };
	const providers = () => readHarnessSignIns(dir, account).map((signIn) => signIn.provider);
	put({ anthropic: { type: "api_key", key: "k" } });
	expect(providers()).toEqual(["anthropic"]);
	put({ mistralai: { type: "api_key", key: "k" } });
	expect(providers()).toEqual(["mistralai"]);
	put({});
	expect(providers()).toEqual([]);
	rmSync(join(dir, account), { recursive: true });
	expect(providers()).toEqual([]);
});

it("never keeps what changed a moment ago: a second write can leave the same stamp", () => {
	vi.useRealTimers();
	const file = join(root, "a.json");
	writeFileSync(file, "one");
	const read = vi.fn(() => "one");
	unchangedRead([file], read);
	unchangedRead([file], read);
	expect(read).toHaveBeenCalledTimes(2);
});
