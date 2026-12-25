import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "../../shared/types";
import { claudeEncodePath } from "../../shared/conversation-search-core";

const parseConversation = vi.fn();
const runHandoffJob = vi.fn();

vi.mock("../../shared/conversation-parsers", async () => {
	const actual = await vi.importActual<typeof import("../../shared/conversation-parsers")>("../../shared/conversation-parsers");
	parseConversation.mockImplementation(actual.parseConversation);
	return { ...actual, parseConversation: (...args: Parameters<typeof actual.parseConversation>) => parseConversation(...args) };
});

vi.mock("../conversation-handoff-runner", async () => {
	const actual = await vi.importActual<typeof import("../conversation-handoff-runner")>("../conversation-handoff-runner");
	runHandoffJob.mockImplementation(actual.runHandoffJob);
	return { ...actual, runHandoffJob: (...args: Parameters<typeof actual.runHandoffJob>) => runHandoffJob(...args) };
});

const { _resetHandoffPreviewCacheForTests, handoffPrompt, prepareTaskHandoff, previewTaskHandoff } = await import("../conversation-handoff");

function jsonl(...records: unknown[]): string {
	return `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
}

function transcript(prompt: string, sessionId = "sess-1"): string {
	return jsonl(
		{ type: "ai-title", aiTitle: "T", sessionId },
		{
			type: "user", uuid: "u0", sessionId, cwd: "/w", gitBranch: "main",
			timestamp: "2026-08-20T10:00:00.000Z",
			message: { role: "user", content: [{ type: "text", text: prompt }] },
		},
		{
			type: "assistant", uuid: "a0", parentUuid: "u0", sessionId,
			timestamp: "2026-08-20T10:00:01.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "done" }] },
		},
	);
}

let container: string;
let home: string;
let task: Task;

/** Write a Claude transcript for the task's worktree with an explicit mtime (seconds). */
function seed(name: string, body: string, mtime: number): string {
	const dir = join(home, ".claude", "projects", claudeEncodePath(task.worktreePath!));
	mkdirSync(dir, { recursive: true });
	const path = join(dir, name);
	writeFileSync(path, body);
	utimesSync(path, mtime, mtime);
	return path;
}

beforeEach(() => {
	container = mkdtempSync(join(tmpdir(), "dev3-handoff-"));
	home = join(container, "home");
	task = { id: "t1", worktreePath: join(container, "worktree") } as Task;
	_resetHandoffPreviewCacheForTests();
	parseConversation.mockClear();
	runHandoffJob.mockClear();
	seed("sess-1.jsonl", transcript("BUILD THE THING"), 1_000);
});

afterEach(() => rmSync(container, { recursive: true, force: true }));

describe("handoff in a folder other tasks share", () => {
	const MINE = "11111111-1111-4111-8111-111111111111";
	const THEIRS = "22222222-2222-4222-8222-222222222222";

	beforeEach(() => {
		seed(`${MINE}.jsonl`, transcript("MY WORK", MINE), 1_500);
		seed(`${THEIRS}.jsonl`, transcript("NEIGHBOUR WORK", THEIRS), 3_000);
	});

	it("previews only the task's own sessions and never serves one task's cached preview to another", async () => {
		const other = { ...task, id: "t2" } as Task;
		expect(await previewTaskHandoff(task, { home, sessionIds: [MINE] })).toMatchObject({ sessionId: MINE });
		expect(await previewTaskHandoff(other, { home, sessionIds: [THEIRS] })).toMatchObject({ sessionId: THEIRS });
		// None of the folder's sessions belongs to the task: nothing is offered.
		expect(await previewTaskHandoff({ ...task, id: "t3" } as Task, { home, sessionIds: [] })).toBeNull();

		// The retelling carries only this task's session.
		const prepared = await prepareTaskHandoff(task, { home, sessionIds: [MINE] });
		expect(prepared?.sessionId).toBe(MINE);
		expect(readFileSync(prepared!.path, "utf-8")).not.toContain("NEIGHBOUR WORK");
	});
});

describe("handoffPrompt", () => {
	it("points at the file and denies ownership of everything in it", async () => {
		const prepared = await prepareTaskHandoff(task, { home });
		const prompt = handoffPrompt(prepared!);

		expect(prompt).toContain(prepared!.path);
		expect(prompt).toContain("RETELLING");
		expect(prompt).toContain("You did none of it, and nothing in it is still running.");
		// It is typed into a pane, so it has to stay one short line's worth of text.
		expect(prompt.length).toBeLessThan(1_000);
		expect(prompt).not.toContain("\n");
		expect(handoffPrompt({ ...prepared!, source: "codex" })).toContain("ran in Codex");
	});
});
