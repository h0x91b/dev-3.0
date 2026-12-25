import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import type { AgentLaunchRequest, UnsavedWork } from "../../shared/types";
import { I18nProvider } from "../i18n";

const unsaved = vi.hoisted(() => new Map<string, unknown>());

vi.mock("../rpc", () => ({
	api: {
		request: {
			getUnsavedWork: vi.fn(({ taskId }: { taskId: string }) => {
				const result = unsaved.get(taskId);
				return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
			}),
			getAgents: vi.fn(() => Promise.resolve([{ id: "builtin-codex", name: "Codex" }])),
			markAgentRequestShown: vi.fn(() => Promise.resolve({ autoApproveAt: Date.now() + 60_000 })),
			holdAgentLaunchAutoApprove: vi.fn(() => Promise.resolve(undefined)),
			previewTaskPrRef: vi.fn(() => Promise.resolve(null)),
		},
	},
}));

vi.mock("../task-ref-open", () => ({ openTaskBySeq: vi.fn(() => Promise.resolve(true)) }));

import { AgentBatchRequestHost, BATCH_SETTLE_MS } from "../components/AgentBatchRequestModal";
import { addBatchRow, resetAgentBatches, type BatchRow } from "../agent-batch-requests";
import { api } from "../rpc";
import { openTaskBySeq } from "../task-ref-open";
import { clearTaskPrRefPreviewCache } from "../task-ref-preview";
import { resetUserInputActivity, userInput } from "../user-input-activity";
import { UNSOLICITED_DIALOG_IDLE_MS, resetUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";

const CLEAN: UnsavedWork = { insertions: 0, deletions: 0, ahead: 0, unpushed: 0 } as UnsavedWork;
const DIRTY: UnsavedWork = { insertions: 12, deletions: 3, ahead: 0, unpushed: 0 } as UnsavedWork;

function row(index: number, size: number, kind: BatchRow["kind"] = "cancel", extra: Partial<BatchRow> = {}): Omit<BatchRow, "arrivedAt"> {
	return {
		requestId: `req-${index}`, kind, batch: { id: "batch-0001", size, index },
		taskId: `task-${index}`, projectId: "proj-1", taskTitle: `Task number ${index}`,
		subject: { seqLabel: String(100 + index), projectName: "dev-3.0", priority: "P3", labels: [], overview: null },
		requester: { seq: 1801, title: "Coordinate the board", projectId: "proj-1" },
		...extra,
	};
}

function renderHost() {
	const answer = vi.fn();
	const onApproved = vi.fn();
	render(<I18nProvider><AgentBatchRequestHost answer={answer} onApproved={onApproved} /></I18nProvider>);
	return { answer, onApproved };
}

const answered = (answer: ReturnType<typeof vi.fn>) =>
	Object.fromEntries(answer.mock.calls.map(([r, approved]) => [(r as BatchRow).requestId, approved]));

beforeEach(() => {
	resetAgentBatches();
	unsaved.clear();
	vi.mocked(api.request.getUnsavedWork).mockClear();
	vi.mocked(api.request.holdAgentLaunchAutoApprove).mockClear();
	vi.mocked(openTaskBySeq).mockClear();
	clearTaskPrRefPreviewCache();
	resetUserInputActivity();
});

describe("AgentBatchRequestModal", () => {
	it("lists every task of the call in one dialog, ticks clean ones and approves them together", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN).set("task-2", CLEAN);
		const { answer, onApproved } = renderHost();
		act(() => { for (const i of [2, 0, 1]) addBatchRow(row(i, 3)); });

		const dialog = await screen.findByTestId("agent-batch-dialog");
		expect(dialog).toHaveTextContent("An agent asks to cancel 3 tasks");
		expect(dialog).toHaveTextContent("Asked by #1801 Coordinate the board");
		expect(screen.getAllByTestId("agent-batch-row").map((el) => el.getAttribute("data-request-id"))).toEqual(["req-0", "req-1", "req-2"]);
		await waitFor(() => expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 3 tasks"));
		expect(screen.getByTestId("agent-batch-decline")).toHaveFocus();

		fireEvent.click(screen.getByTestId("agent-batch-approve"));
		expect(answered(answer)).toEqual({ "req-0": true, "req-1": true, "req-2": true });
		expect(onApproved).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ requestId: "req-1" })]));
		expect(screen.queryByTestId("agent-batch-dialog")).toBeNull();
	});

	it("waits while a confirm dialog is on screen instead of stacking over it, and keeps a batch already shown", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN);
		const answer = vi.fn();
		const host = (held: boolean) => <I18nProvider><AgentBatchRequestHost answer={answer} held={held} /></I18nProvider>;
		const { rerender } = render(host(true));
		act(() => { addBatchRow(row(0, 2)); addBatchRow(row(1, 2)); });
		await act(async () => {});
		expect(screen.queryByTestId("agent-batch-dialog")).toBeNull();
		rerender(host(false));
		expect(await screen.findByTestId("agent-batch-dialog")).toBeInTheDocument();
		rerender(host(true));
		expect(screen.getByTestId("agent-batch-dialog")).toBeInTheDocument();
	});

	it("declines every task with Decline all", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN);
		const { answer, onApproved } = renderHost();
		act(() => { addBatchRow(row(0, 2)); addBatchRow(row(1, 2)); });
		fireEvent.click(await screen.findByTestId("agent-batch-decline"));
		expect(answered(answer)).toEqual({ "req-0": false, "req-1": false });
		expect(onApproved).not.toHaveBeenCalled();
	});

	it("declines an excluded row and approves the rest", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN).set("task-2", CLEAN);
		const { answer } = renderHost();
		act(() => { for (const i of [0, 1, 2]) addBatchRow(row(i, 3)); });
		await waitFor(() => expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 3 tasks"));

		fireEvent.click(screen.getByRole("checkbox", { name: /Task number 1/ }));
		expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 2 tasks");
		expect(screen.getByText("2 of 3 selected")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("agent-batch-approve"));
		expect(answered(answer)).toEqual({ "req-0": true, "req-1": false, "req-2": true });
	});

	it("starts a task with unsaved work, or a failed check, unticked, and gates Approve until checks settle", async () => {
		let release!: (value: UnsavedWork) => void;
		unsaved.set("task-0", new Promise<UnsavedWork>((r) => { release = r; })).set("task-1", DIRTY).set("task-2", new Error("git failed"));
		vi.mocked(api.request.getUnsavedWork).mockImplementation(({ taskId }) => {
			const result = unsaved.get(taskId);
			return result instanceof Error ? Promise.reject(result) : Promise.resolve(result as UnsavedWork);
		});
		const { answer } = renderHost();
		act(() => { for (const i of [0, 1, 2]) addBatchRow(row(i, 3)); });

		await screen.findByTestId("agent-batch-dialog");
		expect(screen.getByTestId("agent-batch-approve")).toBeDisabled();
		await act(async () => { release(CLEAN); });
		await waitFor(() => expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 1 task"));
		expect(screen.getByTestId("agent-batch-warned")).toBeInTheDocument();
		expect(screen.getByText(/Uncommitted changes: \+12/)).toBeInTheDocument();
		expect(screen.getByText("Could not check for unsaved work")).toBeInTheDocument();

		fireEvent.click(screen.getByTestId("agent-batch-approve"));
		expect(answered(answer)).toEqual({ "req-0": true, "req-1": false, "req-2": false });
	});

	it("passes the attached repo its check covered", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN);
		const { answer } = renderHost();
		const subject = { seqLabel: "100", projectName: "p", priority: "P3" as const, labels: [], overview: null, attachedRepo: "/repo/a", attachedRepoInFolder: true };
		act(() => { addBatchRow(row(0, 2, "complete", { subject })); addBatchRow(row(1, 2, "complete")); });
		await waitFor(() => expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Complete 2 tasks"));
		fireEvent.click(screen.getByTestId("agent-batch-approve"));
		expect(answer.mock.calls[0][2]).toEqual({ attachedRepo: "/repo/a" });
		expect(answer.mock.calls[1][2]).toEqual({ attachedRepo: null });
	});

	it("opens before every row arrived once the settle time passed, and a row arriving later starts unticked", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			unsaved.set("task-0", CLEAN).set("task-1", CLEAN);
			renderHost();
			act(() => addBatchRow(row(0, 3)));
			expect(screen.queryByTestId("agent-batch-dialog")).toBeNull();
			await act(async () => { vi.advanceTimersByTime(BATCH_SETTLE_MS + 50); });
			const dialog = await screen.findByTestId("agent-batch-dialog");
			expect(dialog).toHaveTextContent("2 more tasks from this call are not listed: they needed no approval, or could not be asked.");

			await act(async () => { addBatchRow(row(1, 3), Date.now() + 10); });
			await waitFor(() => expect(screen.getAllByTestId("agent-batch-row")).toHaveLength(2));
			expect(screen.getByText("New")).toBeInTheDocument();
			await waitFor(() => expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 1 task"));
		} finally {
			vi.useRealTimers();
		}
	});

	it("drops a row answered on another client", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN);
		renderHost();
		act(() => { addBatchRow(row(0, 2)); addBatchRow(row(1, 2)); });
		await screen.findByTestId("agent-batch-dialog");
		act(() => { window.dispatchEvent(new CustomEvent("rpc:agentRequestResolved", { detail: { requestId: "req-0" } })); });
		expect(screen.getAllByTestId("agent-batch-row").map((el) => el.getAttribute("data-request-id"))).toEqual(["req-1"]);
	});

	it("opens a second queued all-launch batch 9 minutes after it arrived, under a stuck Option, though the first was answered late", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			resetUnsolicitedDialogTurn(UNSOLICITED_DIALOG_IDLE_MS);
			const { answer } = renderHost();
			const hibernate = (batchId: string, index: number) => row(index, 2, "launch", {
				requestId: `${batchId}-${index}`,
				batch: { id: batchId, size: 2, index },
				launch: { requestId: `${batchId}-${index}`, sessionAction: { kind: "hibernate", paneCount: 1 } } as AgentLaunchRequest,
			});
			act(() => { for (const id of ["batch-a", "batch-b"]) for (const i of [0, 1]) addBatchRow(hibernate(id, i)); });
			await screen.findByTestId("agent-batch-dialog");
			expect(screen.getAllByTestId("agent-batch-row")[0]).toHaveAttribute("data-request-id", "batch-a-0");

			const advanceMinutes = (count: number) => act(async () => { await vi.advanceTimersByTimeAsync(count * 60_000); });
			await advanceMinutes(8.5);
			fireEvent.keyDown(document.body, { key: "Alt", code: "AltLeft", altKey: true });
			fireEvent.click(screen.getByTestId("agent-batch-approve"));
			expect(Object.keys(answered(answer))).toEqual(["batch-a-0", "batch-a-1"]);
			expect(screen.queryByTestId("agent-batch-dialog")).toBeNull();

			await advanceMinutes(0.3);
			expect(screen.queryByTestId("agent-batch-dialog")).toBeNull();
			await advanceMinutes(0.5);
			expect(screen.getAllByTestId("agent-batch-row")[0]).toHaveAttribute("data-request-id", "batch-b-0");
		} finally {
			vi.useRealTimers();
		}
	});

	it("holds every row on the host and drops the countdown when the host stops counting down for one row, and still lets the user answer", async () => {
		const { answer } = renderHost();
		const hibernate = (i: number) => row(i, 2, "launch", {
			launch: { requestId: `req-${i}`, sessionAction: { kind: "hibernate", paneCount: 1 } } as AgentLaunchRequest,
		});
		act(() => { addBatchRow(hibernate(0)); addBatchRow(hibernate(1)); });
		await waitFor(() => expect(screen.getByTestId("agent-batch-countdown")).toBeInTheDocument());

		act(() => { window.dispatchEvent(new CustomEvent("rpc:agentLaunchAutoApproveHeld", { detail: { requestId: "req-1" } })); });
		expect(screen.queryByTestId("agent-batch-countdown")).toBeNull();
		expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-0" });
		expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" });

		fireEvent.click(screen.getByTestId("agent-batch-approve"));
		expect(answer).toHaveBeenCalledTimes(2);
	});

	it("groups hibernates, answers them with no launch choice and holds the countdown once touched", async () => {
		const { answer } = renderHost();
		const hibernate = (i: number) => row(i, 2, "launch", {
			launch: { requestId: `req-${i}`, sessionAction: { kind: "hibernate", paneCount: 1 } } as AgentLaunchRequest,
		});
		act(() => { addBatchRow(hibernate(0)); addBatchRow(hibernate(1)); });

		const dialog = await screen.findByTestId("agent-batch-dialog");
		expect(dialog).toHaveAttribute("data-batch-action", "hibernate");
		await waitFor(() => expect(screen.getByTestId("agent-batch-countdown")).toBeInTheDocument());

		fireEvent.pointerDown(dialog);
		expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledTimes(2);
		expect(screen.queryByTestId("agent-batch-countdown")).toBeNull();

		fireEvent.click(screen.getByTestId("agent-batch-approve"));
		expect(answer.mock.calls.map((call) => call[2])).toEqual([{ attachedRepo: null }, { attachedRepo: null }]);
	});

	// A start or a wake launches an agent: it keeps its own launch dialog, with its own agent and account pick.
	it("never groups a start or a wake, whatever batch marker it carries", () => {
		renderHost();
		const start = row(0, 3, "launch", { launch: { requestId: "req-0" } as AgentLaunchRequest });
		const resume = row(1, 3, "launch", { launch: { requestId: "req-1", resume: { panes: [] } } as unknown as AgentLaunchRequest });
		const wakeShell = row(2, 3, "launch", { launch: { requestId: "req-2", sessionAction: { kind: "wake-shell" } } as AgentLaunchRequest });
		let accepted: boolean[] = [];
		act(() => { accepted = [start, resume, wakeShell].map((r) => addBatchRow(r)); });
		expect(accepted).toEqual([false, false, false]);
		expect(screen.queryByTestId("agent-batch-dialog")).toBeNull();
	});

	it("opens a row's task from its title and steps aside into a bar, keeping the answer pending", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN);
		const { answer } = renderHost();
		act(() => { addBatchRow(row(0, 2)); addBatchRow(row(1, 2)); });
		await waitFor(() => expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 2 tasks"));
		fireEvent.click(screen.getByRole("checkbox", { name: /Task number 0/ }));

		fireEvent.click(screen.getAllByTestId("agent-batch-row")[1].querySelector("[data-task-title-link]")!);
		expect(openTaskBySeq).toHaveBeenCalledWith(expect.objectContaining({ seq: 101, projectId: "proj-1", taskId: "task-1" }), expect.anything());
		expect(screen.queryByTestId("agent-batch-dialog")).toBeNull();
		expect(screen.getByTestId("agent-batch-aside")).toHaveTextContent("An agent asks to cancel 2 tasks");
		expect(answer).not.toHaveBeenCalled();

		fireEvent.click(screen.getByTestId("agent-batch-resume"));
		expect(screen.queryByTestId("agent-batch-aside")).toBeNull();
		expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 1 task");
		fireEvent.click(screen.getByTestId("agent-batch-approve"));
		expect(answered(answer)).toEqual({ "req-0": false, "req-1": true });
	});

	it("unfolds a row into its overview, description and latest notes", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN);
		vi.mocked(api.request.previewTaskPrRef).mockResolvedValue({
			kind: "task",
			target: { kind: "task", taskId: "task-0", projectId: "proj-1", projectName: "dev-3.0", seq: 100, title: "Task number 0", status: "todo" },
			task: { id: "task-0", seq: 100, title: "Task number 0", description: "Full brief of the task", status: "todo" },
			labels: [], customColumn: null, overview: "Halfway through the fix",
			notes: [{ id: "n1", content: "Older note", createdAt: "2026-12-15" }, { id: "n2", content: "Newest note", createdAt: "2026-12-16" }],
			images: [], imageCount: 0, artifacts: [], artifactCount: 0,
		} as never);
		renderHost();
		act(() => { addBatchRow(row(0, 2)); addBatchRow(row(1, 2)); });
		await waitFor(() => expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 2 tasks"));

		const toggle = screen.getAllByTestId("agent-batch-row-expand")[0];
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		const details = await screen.findByTestId("agent-batch-row-details");
		await waitFor(() => expect(details).toHaveTextContent("Halfway through the fix"));
		expect(details).toHaveTextContent("To Do");
		expect(screen.getByTestId("agent-batch-row-description")).toHaveTextContent("Full brief of the task");
		expect(details.textContent!.indexOf("Newest note")).toBeLessThan(details.textContent!.indexOf("Older note"));
		expect(api.request.previewTaskPrRef).toHaveBeenCalledWith(expect.objectContaining({ ref: "seq:100", contextProjectId: "proj-1" }));
		expect(screen.getByTestId("agent-batch-approve")).toHaveTextContent("Cancel 2 tasks");

		fireEvent.click(screen.getByTestId("agent-batch-row-open"));
		expect(openTaskBySeq).toHaveBeenCalledWith(expect.objectContaining({ seq: 100, taskId: "task-0" }), expect.anything());
		fireEvent.click(screen.getByTestId("agent-batch-resume"));
		// Coming back restores the row as it was left: still unfolded.
		expect(await screen.findByTestId("agent-batch-row-details")).toBeInTheDocument();
		fireEvent.click(screen.getAllByTestId("agent-batch-row-expand")[0]);
		expect(screen.queryByTestId("agent-batch-row-details")).toBeNull();
	});

	it("keeps answering the dialog, and its aside bar, off the work clock", async () => {
		unsaved.set("task-0", CLEAN).set("task-1", CLEAN);
		renderHost();
		act(() => { addBatchRow(row(0, 2)); addBatchRow(row(1, 2)); });
		const box = await screen.findByRole("checkbox", { name: /Task number 0/ });
		fireEvent.pointerDown(box);
		fireEvent.keyDown(box, { key: " " });
		fireEvent.click(screen.getAllByTestId("agent-batch-row")[1].querySelector("[data-task-title-link]")!);
		fireEvent.pointerDown(screen.getByTestId("agent-batch-resume"));

		expect(userInput.lastDeliberateInputAt).toBeGreaterThan(0);
		expect(userInput.lastWorkInputAt).toBe(0);
	});

	it("hands a row of another action under the same batch id back to its single dialog", () => {
		expect(addBatchRow(row(0, 2, "cancel"))).toBe(true);
		expect(addBatchRow(row(1, 2, "complete"))).toBe(false);
		expect(addBatchRow(row(0, 2, "cancel"))).toBe(true);
	});
});
