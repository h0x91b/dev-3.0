import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { chatImageRef, readChatImages, withImageNames } from "../chat-images";

// 1x1 PNGs that differ in their trailing bytes only: the type check reads the signature.
const png = (tail: string) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(tail)]).toString("base64");
const FIRST = png("first one");
const SECOND = png("second one");
const ABANDONED = png("on another branch");

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "chat-images-"));
	const image = (data: string) => ({ type: "image", data, mimeType: "image/png" });
	const user = (id: string, parentId: string | null, content: unknown[]) => ({ type: "message", id, parentId, timestamp: "2026-12-23T00:00:00.000Z", message: { role: "user", content } });
	const lines = [
		{ type: "session", version: 3, id: "chat-1", timestamp: "2026-12-23T00:00:00.000Z", cwd: "/w" },
		user("aaaaaaaa", null, [{ type: "text", text: "two" }, image(FIRST), image(SECOND)]),
		user("bbbbbbbb", "aaaaaaaa", [image(ABANDONED)]),
		user("cccccccc", "aaaaaaaa", [{ type: "text", text: "newest" }]),
	];
	writeFileSync(join(dir, "2026-12-23T00-00-00-000Z_chat-1.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("names every attached image and leaves other messages as they are", () => {
	const plain = { role: "assistant", content: [{ type: "text", text: "hi" }] };
	const [named, same] = withImageNames([{ role: "user", content: [{ type: "text", text: "look" }, { type: "image", data: FIRST, mimeType: "image/png" }] }, plain]);
	expect((named as { content: { text?: string }[] }).content.map((block) => block.text ?? "image")).toEqual(["look", `[chat image ${chatImageRef(FIRST)}]`, "image"]);
	expect(same).toBe(plain);
});

it("finds the named image and no other", async () => {
	expect(await readChatImages(dir, "chat-1", [chatImageRef(SECOND)])).toEqual({ images: [{ data: SECOND, mimeType: "image/png" }] });
});

it("refuses an image of an abandoned branch, of another chat, and a made-up name", async () => {
	expect(await readChatImages(dir, "chat-1", [chatImageRef(ABANDONED)])).toMatchObject({ error: expect.stringContaining("not in this chat") });
	expect(await readChatImages(dir, "chat-2", [chatImageRef(FIRST)])).toMatchObject({ error: expect.stringContaining("not in this chat") });
	expect(await readChatImages(dir, "chat-1", ["/etc/passwd"])).toMatchObject({ error: expect.stringContaining("not a chat image") });
});
