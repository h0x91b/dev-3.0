import { SessionManager } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatImageRef, readChatImages } from "../chat-images";
import { keepImagesBeside, slimStoredSession, MIN_STORED_CHARS, STORED_IMAGES_DIR } from "../stored-images";
import { readHarnessTranscriptFile, readUserMessageImage, textOf } from "../transcript";

let dir = "";
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-stored-images-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A PNG head with 1920x1080 in it, padded: enough for the size readers. */
const png = (fill: number, size = 9_000) => {
	const bytes = Buffer.alloc(size, fill);
	Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(bytes);
	bytes.writeUInt32BE(1920, 16);
	bytes.writeUInt32BE(1080, 20);
	return bytes.toString("base64");
};
const image = (data: string) => ({ type: "image" as const, data, mimeType: "image/png" });
const SESSION = "dev3-images";
const user = (...content: unknown[]) => ({ role: "user", content, timestamp: 1 }) as never;
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const reply = (text: string) => ({ role: "assistant", content: [{ type: "text", text }], api: "x", provider: "p", model: "m", usage, stopReason: "stop", timestamp: 2 }) as never;
const shot = (data: string) => ({ role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "Read image" }, image(data)], isError: false, timestamp: 3 }) as never;

function create() {
	const session = SessionManager.create("/work", dir, { id: SESSION });
	keepImagesBeside(session, dir);
	return session;
}
function reopen() {
	const session = SessionManager.open(SessionManager.findById("/work", SESSION, dir) as string, dir);
	keepImagesBeside(session, dir);
	return session;
}
const files = () => readdirSync(join(dir, STORED_IMAGES_DIR));

