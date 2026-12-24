import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));

import * as data from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { bundledVersionOf, harnessConversationHandlers } from "../rpc-handlers/harness-conversation";
import { HarnessConversations } from "../harness/conversation";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
let worktree: string;

beforeEach(() => {
	const scratch = mkdtempSync(join(tmpdir(), "harness-image-rpc-"));
	worktree = join(scratch, "worktree");
	mkdirSync(worktree);
	writeFileSync(join(worktree, "shot.png"), PNG);
	writeFileSync(join(scratch, "secret.txt"), "TOP-SECRET");
	symlinkSync(join(scratch, "secret.txt"), join(worktree, "secret.png"));
	vi.mocked(data.getProject).mockResolvedValue({ id: "p1", path: "/projects/app" } as never);
	vi.mocked(data.getTask).mockResolvedValue({ id: "t1", agentId: "builtin-dev3", worktreePath: worktree } as never);
	setOwnHarnessEnabled(true);
});

afterEach(() => setOwnHarnessEnabled(false));

describe("readHarnessImage", () => {
	const read = (src: string) => harnessConversationHandlers.readHarnessImage({ projectId: "p1", taskId: "t1", src });

	it("reads from the task's own worktree and refuses a symlink out of it (review 2572 B1)", async () => {
		expect(await read("shot.png")).toEqual({ dataUrl: `data:image/png;base64,${PNG.toString("base64")}` });
		expect(await read("secret.png")).toEqual({ dataUrl: null });
	});

	it("reads nothing while the setting is off, for a task with no worktree, or for a terminal task", async () => {
		setOwnHarnessEnabled(false);
		expect(await read("shot.png")).toEqual({ dataUrl: null });
		setOwnHarnessEnabled(true);
		vi.mocked(data.getTask).mockResolvedValueOnce({ id: "t1", agentId: "builtin-dev3", worktreePath: null } as never);
		expect(await read("shot.png")).toEqual({ dataUrl: null });
		vi.mocked(data.getTask).mockResolvedValueOnce({ id: "t1", worktreePath: worktree } as never);
		await expect(read("shot.png")).rejects.toThrow(/Only a harness task/);
	});
});

describe("getHarnessMediaUrl", () => {
	const url = (src: unknown) => harnessConversationHandlers.getHarnessMediaUrl({ projectId: "p1", taskId: "t1", src } as never);

	it("mints a link that names no file, only for a player's file in the task's own worktree", async () => {
		writeFileSync(join(worktree, "tone.mp3"), "ID3 tone");
		writeFileSync(join(worktree, "..", "other.mp3"), "ID3 other task");
		symlinkSync(join(worktree, "..", "other.mp3"), join(worktree, "leak.mp3"));
		const link = await url("tone.mp3");
		expect(link?.url.endsWith(link.path)).toBe(true);
		expect(link?.url).not.toContain(worktree);
		for (const src of ["leak.mp3", "../other.mp3", "shot.png", "secret.png", 7]) expect(await url(src)).toBeNull();
	});

	it("mints nothing while the setting is off, and refuses a terminal task", async () => {
		writeFileSync(join(worktree, "tone.mp3"), "ID3 tone");
		vi.mocked(data.getTask).mockResolvedValueOnce({ id: "t1", worktreePath: worktree } as never);
		await expect(url("tone.mp3")).rejects.toThrow(/Only a harness task/);
		setOwnHarnessEnabled(false);
		expect(await url("tone.mp3")).toBeNull();
	});
});

describe("answerHarnessQuestion", () => {
	it("passes on picks, an option with a remark, or the user's words, and refuses an answer with none of them", async () => {
		const answer = vi.spyOn(HarnessConversations.prototype, "answer").mockResolvedValue({ answered: true });
		const send = (params: Record<string, unknown>) => harnessConversationHandlers.answerHarnessQuestion({ projectId: "p1", taskId: "t1", questionId: "q-1", ...params } as never);
		await send({ picks: [{ options: [0] }] });
		await send({ option: 1, text: "larger" });
		await send({ option: 1 });
		await send({ text: "neither" });
		expect(answer.mock.calls.map((call) => call[3])).toEqual([{ picks: [{ options: [0] }] }, { option: 1, text: "larger" }, { option: 1 }, { text: "neither" }]);
		await expect(send({ option: "1" })).rejects.toThrow(/names the question/);
		answer.mockRestore();
	});
});

