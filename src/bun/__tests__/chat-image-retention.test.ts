import { SessionManager } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { chatImagesRemoveAt } from "../../shared/chat-image-retention";
import type { Project, Task } from "../../shared/types";
import { type ChatImageRetentionDeps, runChatImageRetention } from "../chat-image-retention";
import { chatImageRef, readChatImages, removedChatImage, withImageNames } from "../harness/chat-images";
import { foldedContent, readBlock, userBlocks } from "../harness/context-fold";
import { ImageGenService } from "../harness/image-gen-service";
import type { LedgerRecord } from "../harness/ledger";
import { acquireRunLock, markDev3HostThread } from "../harness/lock";
import { pictureChanged, readQuestionPicture } from "../harness/question-pictures";
import { recordRemovedImages, REMOVED_IMAGES_FILE } from "../harness/removed-images";
import { inlineImagesIn, keepImagesBeside, slimStoredSession } from "../harness/stored-images";
import { readUserMessageImage } from "../harness/transcript";
import { claimRetentionStart, cleanChatImages, type WorktreeCleanupState } from "../worktree-cleanup-scheduler";

const DAY = 24 * 60 * 60 * 1000;
const CLOSED = Date.parse("2026-11-01T00:00:00.000Z");
const START = CLOSED - 100 * DAY;
const DUE = CLOSED + 30 * DAY;
const ID = "11111111-1111-4111-8111-111111111111";
const project = { id: "p", name: "p", path: "/p" } as Project;
const closed = (over: Partial<Task> = {}) => ({ id: ID, status: "completed", movedAt: new Date(CLOSED).toISOString(), description: "", ...over }) as Task;

beforeAll(() => markDev3HostThread());

let root = "";
let dir = "";
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-chat-images-"));
	dir = join(root, "harness", ID);
	mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const png = (fill: number) => {
	const bytes = Buffer.alloc(9_000, fill);
	Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(bytes);
	bytes.writeUInt32BE(1920, 16);
	bytes.writeUInt32BE(1080, 20);
	return bytes.toString("base64");
};
const image = (data: string) => ({ type: "image" as const, data, mimeType: "image/png" });
const text = (value: string) => ({ type: "text" as const, text: value });
const user = (...content: unknown[]) => ({ role: "user", content, timestamp: 1 }) as never;
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const reply = () => ({ role: "assistant", content: [text("ok")], api: "x", provider: "p", model: "m", usage, stopReason: "stop", timestamp: 2 }) as never;
const shot = (data: string) => ({ role: "toolResult", toolCallId: "c1", toolName: "read", content: [text("Read image"), image(data)], isError: false, timestamp: 3 }) as never;

/** A chat with an attached picture and a tool's, in files of their own or, as an older dev3 left them, in its session. */
function chat(at = dir, { inline = false, session = "s" } = {}) {
	mkdirSync(at, { recursive: true });
	const manager = SessionManager.create("/work", at, { id: session });
	if (!inline) keepImagesBeside(manager, at);
	const entry = manager.appendMessage(user(text("look"), image(png(1)), text("```\nfenced\n```")));
	manager.appendMessage(reply());
	manager.appendMessage(shot(png(2)));
	return { entry, file: manager.getSessionFile() as string };
}
function open(at = dir, session = "s") {
	const manager = SessionManager.open(SessionManager.findById("/work", session, at) as string, at);
	keepImagesBeside(manager, at);
	return manager;
}
type Content = { type: string; text?: string }[];
const contentOf = (manager: ReturnType<typeof open>, index = 0) => (manager.buildSessionContext().messages[index] as { content: Content }).content;
const pictures = (at = dir) => (existsSync(join(at, "images")) ? readdirSync(join(at, "images")).filter((name) => name !== REMOVED_IMAGES_FILE) : []);

function run(tasks: Task[], over: Partial<ChatImageRetentionDeps> & { at?: number; locked?: Task } = {}) {
	const { at = DUE, locked, ...deps } = over;
	return runChatImageRetention({
		loadProjects: async () => [project],
		loadTasks: async () => tasks,
		updateTaskWith: async (_project, id, mutator) => {
			const task = locked ?? (tasks.find((each) => each.id === id) as Task);
			const { updates, result } = mutator(task);
			expect(updates).toEqual({});
			return { task, result };
		},
		taskDir: (_project, id) => join(root, "harness", id),
		now: () => at,
		startedAt: START,
		freeBytes: async () => Number.MAX_SAFE_INTEGER,
		...deps,
	});
}

