import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";

vi.mock("../atomic-write", async (importOriginal) => {
	const real = await importOriginal<typeof import("../atomic-write")>();
	return { ...real, atomicWriteFile: vi.fn(real.atomicWriteFile) };
});
vi.mock("../agent-graceful-exit", () => ({
	resolveAgentExitTargets: vi.fn(),
	readAgentProcessEvidence: vi.fn(async () => null),
	agentPidsUnder: vi.fn(() => []),
	waitForPanesToEmpty: vi.fn(async () => ({ kind: "exited", elapsedMs: 1 })),
}));
vi.mock("../pane-input", () => ({
	pinTaskPane: vi.fn(async () => ({ ok: true, incarnation: {} })),
	deliverPaneInput: vi.fn(async () => ({ status: "delivered" })),
	newPaneInputDeliveryId: vi.fn(() => "delivery-1"),
}));
vi.mock("../scheduled-message-author", () => ({ readPaneAgentIdentity: vi.fn(async () => ({ ok: true })), exitedAgentPaneIds: vi.fn(async () => []) }));
vi.mock("../agents", () => ({ getAllAgents: vi.fn(async () => []), buildResumeCommand: vi.fn() }));
vi.mock("../board-operations/task-notes", () => ({ addNote: vi.fn() }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => null }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../tmux", async (importOriginal) => ({
	...await importOriginal<typeof import("../tmux")>(),
	tmux: { listPanes: vi.fn(async () => [{ paneId: "%1" }]) },
}));

import { resolveAgentExitTargets } from "../agent-graceful-exit";
import { atomicWriteFile } from "../atomic-write";
import * as data from "../data";
import { _resetExtraAgentExitForTests, recordAgentTurnEvent, scheduleExtraAgentExit, scheduledExtraAgentExitWait } from "../extra-agent-exit";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { setMainAgentPane } from "../main-agent";
import { deliverPaneInput } from "../pane-input";

afterEach(() => {
	_resetExtraAgentExitForTests();
	vi.restoreAllMocks();
	setOwnHarnessEnabled(false);
});

describe("a role change still being saved when the exit starts", () => {
	it("is seen by the exit, which types nothing", async () => {
		setOwnHarnessEnabled(true);
		const path = mkdtempSync(join(tmpdir(), "dev3-test-exit-race-"));
		mkdirSync(join(path, ".git"));
		const project = { id: path.split(/[\\/]/).pop(), path, name: "race fixture", defaultBaseBranch: "main" } as Project;
		vi.spyOn(data, "getProject").mockResolvedValue(project);
		const row = await data.addTask(project, "Race", "in-progress");
		const entry = { paneId: "%1", main: true, agentCmd: "claude", agentId: null, configId: null, sessionId: "s1" };
		const task = await data.updateTask(project, row.id, {
			sessionState: { panes: [entry] },
			harnessChats: [{ id: "c1", configId: "dev3-never-ask", accountId: "qa", accountLabel: "Sample" }],
			primaryChatId: "c1",
		});
		vi.mocked(resolveAgentExitTargets).mockResolvedValue([{ paneId: "%1", rootPid: 1, entry }] as never);

		const real = (await vi.importActual<typeof import("../atomic-write")>("../atomic-write")).atomicWriteFile;
		let release!: () => void;
		const held = new Promise<void>((resolve) => { release = resolve; });
		let saving!: () => void;
		const started = new Promise<void>((resolve) => { saving = resolve; });
		let holding = true;
		vi.mocked(atomicWriteFile).mockImplementation(async (file, content) => {
			if (holding && file.endsWith("tasks.json")) {
				holding = false;
				saving();
				await held;
			}
			return real(file, content);
		});
		// The user gives the role back to the terminal: decided, not yet on disk.
		const change = setMainAgentPane(project, task, "%1");
		await started;

		await recordAgentTurnEvent(task, "%1", "Stop", "s1");
		scheduleExtraAgentExit(task, "%1", { self: false, binding: { author: null, sessionId: "s1", rootPid: 1 } });
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(deliverPaneInput).not.toHaveBeenCalled();
		release();
		await expect(change).resolves.toMatchObject({ outcome: "made-main" });
		await vi.waitFor(() => expect(scheduledExtraAgentExitWait(task.id, "%1")).toBeNull());
		expect(deliverPaneInput).not.toHaveBeenCalled();
	});
});