describe("decideHarnessApproval", () => {
	it("runs only on a literal true, and decides nothing without a binding (review 2577 N6, W4)", async () => {
		const decide = vi.spyOn(HarnessConversations.prototype, "decide").mockResolvedValue({ decided: true });
		const binding = { parkedAt: "2026-12-12T00:00:00.000Z", argsHashes: ["h1"] };
		const ask = (params: Record<string, unknown>) => harnessConversationHandlers.decideHarnessApproval({ projectId: "p1", taskId: "t1", ...binding, run: false, ...params } as never);
		await ask({ run: "yes" });
		await ask({ run: 1 });
		await ask({ run: true });
		expect(decide.mock.calls.map((call) => call[3])).toEqual([false, false, true]);
		expect(decide.mock.calls[2][2]).toEqual(binding);
		expect(await ask({ argsHashes: [] })).toEqual({ decided: false });
		expect(await ask({ parkedAt: undefined })).toEqual({ decided: false });
		expect(decide).toHaveBeenCalledTimes(3);
		decide.mockRestore();
	});
});

describe("getHarnessHistoryPage", () => {
	const ask = (params: Record<string, unknown>) => harnessConversationHandlers.getHarnessHistoryPage({ projectId: "p1", taskId: "t1", sessionId: "s", limit: 20, ...params } as never);

	it("reads only from a named place, and never more than a window holds", async () => {
		const page = { status: "ok" as const, messages: [], hasOlder: false, hasNewer: false, runs: { starts: {}, stats: {} } };
		const read = vi.spyOn(HarnessConversations.prototype, "history").mockResolvedValue(page);
		for (const bad of [{ anchor: null }, { anchor: { before: 7 } }, { anchor: {} }, { anchor: { before: "m" }, sessionId: 1 }]) expect(await ask(bad)).toEqual({ status: "gone" });
		expect(read).not.toHaveBeenCalled();
		await ask({ anchor: { before: "m1", extra: true }, limit: 1e9 });
		await ask({ anchor: { around: "m1" }, limit: -5 });
		expect(read.mock.calls.map((call) => call.slice(2))).toEqual([["s", { before: "m1" }, 200], ["s", { around: "m1" }, 20]]);
		read.mockRestore();
	});
});

describe("getHarnessSubagentTranscript (review 2676 W3)", () => {
	const ask = (subagentId: unknown) => harnessConversationHandlers.getHarnessSubagentTranscript({ projectId: "p1", taskId: "t1", subagentId } as never);

	it("passes on only a plain id of at most 200 characters, with the task it was asked for", async () => {
		const read = vi.spyOn(HarnessConversations.prototype, "subagentTranscript").mockResolvedValue({ messages: [], truncated: false });
		for (const bad of [undefined, 7, { id: "x" }, "", "x".repeat(201)]) expect(await ask(bad)).toBeNull();
		expect(read).not.toHaveBeenCalled();
		expect(await ask("run-1:sub:1")).toEqual({ messages: [], truncated: false });
		expect(await ask("x".repeat(200))).toEqual({ messages: [], truncated: false });
		expect(read.mock.calls.map((call) => [(call[1] as { id: string }).id, call[2]])).toEqual([
			["t1", "run-1:sub:1"],
			["t1", "x".repeat(200)],
		]);
		read.mockRestore();
	});

	it("passes on a stored result's entry id only when it is a plain id too (review 2679 W1)", async () => {
		const read = vi.spyOn(HarnessConversations.prototype, "subagentTranscript").mockResolvedValue({ messages: [], truncated: false });
		const askEntry = (entryId: unknown) => harnessConversationHandlers.getHarnessSubagentTranscript({ projectId: "p1", taskId: "t1", subagentId: "subagent-1", entryId } as never);
		for (const bad of [7, "", "x".repeat(201), null]) expect(await askEntry(bad)).toBeNull();
		expect(read).not.toHaveBeenCalled();
		await askEntry("r2");
		await askEntry(undefined);
		expect(read.mock.calls.map((call) => [call[2], call[3]])).toEqual([
			["subagent-1", "r2"],
			["subagent-1", undefined],
		]);
		read.mockRestore();
	});

	it("refuses a task that is not a harness task, and reads nothing while the setting is off", async () => {
		const read = vi.spyOn(HarnessConversations.prototype, "subagentTranscript");
		vi.mocked(data.getTask).mockResolvedValueOnce({ id: "t1", worktreePath: worktree } as never);
		await expect(ask("run-1:sub:1")).rejects.toThrow(/Only a harness task/);
		expect(read).not.toHaveBeenCalled();
		setOwnHarnessEnabled(false);
		await expect(ask("run-1:sub:1")).rejects.toThrow(/dev3 Agent is off/);
		read.mockRestore();
	});
});

describe("bundledVersionOf", () => {
	it("reads the bundled chunk's version once per path, not on every conversation read (review 2572 n8)", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-chunk-"));
		writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.7.0" }));
		const chunk = join(dir, "pi-sdk.js");
		expect(bundledVersionOf(chunk)).toBe("1.7.0");
		writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }));
		expect(bundledVersionOf(chunk)).toBe("1.7.0");
		expect(bundledVersionOf(join(mkdtempSync(join(tmpdir(), "harness-chunk-")), "pi-sdk.js"))).toBeNull();
	});
});