describe("when a chat's images go", () => {
	it("is 30 days after the task closed, whatever way it closed", () => {
		expect(chatImagesRemoveAt(closed(), START)).toBe(DUE);
		expect(chatImagesRemoveAt(closed({ status: "cancelled" }), START)).toBe(DUE);
	});

	it("is never for an open or hibernated task, or one whose close nobody dated", () => {
		expect(chatImagesRemoveAt(closed({ status: "in-progress", hibernated: true } as Partial<Task>), START)).toBeNull();
		expect(chatImagesRemoveAt(closed({ movedAt: undefined, updatedAt: undefined } as never), START)).toBeNull();
	});

	it("gives a task closed before the first run at least a week from it", () => {
		expect(chatImagesRemoveAt(closed(), CLOSED + 100 * DAY)).toBe(CLOSED + 107 * DAY);
		expect(chatImagesRemoveAt(closed(), CLOSED + 5 * DAY)).toBe(DUE);
	});
});

describe("the daily pass", () => {
	it("removes the pictures of the chat, its further chats and their subagents, and touches no text", async () => {
		const homes = [dir, join(dir, "subagents"), join(dir, "chats", "c1"), join(dir, "chats", "c1", "subagents")];
		const sessions = homes.map((home) => chat(home).file);
		mkdirSync(join(dir, "question-pictures"));
		writeFileSync(join(dir, "question-pictures", "q-1a2b3c4d-1"), "picture");
		writeFileSync(join(dir, "runs.jsonl"), "{}\n");
		const before = sessions.map((file) => readFileSync(file, "utf8"));

		expect(await run([closed()], { at: DUE - 1 })).toMatchObject({ removed: 0 });
		expect(await run([closed()])).toMatchObject({ removed: 9, freedBytes: 8 * 9_000 + 7, failed: 0, skipped: 0 });
		expect(homes.flatMap((home) => pictures(home))).toEqual([]);
		expect(readdirSync(join(dir, "question-pictures"))).toEqual([REMOVED_IMAGES_FILE]);
		expect(sessions.map((file) => readFileSync(file, "utf8"))).toEqual(before);
		expect(readdirSync(dir)).toContain("runs.jsonl");
		expect(readdirSync(dir).some((name) => name.startsWith("run.lock"))).toBe(false);
		expect(await run([closed()])).toMatchObject({ removed: 0 });
	});

	it("keeps everything of a task that was reopened after the list was read", async () => {
		chat();
		expect(await run([closed()], { locked: closed({ status: "in-progress" }) })).toMatchObject({ removed: 0 });
		expect(pictures()).toHaveLength(2);
	});

	it("leaves a chat alone while a turn holds it", async () => {
		chat();
		const held = acquireRunLock(dir, "turn");
		expect(await run([closed()])).toMatchObject({ removed: 0, skipped: 1 });
		if (held.ok) held.lock.release();
		expect(pictures()).toHaveLength(2);
	});

	it("keeps a file another task names", async () => {
		chat();
		const [kept] = pictures();
		const other = closed({ id: "22222222-2222-4222-8222-222222222222", status: "todo", description: `see ${join(dir, "images", kept)}` });
		await run([closed(), other]);
		expect(pictures()).toEqual([kept]);
	});

	it.skipIf(process.platform === "win32")("follows no link, of a file or of a folder", async () => {
		const outside = join(root, "outside");
		mkdirSync(outside);
		const name = "a".repeat(64);
		writeFileSync(join(outside, name), "mine");
		mkdirSync(join(dir, "images"));
		symlinkSync(join(outside, name), join(dir, "images", name));
		mkdirSync(join(dir, "subagents"));
		symlinkSync(outside, join(dir, "subagents", "images"));
		symlinkSync(outside, join(dir, "question-pictures"));
		expect(await run([closed()])).toMatchObject({ removed: 0 });
		expect(readdirSync(outside)).toEqual([name]);

		const real = join(root, "real");
		rmSync(dir, { recursive: true });
		chat(real);
		symlinkSync(real, dir);
		expect(await run([closed()])).toMatchObject({ removed: 0 });
		expect(pictures(real)).toHaveLength(2);
	});

	it("takes files it does not know for somebody else's", async () => {
		chat();
		writeFileSync(join(dir, "images", "notes.txt"), "x");
		await run([closed()]);
		expect(pictures()).toEqual(["notes.txt"]);
	});

	it("leaves a readable chat when it dies between the list and the files, and finishes the next day", async () => {
		chat();
		const cut = () => {
			throw new Error("killed");
		};
		expect(await run([closed()], { unlink: cut })).toMatchObject({ removed: 0, failed: 2 });
		expect(contentOf(open()).map((block) => block.type)).toEqual(["text", "image", "text"]);
		expect(await run([closed()])).toMatchObject({ removed: 2, failed: 0 });
	});

	it("removes nothing it could not write down first", async () => {
		chat();
		mkdirSync(join(dir, "images", REMOVED_IMAGES_FILE));
		expect(await run([closed()])).toMatchObject({ removed: 0, failed: 2 });
		expect(pictures()).toHaveLength(2);
	});
});

