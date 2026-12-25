import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types";
import { parseBoardCopyTask, restoreTasksFromCopy, toBoardCopyTask, type BoardCopyTask } from "../../shared/board-copy";

function copyTask(overrides: Partial<BoardCopyTask>): BoardCopyTask {
	return {
		id: "a",
		seq: 1,
		projectId: "old",
		title: "T",
		description: "T",
		status: "todo",
		baseBranch: "main",
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-10-01T00:00:00.000Z",
		updatedAt: "2026-10-01T00:00:00.000Z",
		...overrides,
	};
}

describe("toBoardCopyTask", () => {
	it("drops every field outside the allowlist, including fields added to Task later", () => {
		const task = { ...copyTask({}), worktreePath: "/wt", accountId: "acct", someFutureSecret: "x" } as unknown as Task;
		const out = toBoardCopyTask(task) as Record<string, unknown>;
		expect(out).not.toHaveProperty("worktreePath");
		expect(out).not.toHaveProperty("accountId");
		expect(out).not.toHaveProperty("someFutureSecret");
		expect(out.title).toBe("T");
	});
});

describe("parseBoardCopyTask", () => {
	it("drops fields outside the allowlist, including ones that launch an agent", () => {
		const parsed = parseBoardCopyTask({
			...copyTask({}),
			scheduledLaunch: { at: "2020-01-01T00:00:00.000Z", targetStatus: "in-progress", variants: [] },
			keepAlive: { enabled: true },
			accountId: "acc-1",
			importedSessionId: "sess-1",
			opsWorkDir: "/",
		});
		expect(parsed).toEqual(copyTask({}));
	});
});

describe("restoreTasksFromCopy", () => {
	const now = "2026-10-28T12:00:00.000Z";
	let n = 0;
	const newId = () => `new-${++n}`;

	it("remaps all ids and their relations when one id is taken elsewhere", () => {
		const out = restoreTasksFromCopy(
			[copyTask({ id: "a" }), copyTask({ id: "b", relations: [{ type: "blocked-by", taskId: "a" }, { type: "relates-to", taskId: "elsewhere" }] })],
			"proj",
			{ now, takenIds: new Set(["a"]), newId },
		);
		expect(out.some((t) => t.id === "a" || t.id === "b")).toBe(false);
		expect(out[1].relations).toEqual([
			{ type: "blocked-by", taskId: out[0].id },
			{ type: "relates-to", taskId: "elsewhere" },
		]);
	});
});
