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

import { AgentBatchRequestHost } from "../components/AgentBatchRequestModal";
import { addBatchRow, resetAgentBatches, type BatchRow } from "../agent-batch-requests";
import { api } from "../rpc";
import { openTaskBySeq } from "../task-ref-open";
import { clearTaskPrRefPreviewCache } from "../task-ref-preview";
import { resetUserInputActivity } from "../user-input-activity";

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

	it("never reports rows as touched when their CLI left, so a retry can start the countdown again", async () => {
		vi.mocked(api.request.holdAgentLaunchAutoApprove).mockClear();
		renderHost();
		act(() => { for (const i of [0, 1]) addBatchRow(row(i, 2, "launch", {
			launch: { requestId: `req-${i}`, sessionAction: { kind: "hibernate", paneCount: 1 } } as AgentLaunchRequest,
		})); });
		await waitFor(() => expect(screen.getByTestId("agent-batch-countdown")).toBeInTheDocument());
		const change = (autoApproveAt: number | null) => act(() => {
			for (const requestId of ["req-0", "req-1"]) window.dispatchEvent(new CustomEvent("rpc:agentLaunchCountdownChanged", { detail: { requestId, autoApproveAt } }));
		});

		change(null);
		expect(screen.queryByTestId("agent-batch-countdown")).toBeNull();
		expect(api.request.holdAgentLaunchAutoApprove).not.toHaveBeenCalled();
		change(Date.now() + 60_000);
		expect(screen.getByTestId("agent-batch-countdown")).toBeInTheDocument();
	});

	it("holds every row on the host and drops the countdown when a user takes one row over elsewhere, and still lets the user answer", async () => {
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
});