describe("a session that still holds its images inside", () => {
	it("is rewritten once with every other line byte for byte, and its images go in the same run", async () => {
		const { file } = chat(dir, { inline: true });
		writeFileSync(`${file}.tmp-old`, "a copy a crash left");
		const before = readFileSync(file, "utf8").split("\n");
		expect(await run([closed()])).toMatchObject({ converted: 1, removed: 2, failed: 0 });
		const after = readFileSync(file, "utf8").split("\n");
		expect(after.filter((line, index) => line !== before[index])).toHaveLength(2);
		expect(after).toHaveLength(before.length);
		expect(pictures()).toEqual([]);
		expect(readdirSync(dir).filter((name) => name.includes(".tmp-"))).toEqual([]);
		expect(contentOf(open())[1].text).toContain("30 days after this task was closed");
	});

	it("goes one a run", async () => {
		const files = [chat(dir, { inline: true }).file, chat(join(dir, "subagents"), { inline: true }).file];
		const inside = () => files.filter((file) => inlineImagesIn(readFileSync(file)).count > 0).length;
		await run([closed()]);
		expect(inside()).toBe(1);
		await run([closed()]);
		expect(inside()).toBe(0);
	});

	it("stays as it is without room for a copy, before it is due, or once the task is open again", async () => {
		const { file } = chat(dir, { inline: true });
		const before = readFileSync(file, "utf8");
		expect(await run([closed()], { freeBytes: async () => 2 * before.length - 1 })).toMatchObject({ converted: 0, failed: 0 });
		await run([closed()], { at: DUE - 1 });
		await run([closed()], { locked: closed({ status: "in-progress" }) });
		expect(readFileSync(file, "utf8")).toBe(before);
	});
});

