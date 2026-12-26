import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedImage, Task } from "../../shared/types";

const store = vi.hoisted(() => ({ task: {} as Record<string, unknown>, send: vi.fn() }));
vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({
	getProject: vi.fn(async () => ({ id: "p1", path: "/projects/app" })),
	getTask: vi.fn(async () => store.task),
	updateTaskWith: vi.fn(async (_project: unknown, _id: string, mutate: (task: unknown) => { updates: object; result: unknown }) => {
		const { updates, result } = mutate(store.task);
		store.task = { ...store.task, ...updates };
		return { task: store.task, result };
	}),
}));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../scheduled-message-scheduler", () => ({ sendMessageImmediately: store.send }));

import { chatAgentHandle } from "../../shared/agent-handle";
import { harnessConversationKey } from "../../shared/harness-chats";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { isPublicAddress } from "../reply-media-download";
import { clipVersion, imageVersion, keepFinishedReply, keepReplyMedia, replyMediaOf, takeOverReplyMedia } from "../reply-media";
import { prCommentsHandlers } from "../rpc-handlers/pr-comments";
import { saveSharedImage } from "../shared-images";

const png = (tail: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tail]);
const mp4 = (tail: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftypisom${tail}`)]);
const ids = { projectId: "p1", taskId: "t1" };
const task = () => store.task as unknown as Task;
const reply = (...tags: string[]) => `Look:\n\n\`\`\`dev3\n<div class="card">${tags.join("\n")}</div>\n\`\`\`\n\nDone.`;
let worktree: string;

beforeEach(() => {
	worktree = join(mkdtempSync(join(tmpdir(), "reply-media-")), "worktree");
	mkdirSync(worktree);
	writeFileSync(join(worktree, "a.png"), png(1));
	writeFileSync(join(worktree, "b.png"), png(2));
	writeFileSync(join(worktree, "clip.mp4"), mp4("one"));
	store.task = { id: "t1", projectId: "p1", agentId: "builtin-dev3", worktreePath: worktree };
	store.send.mockReset().mockResolvedValue({ status: "delivered", spilledPath: null });
});

describe("a finished reply's files", () => {
	it("are filed once each, quietly, as a copy that outlives the worktree file", async () => {
		const filed = vi.fn();
		const text = reply('<media src="a.png" alt="Before" />', '<media src="clip.mp4" />', '<media src="https://cdn.example.com/x.png" />', '<media src="../secret.png" />');
		keepFinishedReply(ids, text, filed);
		// A later reply shows the same content again, one of them under another name.
		writeFileSync(join(worktree, "again.png"), png(1));
		const { task: after } = await keepReplyMedia(ids, replyMediaOf(reply('<media src="again.png" />', '<media src="clip.mp4" />')), { auto: true, filed });
		expect(filed).toHaveBeenCalledTimes(1);
		expect(after.sharedImages).toHaveLength(1);
		expect(after.sharedVideos).toHaveLength(1);
		expect(after.sharedImages![0]).toMatchObject({ name: "a.png", caption: "Before", conversation: "t1" });
		expect(after.sharedImages![0].isUnread).toBeUndefined();
		rmSync(join(worktree, "a.png"));
		expect(readFileSync(after.sharedImages![0].storedPath)).toEqual(png(1));
	});

	it("takes nothing from a block still being written", () => {
		expect(replyMediaOf('```dev3\n<media src="a.png" />\n')).toEqual([]);
	});
});

describe("opening a file from the chat", () => {
	it("gives the copy of what was on screen after the file changed, and nothing when there is none", async () => {
		const shown = imageVersion(png(1));
		const [first] = (await keepReplyMedia(ids, [{ src: "a.png", version: shown }])).ids;
		writeFileSync(join(worktree, "a.png"), png(9));
		expect((await keepReplyMedia(ids, [{ src: "a.png", version: shown }])).ids).toEqual([first]);
		const clip = await clipVersion(join(worktree, "clip.mp4"));
		writeFileSync(join(worktree, "clip.mp4"), mp4("another take"));
		expect((await keepReplyMedia(ids, [{ src: "clip.mp4", version: clip }, { src: "b.png", version: imageVersion(png(7)) }])).ids).toEqual([null, null]);
	});
});

describe("a picture the chat holds itself", () => {
	it("is stored once under the chat that showed it, and never read again", async () => {
		const read = vi.fn(async () => ({ bytes: png(1) }));
		const image = { of: "question" as const, questionId: "q-1", index: 0 };
		const chat = { projectId: "p1", taskId: harnessConversationKey("t1", "c2") };
		const [first] = (await keepReplyMedia(chat, [{ image, alt: "Wide" }], { read })).ids;
		expect(task().sharedImages).toMatchObject([{ id: first, caption: "Wide", conversation: chat.taskId }]);
		expect((await keepReplyMedia(chat, [{ image }, { src: "a.png" }], { read })).ids).toEqual([first, first]);
		expect(read).toHaveBeenCalledTimes(1);
		// Another chat's question of the same id is another picture.
		const other = await keepReplyMedia(ids, [{ image }], { read: async () => ({ bytes: png(2) }) });
		expect(other.ids).not.toEqual([first]);
		expect(task().sharedImages).toHaveLength(2);
	});
});

describe("dev3 show-image of a file a reply showed", () => {
	it("keeps the record, its comments' target and one file", async () => {
		const { task: before, ids: [id] } = await keepReplyMedia(ids, [{ src: "a.png", alt: "Before" }]);
		const incoming = saveSharedImage({ id: "p1", path: "/projects/app" } as never, join(worktree, "a.png"));
		const { records, replaced } = await takeOverReplyMedia(before, [incoming]);
		expect([...replaced]).toEqual([id]);
		expect(records).toEqual([expect.objectContaining({ id, storedPath: before.sharedImages![0].storedPath, isUnread: true, caption: "Before" })]);
		expect((records[0] as SharedImage).fromReply).toBeUndefined();
		expect(existsSync(incoming.storedPath)).toBe(false);
	});
});

describe("a comment on a chat's picture", () => {
	const chatId = "11111111-1111-4111-8111-111111111111";
	const send = (conversation?: string) => prCommentsHandlers.sendAgentMessageNow({ ...ids, text: "hi", conversation });

	it("goes to the chat that showed it, whichever chat is the main one", async () => {
		setOwnHarnessEnabled(true);
		store.task = { ...store.task, harnessChats: [{ id: chatId }], primaryChatId: chatId };
		await send(harnessConversationKey("t1", chatId));
		expect(store.send.mock.calls[0][2]).toEqual({ kind: "pane", paneId: chatAgentHandle(chatId) });
		await send("t1");
		expect(store.send.mock.calls[1][0]).toMatchObject({ id: "t1", primaryChatId: null });
		// The chat was closed since: the main agent still gets it.
		store.task = { ...task(), harnessChats: [] };
		await send(harnessConversationKey("t1", chatId));
		expect(store.send.mock.calls[2][2]).toBeNull();
		setOwnHarnessEnabled(false);
	});
});

describe("a web file's host", () => {
	it("must resolve to a public address", () => {
		for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.0.10", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "2002:0a00:0001::1"]) expect(isPublicAddress(address), address).toBe(false);
		for (const address of ["93.184.216.34", "2606:2800:220:1::1"]) expect(isPublicAddress(address), address).toBe(true);
	});
});
