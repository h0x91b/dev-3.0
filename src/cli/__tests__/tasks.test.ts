import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleTasks } from "../commands/tasks";
import type { CliContext } from "../context";
import type { Task, CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

let stdoutOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const SOCKET = "/tmp/test.sock";

const CTX: CliContext = {
	projectId: "proj-001",
	taskId: "task-001",
	socketPath: SOCKET,
};

const TASKS: Task[] = [
	{
		id: "aaaaaaaa-1111-2222-3333-444444444444",
		seq: 1,
		projectId: "proj-001",
		title: "First task",
		description: "",
		status: "todo",
		baseBranch: "main",
		branchName: null,
		worktreePath: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-03-01T10:00:00Z",
		updatedAt: "2026-03-01T10:00:00Z",
	},
	{
		id: "bbbbbbbb-1111-2222-3333-444444444444",
		seq: 2,
		projectId: "proj-001",
		title: "Second task with a very long title that exceeds sixty characters limit for display",
		description: "",
		status: "in-progress",
		baseBranch: "main",
		branchName: "dev3/task-bbbbbbbb",
		worktreePath: "/tmp/wt",
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-03-01T11:00:00Z",
		updatedAt: "2026-03-01T12:00:00Z",
	},
];

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

beforeEach(() => {
	stdoutOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	exitSpy = vi.spyOn(process, "exit").mockImplementation((_code?: string | number | null) => {
		throw new Error(`EXIT_${_code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

const LIST = (flags: Record<string, string> = {}) => ({ positional: [], flags: { project: "proj-001", ...flags } });

describe("tasks list", () => {
	it("filters closed tasks before paging without dropping drafts or custom columns, and pages past the end to an empty JSON page", async () => {
		const base = TASKS[0]!;
		mockSend.mockResolvedValue(okResp([
			{ ...base, id: "done", status: "completed", seq: 99 },
			{ ...base, id: "cancelled", status: "cancelled", seq: 98 },
			{ ...base, id: "draft", status: "todo", draft: true, seq: 4 },
			{ ...base, id: "parked", hibernated: true, status: "user-questions", seq: 3 },
			{ ...base, id: "custom", customColumnId: "custom", status: "in-progress", seq: 2 },
		]));
		await handleTasks("list", { positional: [], flags: { open: "true", json: "true", limit: "2", offset: "1" } }, SOCKET, CTX);
		const page = JSON.parse(stdoutOutput);
		expect(page).toMatchObject({ schemaVersion: 1, total: 3, offset: 1, limit: 2 });
		expect(page.tasks.map((task: { id: string }) => task.id)).toEqual(["parked", "draft"]);
		expect(page.tasks[0].hibernated).toBe(true);
		expect(page.tasks[1].draft).toBe(true);
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "tasks.list", { projectId: CTX.projectId });

		stdoutOutput = "";
		mockSend.mockResolvedValue(okResp(TASKS));
		await handleTasks("list", { positional: [], flags: { open: "true", json: "true", offset: "100" } }, SOCKET, CTX);
		expect(JSON.parse(stdoutOutput)).toEqual({ schemaVersion: 1, tasks: [], total: TASKS.length, offset: 100, limit: 50 });
	});

	it("marks drafts, shows the custom title, and never mutates or writes a task (read-only render)", async () => {
		const original: Task = {
			...TASKS[0],
			id: "dddddddd-1111-2222-3333-444444444444",
			seq: 4,
			title: "Bug (from bug-hunt review): the raw auto-generated description blob",
			customTitle: "Fix custom title display",
			titleEditedByUser: true,
		};
		const snapshot = JSON.stringify(original);
		mockSend.mockResolvedValue(okResp([original, { ...TASKS[0], draft: true }]));

		await handleTasks("list", LIST(), SOCKET, null);

		expect(stdoutOutput).toContain("To Do (draft)");
		expect(stdoutOutput).toContain("Fix custom title display");
		expect(stdoutOutput).not.toContain("Bug (from bug-hunt review)");
		// Listing is purely a read — the task object must be byte-identical after.
		expect(JSON.stringify(original)).toBe(snapshot);
		// No write RPC should ever be issued by `tasks list`.
		expect(mockSend).toHaveBeenCalledTimes(1);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "tasks.list", { projectId: "proj-001" });
	});

	it("auto-detects projectId from context, passes --status to the server, and keeps --limit client-side", async () => {
		mockSend.mockResolvedValue(okResp(TASKS));

		await handleTasks("list", { positional: [], flags: {} }, SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "tasks.list", { projectId: CTX.projectId });

		await handleTasks("list", LIST({ status: "todo" }), SOCKET, null);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "tasks.list", { projectId: "proj-001", status: "todo" });

		stdoutOutput = "";
		await handleTasks("list", LIST({ limit: "100" }), SOCKET, null);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "tasks.list", { projectId: "proj-001" });
		// A --limit above the task count shows them all.
		expect(stdoutOutput).toContain("First task");
		expect(stdoutOutput).toContain("bbbbbbbb");
	});
});

// ─── tasks list: usage errors ────────────────────────────────────────────────
// Every bad flag value is refused with exit 3 before any request. parseInt("abc")
// is NaN and parseInt("10abc") is 10 — both must be rejected, not sent.

// ─── tasks list: --limit, default limit and --offset paging ──────────────────

// ─── tasks list: status grouping ─────────────────────────────────────────────

// ─── tasks list: priority column, filter and sort ────────────────────────────
// The board ranks a column by priority; before this the CLI listing hid the
// field entirely and ordered by seq, so the two disagreed and triaging from the
// terminal meant one `task show` per task.

describe("tasks list priority", () => {
	function withPriority(seq: number, priority: Task["priority"], extra: Partial<Task> = {}): Task {
		return {
			...TASKS[0],
			id: `p${String(seq).padStart(8, "0")}-1111-2222-3333-444444444444`,
			seq,
			title: `task ${seq}`,
			status: "todo",
			priority,
			...extra,
		};
	}

	it("--priority keeps only the named band, or a comma-separated list in any case and bare digits", async () => {
		mockSend.mockResolvedValue(
			okResp([withPriority(1, "P0"), withPriority(2, "P2"), withPriority(3, "P4")]),
		);
		await handleTasks("list", LIST({ priority: "P2" }), SOCKET, null);
		expect(stdoutOutput).toContain("task 2");
		expect(stdoutOutput).not.toContain("task 1");
		expect(stdoutOutput).not.toContain("task 3");
		expect(stdoutOutput).toContain("Showing 1-1 of 1.");

		stdoutOutput = "";
		mockSend.mockResolvedValue(
			okResp([withPriority(1, "P0"), withPriority(2, "P1"), withPriority(3, "P4")]),
		);
		await handleTasks("list", LIST({ priority: "p0,1" }), SOCKET, null);
		expect(stdoutOutput).toContain("task 1");
		expect(stdoutOutput).toContain("task 2");
		expect(stdoutOutput).not.toContain("task 3");
	});
});

describe("tasks list --children-of", () => {
	const RESULT = {
		parent: { id: "pppp", seq: 1801, projectId: "proj-001", projectName: "dev-3.0", title: "Coordinate" },
		children: [
			{ id: "cccccccc-2", seq: 9, variantIndex: null, projectId: "proj-002", projectName: "homebrew", status: "todo", title: "Bump cask" },
			{ id: "cccccccc-1", seq: 1802, variantIndex: 2, projectId: "proj-001", projectName: "dev-3.0", status: "in-progress", title: "Fix CLI" },
		],
	};

	it("asks for the children of the parent in the current project and lists every project", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: RESULT } as CliResponse);
		await handleTasks("list", { positional: [], flags: { "children-of": "seq:1801" } }, SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "task.children", { taskId: "seq:1801", projectId: "proj-001" });
		expect(stdoutOutput).toContain("Children of <seq:1801> · dev-3.0");
		expect(stdoutOutput).toContain("homebrew");
		expect(stdoutOutput).toContain("1802-2");
		expect(stdoutOutput).toContain("Agent is Working");
		expect(stdoutOutput.indexOf("dev-3.0  ")).toBeLessThan(stdoutOutput.indexOf("homebrew"));
	});
});

describe("tasks list --epic", () => {
	const RESULT = {
		epic: { id: "epicpay1-0000", name: "Payments v2", color: "#3b82f6", archived: false, createdAt: 0 },
		tasks: [
			{ id: "tttttttt-2", seq: 9, variantIndex: null, projectId: "proj-002", projectName: "backend", status: "completed", title: "Payments API", epicId: "epicpay1-0000" },
			{ id: "tttttttt-1", seq: 1802, variantIndex: null, projectId: "proj-001", projectName: "app", status: "in-progress", title: "Checkout page", epicId: "epicpay1-0000" },
		],
	};

	it("lists the epic's tasks from every project and every status, ignoring the current project, as text and JSON", async () => {
		mockSend.mockResolvedValue({ id: "1", ok: true, data: RESULT } as CliResponse);
		await handleTasks("list", { positional: [], flags: { epic: "Payments v2" } }, SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "epic.tasks", { epic: "Payments v2" });
		expect(stdoutOutput).toContain("Epic Payments v2 (epicpay1)");
		expect(stdoutOutput).toContain("backend");
		expect(stdoutOutput).toContain("Completed");
		expect(stdoutOutput.indexOf("app  ")).toBeLessThan(stdoutOutput.indexOf("backend"));

		stdoutOutput = "";
		await handleTasks("list", { positional: [], flags: { epic: "Payments v2", json: "true" } }, SOCKET, CTX);
		expect(JSON.parse(stdoutOutput).tasks.map((t: { seq: number }) => t.seq)).toEqual([1802, 9]);
	});
});
