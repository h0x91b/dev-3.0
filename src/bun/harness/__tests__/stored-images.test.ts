import { SessionManager } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keepImagesBeside, slimStoredSession, STORED_IMAGES_DIR } from "../stored-images";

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

	it("takes no path from a name that is not a hash", () => {
		const session = create();
		session.appendMessage(user({ type: "text", text: "look" }, image(png(1))));
		const file = session.getSessionFile() as string;
		writeFileSync(join(dir, "secret"), "secret");
		writeFileSync(file, readFileSync(file, "utf8").replace(/"file":"[0-9a-f]{64}"/, '"file":"../secret"'));
		const [message] = reopen().buildSessionContext().messages as { content: { type: string }[] }[];
		expect(message.content.map((block) => block.type)).toEqual(["text", "text"]);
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
	});
});
