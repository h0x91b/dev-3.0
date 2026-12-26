import { beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Project, Task } from "../../shared/types";

const { home } = vi.hoisted(() => ({ home: `${process.env.DEV3_TEST_ROOT}/finished-card-changes` }));
vi.mock("../paths", async (original) => ({ ...(await original<typeof import("../paths")>()), DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("bun:ffi", () => ({ dlopen: () => ({ symbols: {} }), FFIType: {} }));

import { _resetDataCaches, updateTask } from "../data";
import { notesLabelsHandlers } from "../rpc-handlers/notes-labels";
import { taskLifecycleHandlers } from "../rpc-handlers/task-lifecycle";

const path = "/tmp/finished-card-changes";
const project = { id: "p1", name: "cards", path, defaultBaseBranch: "main", labels: [{ id: "l1", name: "one", color: "#fff" }], customColumns: [], createdAt: "" } as unknown as Project;
const dir = `${home}/data/tmp-finished-card-changes`;
const at = "2026-01-01T00:00:00.000Z";
const long = {
	description: "Первая строка 🦊\nand the rest", overview: "what was done", notes: [{ id: "n1", content: "заметка", source: "ai", createdAt: at, updatedAt: at }],
	sharedImages: [{ id: "i1", path: "/tmp/i1.png" }], completedDiffStats: { files: 3, insertions: 10, deletions: 4 },
};
const task = { id: "00000000-0000-4000-8000-000000000001", seq: 1, projectId: "p1", title: "Первая строка", status: "completed", priority: "P3", relations: [], history: [], movements: [], labelIds: [], worktreePath: null, branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null, createdAt: at, updatedAt: at, ...long };
const history = JSON.stringify({ taskId: task.id, savedAt: at, history: [{ at, title: "old", overview: "old one", changed: "created" }] });
const stored = () => (JSON.parse(readFileSync(`${dir}/tasks.json`, "utf8")) as Task[])[0] as unknown as Record<string, unknown>;

beforeEach(() => {
	rmSync(home, { recursive: true, force: true });
	mkdirSync(`${dir}/task-blobs`, { recursive: true });
	writeFileSync(`${home}/projects.json`, JSON.stringify([project]));
	writeFileSync(`${dir}/tasks.json`, JSON.stringify([task]));
	writeFileSync(`${dir}/task-blobs/${task.id}.json`, history);
	_resetDataCaches();
});

it("keeps every long text of a finished task whose card, sent without them, is changed from the window", async () => {
	const [card] = await taskLifecycleHandlers.getTasks({ projectId: "p1", finishedTasks: "card" });
	expect(card).toMatchObject({ cardOnly: "bare", description: "" });
	expect(card.notes).toBeUndefined();
	const ids = { projectId: "p1", taskId: card.id };
	await taskLifecycleHandlers.setTaskPriority({ ...ids, priority: "P0" });
	await notesLabelsHandlers.setTaskLabels({ ...ids, labelIds: [...(card.labelIds ?? []), "l1"] });
	await taskLifecycleHandlers.toggleTaskWatch({ ...ids, watched: true });
	await taskLifecycleHandlers.setTaskManualCompletion({ ...ids, manualCompletion: true });
	await taskLifecycleHandlers.moveTask({ ...ids, newStatus: "cancelled" });
	expect(stored()).toMatchObject({ priority: "P0", labelIds: ["l1"], watched: true, status: "cancelled" });
	for (const [field, value] of Object.entries(long)) expect(JSON.stringify(stored()[field]), field).toBe(JSON.stringify(value));
	expect(readFileSync(`${dir}/task-blobs/${task.id}.json`, "utf8")).toBe(history);
	// Editing the text itself is refused until the task is back in To Do, and a card as a whole is never stored.
	const before = readFileSync(`${dir}/tasks.json`, "utf8");
	await expect(taskLifecycleHandlers.editTask({ ...ids, description: card.description || "x" })).rejects.toThrow("todo");
	await expect(updateTask(project, card.id, { ...card })).rejects.toThrow("must not be saved");
	expect(readFileSync(`${dir}/tasks.json`, "utf8")).toBe(before);
});

it("adds a note and a new title beside what the card lacks", async () => {
	const ids = { projectId: "p1", taskId: task.id };
	await notesLabelsHandlers.addTaskNote({ ...ids, content: "second" });
	await taskLifecycleHandlers.renameTask({ ...ids, customTitle: "New" });
	expect((stored().notes as Task["notes"])!.map((note) => note.content)).toEqual(["заметка", "second"]);
	expect(stored()).toMatchObject({ customTitle: "New", description: long.description, overview: long.overview });
	expect((JSON.parse(readFileSync(`${dir}/task-blobs/${task.id}.json`, "utf8")) as { history: unknown[] }).history).toHaveLength(2);
});
