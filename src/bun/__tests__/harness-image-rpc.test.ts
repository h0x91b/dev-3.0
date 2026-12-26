import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));

import * as data from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessConversationHandlers } from "../rpc-handlers/harness-conversation";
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
		expect(await read("shot.png")).toMatchObject({ dataUrl: `data:image/png;base64,${PNG.toString("base64")}` });
		expect(await read("secret.png")).toEqual({ dataUrl: null });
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

describe("getHarnessSubagentTranscript (review 2676 W3)", () => {
	const ask = (subagentId: unknown) => harnessConversationHandlers.getHarnessSubagentTranscript({ projectId: "p1", taskId: "t1", subagentId } as never);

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

