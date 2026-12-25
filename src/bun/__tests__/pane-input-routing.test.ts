import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Routing must come from the TASK, never from the request. These cases exist so a
// caller payload can never steer a native task into the tmux adapter or back.
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn() }));
vi.mock("../pane-input-native", async (importOriginal) => ({
	...(await importOriginal<typeof import("../pane-input-native")>()),
	deliverNativePaneInput: vi.fn(),
	resolveNativePaneIncarnation: vi.fn(),
}));
vi.mock("../pane-input-tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../pane-input-tmux")>()),
	executeTmuxPaneInput: vi.fn(),
}));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
	tmux: { observePane: vi.fn() },
}));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { tmux } from "../tmux";
import { deliverNativePaneInput, resolveNativePaneIncarnation } from "../pane-input-native";
import { executeTmuxPaneInput } from "../pane-input-tmux";
import { deliverPaneInput, pinTaskPane } from "../pane-input";
import {
	type PaneIncarnation,
	type PaneInputOutcome,
	type PaneInputProgram,
} from "../../shared/pane-input";
import type { Task } from "../../shared/types";

const TASK_ID = "ef0ea197-8cac-4134-99dc-1566191ccca7";
const OTHER_TASK_ID = "aaaaaaaa-8cac-4134-99dc-1566191ccca7";

function task(overrides: Partial<Task> = {}): Task {
	return { id: TASK_ID, projectId: "project-1", worktreePath: "/tmp/worktree", ...overrides } as Task;
}

const SERVER_TOKEN = "srv-token-1";

const NATIVE_PIN: PaneIncarnation = {
	backend: "native",
	taskId: TASK_ID,
	paneId: "pane-2",
	sessionId: `dev3-task-${TASK_ID}-pane-2`,
	host: { pid: 10, startSignature: "host-sig" },
	shell: { pid: 11, startSignature: "shell-sig" },
};

const TMUX_PIN: PaneIncarnation = {
	backend: "tmux",
	taskId: TASK_ID,
	paneId: "%3",
	sessionName: `dev3-task-${TASK_ID}`,
	serverToken: SERVER_TOKEN,
};

let programSeq = 0;

// Unique per case: the production ledger is shared and deliberately cannot be reset from
// a test, so a reused id would be deduped instead of reaching the adapter.
function program(incarnation: PaneInputProgram["incarnation"], overrides: Partial<PaneInputProgram> = {}): PaneInputProgram {
	programSeq += 1;
	return {
		deliveryId: `d-${incarnation.paneId}-${programSeq}`,
		attempt: 1,
		incarnation,
		stages: [{ steps: [{ kind: "text", text: "hello" }] }],
		...overrides,
	};
}

function outcome(status: PaneInputOutcome["status"] = "delivered"): PaneInputOutcome {
	return { deliveryId: "x", backend: "native", paneId: "pane-2", status, acceptedThrough: 1 } as PaneInputOutcome;
}

beforeEach(() => {
	vi.mocked(deliverNativePaneInput).mockResolvedValue(outcome());
	vi.mocked(executeTmuxPaneInput).mockResolvedValue(outcome());
	vi.mocked(resolveNativePaneIncarnation).mockResolvedValue({ ok: true, incarnation: NATIVE_PIN });
	vi.mocked(tmux.observePane).mockResolvedValue({
		kind: "present",
		sessionName: `dev3-task-${TASK_ID}`,
		serverToken: SERVER_TOKEN,
	});
});

afterEach(() => {
	vi.clearAllMocks();
});

describe("the task's persisted backend picks the adapter", () => {
	it("sends a native task through the native adapter only, as a frozen snapshot nothing downstream can edit", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		await deliverPaneInput(task(), program(NATIVE_PIN));
		expect(deliverNativePaneInput).toHaveBeenCalledTimes(1);
		expect(executeTmuxPaneInput).not.toHaveBeenCalled();
		const handed = vi.mocked(deliverNativePaneInput).mock.calls[0]?.[1];
		expect(Object.isFrozen(handed)).toBe(true);
		expect(Object.isFrozen(handed?.stages)).toBe(true);
		expect(Object.isFrozen(handed?.stages[0].steps[0])).toBe(true);
	});
});

describe("a request cannot steer its own routing", () => {
	it("refuses a native task whose program claims the tmux backend", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		const result = await deliverPaneInput(task(), program({ ...TMUX_PIN }));
		expect(deliverNativePaneInput).not.toHaveBeenCalled();
		expect(executeTmuxPaneInput).not.toHaveBeenCalled();
		expect(result).toMatchObject({ status: "not-started", reason: "invalid-input", backend: "native" });
		if (result.status !== "not-started") return;
		expect(result.detail).toContain("task runs on the native backend");
	});

	it("refuses a program pinned to a different task", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		const result = await deliverPaneInput(task(), program({ ...NATIVE_PIN, taskId: OTHER_TASK_ID }));
		expect(deliverNativePaneInput).not.toHaveBeenCalled();
		expect(result).toMatchObject({ status: "not-started", reason: "invalid-input" });
		if (result.status !== "not-started") return;
		expect(result.detail).toContain(OTHER_TASK_ID);
	});
});

describe("the request is owned before anything awaits", () => {
	// A caller that keeps a reference could otherwise slip past the NUL and byte guards
	// after admission, while the recorded canonical still describes the original bytes.
	it("ignores a mutation made after the call, even before the first microtask", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		const steps: { kind: "text"; text: string }[] = [{ kind: "text", text: "safe" }];
		const mutable = { deliveryId: "d-mut", attempt: 1, incarnation: NATIVE_PIN, stages: [{ steps }] };

		const running = deliverPaneInput(task(), mutable as never);
		steps[0].text = `dangerous${"\u0000"}`;
		await running;

		expect(vi.mocked(deliverNativePaneInput).mock.calls[0]?.[1]?.stages[0].steps[0]).toEqual({
			kind: "text",
			text: "safe",
		});
	});
});

describe("pinning follows the same rule", () => {
	// The hazard this closes: a server restart BETWEEN two reads. Pane %3 of generation A
	// and a token minted by generation B would pin a pane that no longer exists, and a
	// recycled %3 on the new server would then pass the guard.
	it("takes pane, session and token from ONE observation, so a restart cannot split them", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
		vi.mocked(tmux.observePane)
			.mockResolvedValueOnce({ kind: "present", sessionName: `dev3-task-${TASK_ID}`, serverToken: "generation-A" })
			.mockResolvedValue({ kind: "present", sessionName: `dev3-task-${TASK_ID}`, serverToken: "generation-B" });
		const pin = await pinTaskPane(task(), "%3");
		expect(pin).toEqual({ ok: true, incarnation: { ...TMUX_PIN, serverToken: "generation-A" } });
		expect(tmux.observePane).toHaveBeenCalledTimes(1);
	});

	// A server nothing minted a token on has no generation to pin to, and pinning must not
	// write one: it is an observation.
	it("refuses to pin a server that has no dev3 token at all", async () => {
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
		vi.mocked(tmux.observePane).mockResolvedValue({ kind: "unusable", detail: "this tmux server has no dev3 generation token" });
		const pin = await pinTaskPane(task(), "%3");
		expect(pin).toMatchObject({ ok: false, reason: "backend-failure" });
		if (pin.ok) return;
		expect(pin.detail).toContain("no dev3 generation token");
		expect(Object.keys(tmux)).toEqual(["observePane"]);
	});
});