describe("a chat's images live beside its session", () => {
	it("keeps the bytes out of the file and gives the model the very same messages after a reopen", () => {
		const [a, b] = [png(1), png(2)];
		const session = create();
		const first = session.appendMessage(user({ type: "text", text: "look" }, image(a)));
		session.appendMessage(reply("ok"));
		session.appendMessage(shot(b));
		session.appendContextEdit(first, { content: [{ type: "text", text: "folded" }, image(a)] });
		const before = JSON.stringify(session.buildSessionContext());

		const stored = readFileSync(session.getSessionFile() as string, "utf8");
		expect(stored).not.toContain(a.slice(100, 400));
		expect(stored).not.toContain(b.slice(100, 400));
		expect(files()).toHaveLength(2);
		const again = reopen();
		expect(JSON.stringify(again.buildSessionContext())).toBe(before);
		again.appendMessage(user({ type: "text", text: "more" }));
		expect(JSON.stringify(reopen().buildSessionContext())).toBe(JSON.stringify(again.buildSessionContext()));
	});

	it("still opens a session that holds its images inline, without rewriting it", () => {
		const session = SessionManager.create("/work", dir, { id: SESSION });
		session.appendMessage(user(image(png(1))));
		session.appendMessage(reply("ok"));
		const before = readFileSync(session.getSessionFile() as string, "utf8");
		expect(JSON.stringify(reopen().buildSessionContext())).toBe(JSON.stringify(session.buildSessionContext()));
		expect(readFileSync(session.getSessionFile() as string, "utf8")).toBe(before);
	});

	it("leaves small images and base64 that would not read back the same in the line", () => {
		const session = create();
		session.appendMessage(user(image(png(1, 60)), image(`${"A".repeat(MIN_STORED_CHARS + 1)}`)));
		expect(readdirSync(dir)).not.toContain(STORED_IMAGES_DIR);
		expect(readFileSync(session.getSessionFile() as string, "utf8")).toContain("A".repeat(MIN_STORED_CHARS));
	});

	it("reads a lost file as the sentence in its place, never as a broken image", () => {
		const session = create();
		session.appendMessage(user({ type: "text", text: "look" }, image(png(1))));
		session.appendMessage(reply("ok"));
		rmSync(join(dir, STORED_IMAGES_DIR), { recursive: true });
		const [message] = reopen().buildSessionContext().messages as { content: { type: string }[] }[];
		expect(message.content.map((block) => block.type)).toEqual(["text", "text"]);
	});

	it("takes no path from a name that is not a hash", () => {
		const session = create();
		session.appendMessage(user({ type: "text", text: "look" }, image(png(1))));
		const file = session.getSessionFile() as string;
		writeFileSync(join(dir, "secret"), "secret");
		writeFileSync(file, readFileSync(file, "utf8").replace(/"file":"[0-9a-f]{64}"/, '"file":"../secret"'));
		const [message] = reopen().buildSessionContext().messages as { content: { type: string }[] }[];
		expect(message.content.map((block) => block.type)).toEqual(["text", "text"]);
	});

	it("shows the image, its size and its bytes to the chat, and no stand-in sentence", async () => {
		const data = png(1);
		const session = create();
		const id = session.appendMessage(user({ type: "text", text: "look" }, image(data)));
		session.appendMessage(reply("ok"));
		const { messages } = await readHarnessTranscriptFile(session.getSessionFile() as string);
		expect(messages[0]).toMatchObject({ role: "user", images: [{ index: 0, mimeType: "image/png", bytes: 9_000, width: 1920, height: 1080 }] });
		expect(JSON.stringify(messages)).not.toContain("An image is here");
		expect(await readUserMessageImage(dir, SESSION, id, 0)).toBe(`data:image/png;base64,${data}`);
		expect(await readChatImages(dir, SESSION, [chatImageRef(data)])).toEqual({ images: [{ data, mimeType: "image/png" }] });
		const stored = JSON.parse(readFileSync(session.getSessionFile() as string, "utf8").split("\n")[1]);
		expect(textOf(stored.message.content)).toBe("look");
	});

	describe("a chat an older dev3 stored", () => {
		const older = () => {
			const session = SessionManager.create("/work", dir, { id: SESSION });
			const first = session.appendMessage(user({ type: "text", text: "look" }, image(png(1))));
			session.appendMessage(reply('a reply that quotes "type":"image"'));
			session.appendMessage(shot(png(2)));
			session.appendContextEdit(first, { content: [{ type: "text", text: "folded" }, image(png(1))] });
			return session;
		};
		const folder = () => readdirSync(dir).sort();

		it("moves its images out once, keeps every other line's bytes, and gives the model the same messages", async () => {
			const session = older();
			const file = session.getSessionFile() as string;
			writeFileSync(file, `${readFileSync(file, "utf8")}{"torn":\n`);
			const [before, lines] = [JSON.stringify(session.buildSessionContext()), readFileSync(file, "utf8").split("\n")];

			expect(await slimStoredSession(reopen(), dir)).toBe(true);
			const after = readFileSync(file, "utf8").split("\n");
			expect(after).toHaveLength(lines.length);
			expect(after.filter((line, index) => line !== lines[index])).toHaveLength(3);
			expect(after.join("\n").length).toBeLessThan(5_000);
			expect(files()).toHaveLength(2);
			const again = reopen();
			expect(JSON.stringify(again.buildSessionContext())).toBe(before);
			expect(await slimStoredSession(again, dir)).toBe(false);
			expect(folder()).toEqual([file.slice(dir.length + 1), STORED_IMAGES_DIR].sort());
		});

		it("drops the copy of its edits a context edit's result kept, old and new, and nothing else of it", async () => {
			const edited = (toolCallId: string) => ({ role: "toolResult", toolCallId, toolName: "context_edit", content: [{ type: "text", text: "Edited" }], details: { freedTokens: 5, drafts: [{ type: "context_edit", targetId: "a", replacement: null }] }, isError: false, timestamp: 3 }) as never;
			const session = older();
			session.appendMessage(edited("c2"));
			const opened = reopen();
			expect(await slimStoredSession(opened, dir)).toBe(true);
			opened.appendMessage(edited("c3"));
			const again = reopen();
			const results = again.getEntries().flatMap((entry) => (entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "context_edit" ? [entry.message] : []));
			expect(results.map(({ toolCallId, details }) => [toolCallId, details])).toEqual(["c2", "c3"].map((id) => [id, { freedTokens: 5, drafts: [] }]));
			expect(await slimStoredSession(again, dir)).toBe(false);
		});

		it("appends to the new file after the move", async () => {
			older();
			const session = reopen();
			await slimStoredSession(session, dir);
			session.appendMessage(user(image(png(3))));
			expect(JSON.stringify(reopen().buildSessionContext())).toBe(JSON.stringify(session.buildSessionContext()));
			expect(files()).toHaveLength(3);
		});

		it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("keeps the old file whole when the images cannot be written", async () => {
			const session = older();
			const before = readFileSync(session.getSessionFile() as string, "utf8");
			const opened = reopen();
			chmodSync(dir, 0o500);
			try {
				expect(await slimStoredSession(opened, dir)).toBe(false);
			} finally {
				chmodSync(dir, 0o700);
			}
			expect(readFileSync(session.getSessionFile() as string, "utf8")).toBe(before);
			expect(folder()).toHaveLength(1);
		});
	});
});