describe("a task reopened after its images went", () => {
	it("gives the model a sentence with the size and the day, and the picture's name before the user's own", async () => {
		chat();
		await run([closed()]);
		const session = open();
		const sentence = "[An image was here (image/png, 1920x1080, 9 KB). dev3 removed it 30 days after this task was closed, to free disk space. It cannot be shown again.]";
		expect(contentOf(session)[1]).toMatchObject({ type: "text", text: sentence });
		expect(contentOf(session, 2)[1]).toMatchObject({ type: "text", text: sentence });
		expect((withImageNames(session.buildSessionContext().messages)[0] as unknown as { content: Content }).content[1].text).toBe(`[chat image ${chatImageRef(png(1))}]`);
	});

	it("goes on: new messages are stored, and a later removal keeps the older one's day", async () => {
		chat();
		await run([closed()]);
		const session = open();
		session.appendMessage(user(image(png(3))));
		const again = closed({ movedAt: new Date(CLOSED + 50 * DAY).toISOString() });
		await run([again], { at: CLOSED + 95 * DAY });
		expect(contentOf(open())[1].text).toContain("30 days after");
		expect(contentOf(open(), 3)[0].text).toContain("45 days after");
	});

	it("shows the picture again when the user attaches the same one", async () => {
		chat();
		await run([closed()]);
		open().appendMessage(user(image(png(1))));
		expect(contentOf(open())[1].type).toBe("image");
	});

	it("keeps a removed picture's place in the file when another image of its message moves out", async () => {
		const { file } = chat();
		await run([closed()]);
		const lines = readFileSync(file, "utf8").split("\n");
		const entry = JSON.parse(lines[1]);
		entry.message.content.push(image(png(4)));
		writeFileSync(file, [lines[0], JSON.stringify(entry), ...lines.slice(2)].join("\n"));
		expect(await slimStoredSession(open(), dir)).toBe(true);
		expect(contentOf(open()).map((block) => block.type)).toEqual(["text", "text", "text", "image"]);
		expect(await readUserMessageImage(dir, "s", entry.id, 0)).toEqual({ removed: true });
	});

	it("says a picture is removed to the chat, and only then", async () => {
		const { entry } = chat();
		expect(await readUserMessageImage(dir, "s", entry, 0)).toBe(`data:image/png;base64,${png(1)}`);
		await run([closed()]);
		expect(await readUserMessageImage(dir, "s", entry, 0)).toEqual({ removed: true });
		rmSync(join(dir, "images", REMOVED_IMAGES_FILE));
		expect(await readUserMessageImage(dir, "s", entry, 0)).toBeNull();
		expect(contentOf(open())[1].text).toBe("[An image was here (image/png, 1920x1080, 9 KB). Its file is gone.]");
	});

	it("answers a reference by name with the same plain words, for a subagent and for an edit", async () => {
		chat();
		const ref = chatImageRef(png(1));
		await run([closed()]);
		const why = `the image ${ref} is gone: dev3 removed it 30 days after this task was closed, to free disk space. It cannot be used again; ask the user for it if you need it`;
		expect(await readChatImages(dir, "s", [ref])).toEqual({ error: why });
		expect(await readChatImages(dir, "s", ["img-000000000000"])).toEqual({ error: "img-000000000000 is not in this chat" });
		expect(removedChatImage(dir, ref)).toBe(why);

		const account = { id: "a", label: "a" } as never;
		const service = new ImageGenService({ baseUrl: "http://127.0.0.1:1", dev3Home: root, setting: async () => undefined, changeSetting: async () => {}, accounts: async () => [account], signIn: async () => null });
		const answer = await service.host({ projectId: "p", taskId: ID }).call({ runId: "r", worktreePath: root, dir, attachments: [] }, { toolCallId: "c", prompt: "edit it", images: [ref] }, new AbortController().signal);
		expect(answer).toMatchObject({ text: `No image: ${why}`, result: { state: "failed", sent: false } });
	});

	it("keeps the agent's folds: a folded picture reads as removed, and later blocks keep their numbers", async () => {
		chat();
		const content = contentOf(open());
		const [picture, fenced] = userBlocks(content);
		const fold = { kind: "block" as const, target: "u", block: picture, summary: "a chart", freedTokens: 1 };
		await run([closed()]);
		const after = contentOf(open());
		expect(userBlocks(after)).toEqual([picture, fenced]);
		expect(foldedContent("u", after, [fold])).toEqual(foldedContent("u", content, [fold]));
		expect(readBlock(after, picture)).toEqual({ kind: "refused", text: after[1].text });
		expect(readBlock(after, fenced)).toEqual(readBlock(content, fenced));
	});

	it("answers for a question's pictures too", async () => {
		mkdirSync(join(dir, "question-pictures"));
		writeFileSync(join(dir, "question-pictures", "q-1a2b3c4d-1"), Buffer.from(png(5), "base64"));
		const records = [{ type: "question-asked", at: "", id: "q-1a2b3c4d", toolCallId: "t", question: "?", options: ["a"], pictures: [{ path: "a.png", file: "/gone/a.png", sha256: "x" }] }] as unknown as LedgerRecord[];
		expect(await readQuestionPicture(dir, records, "q-1a2b3c4d", 0)).toContain("data:image/png");
		await run([closed()]);
		expect(await readQuestionPicture(dir, records, "q-1a2b3c4d", 0)).toEqual({ removed: true });
		expect(pictureChanged(dir, records, "q-1a2b3c4d", 0)).toEqual({ path: "a.png", changed: "gone, dev3 removed it 30 days after this task was closed, to free disk space" });
	});

	it("still says so after the conversation was copied or moved to another folder", async () => {
		const { entry } = chat();
		await run([closed()]);
		const copy = join(root, "copy");
		cpSync(dir, copy, { recursive: true });
		expect(contentOf(open(copy))[1].text).toContain("30 days after");
		const moved = join(root, "moved");
		renameSync(dir, moved);
		expect(await readUserMessageImage(moved, "s", entry, 0)).toEqual({ removed: true });
	});

	it("reads a damaged list as no list", async () => {
		chat();
		await run([closed()]);
		writeFileSync(join(dir, "images", REMOVED_IMAGES_FILE), "{");
		expect(contentOf(open())[1].text).toContain("Its file is gone");
		recordRemovedImages(join(dir, "images"), new Map([["x", { at: "now", days: 1 }]]));
		expect(contentOf(open())[1].type).toBe("text");
	});
});

describe("the totals doctor shows", () => {
	it("start the clock once, apart from the media's, and add up over the runs", async () => {
		let state: WorktreeCleanupState = { retentionStartedAt: new Date(START).toISOString() };
		const store = { now: () => DUE, withState: async <T,>(fn: (current: WorktreeCleanupState) => { next?: WorktreeCleanupState; result: T }) => {
			const { next, result } = fn(state);
			state = next ?? state;
			return result;
		} };
		const starts: number[] = [];
		const depsFor = async (startedAt: number): Promise<ChatImageRetentionDeps> => {
			starts.push(startedAt);
			const task = closed();
			return { loadProjects: async () => [project], loadTasks: async () => [task], updateTaskWith: async (_p, _id, mutator) => ({ task, result: mutator(task).result }), taskDir: () => dir, now: () => DUE, startedAt: START };
		};
		chat();
		await cleanChatImages(store, depsFor);
		open().appendMessage(user(image(png(6))));
		await cleanChatImages(store, depsFor);
		expect(state.chatImagesRemoved).toEqual({ files: 3, bytes: 27_000 });
		expect(starts).toEqual([DUE, DUE]);
		expect(await claimRetentionStart(store)).toBe(START);
	});
});
