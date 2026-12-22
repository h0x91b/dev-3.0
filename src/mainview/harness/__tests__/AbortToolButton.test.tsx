import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { HarnessConversationEvent } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { ToolAbortRunContext } from "../AbortToolButton";
import { InToolStepContext, ToolCard, type ToolCardProps, type ToolState } from "../HarnessBlocks";
import { SubagentCard } from "../SubagentCard";
import { _resetSubagentLive, applySubagentEvent } from "../subagent-live";

const request = vi.hoisted(() => ({ abortHarnessToolCall: vi.fn(), getHarnessSubagentTranscript: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast: toasts }));

const ids = { projectId: "p1", taskId: "t1" };
const bash = (over: Partial<ToolCardProps> = {}): ToolCardProps => ({ id: "b1", name: "bash", args: { command: "bun run test" }, state: "running", ...ids, ...over });

function rows(cards: ToolCardProps[], runId: string | null = "run-1", flat = true) {
	return (
		<I18nProvider>
			<ToolAbortRunContext.Provider value={runId}>
				<InToolStepContext.Provider value={flat}>
					{cards.map((card) => (
						<ToolCard key={card.id} {...card} />
					))}
				</InToolStepContext.Provider>
			</ToolAbortRunContext.Provider>
		</I18nProvider>
	);
}

const row = (id: string) => document.querySelector(`[data-tool-call-id="${id}"]`) as HTMLElement;
const abortOf = (id: string) => within(row(id)).queryByTestId("harness-tool-abort");
const settle = () => act(async () => {});

beforeEach(() => {
	localStorage.setItem("dev3-locale", "en");
	_resetSubagentLive();
	vi.clearAllMocks();
	request.abortHarnessToolCall.mockResolvedValue({ outcome: "aborting" });
	request.getHarnessSubagentTranscript.mockResolvedValue({ messages: [], truncated: false });
});

describe("Abort on one running tool call", () => {
	it("shows only on running bash rows of the running turn, beside the row and never inside its button", () => {
		const states: [string, string, ToolState][] = [["b1", "bash", "running"], ["b2", "bash", "done"], ["g1", "grep", "running"], ["b3", "bash", "waiting"], ["b4", "bash", "failed"]];
		render(rows(states.map(([id, name, state]) => bash({ id, name, state, args: name === "grep" ? { pattern: "x" } : { command: id } }))));
		expect(abortOf("b1")).not.toBeNull();
		for (const id of ["b2", "g1", "b3", "b4"]) expect(abortOf(id)).toBeNull();
		const abort = abortOf("b1")!;
		expect(abort.closest("button[aria-expanded]")).toBeNull();
		expect(abort).toHaveAccessibleName("Abort this call: b1");
		expect(abort).toHaveTextContent("Abort");
	});

	it("is absent from a row no running turn owns, as in a stored message", () => {
		render(rows([bash()], null));
		expect(abortOf("b1")).toBeNull();
	});

	it("aborts exactly that call of that turn once, without opening the row, and stays busy until the result lands", async () => {
		let resolve: (value: { outcome: string }) => void = () => {};
		request.abortHarnessToolCall.mockReturnValue(new Promise((r) => (resolve = r)));
		const { rerender } = render(rows([bash(), bash({ id: "b2", args: { command: "sleep 2" } })]));
		const toggle = within(row("b1")).getByRole("button", { expanded: false });
		fireEvent.click(abortOf("b1")!);
		fireEvent.click(abortOf("b1")!);
		expect(request.abortHarnessToolCall).toHaveBeenCalledTimes(1);
		expect(request.abortHarnessToolCall).toHaveBeenCalledWith({ ...ids, runId: "run-1", toolCallId: "b1" });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(abortOf("b1")).toHaveAttribute("aria-disabled", "true");
		expect(abortOf("b1")).toHaveTextContent("Aborting…");
		await act(async () => resolve({ outcome: "aborting" }));
		expect(abortOf("b1")).toHaveAttribute("aria-disabled", "true");
		// The sibling keeps running and keeps its own Abort.
		expect(abortOf("b2")).not.toBeNull();
		expect(abortOf("b2")).not.toHaveAttribute("aria-disabled");

		rerender(rows([bash({ state: "aborted", result: { text: "partial\n\nCommand aborted", isError: true, userAborted: true, durationMs: 1200 } }), bash({ id: "b2", args: { command: "sleep 2" } })]));
		expect(row("b1").dataset.state).toBe("aborted");
		expect(abortOf("b1")).toBeNull();
		expect(within(row("b1")).getByTestId("harness-tool-meta")).toHaveTextContent("aborted by you");
		expect(within(row("b1")).queryByTestId("harness-tool-failure")).toBeNull();
		expect(toasts.error).not.toHaveBeenCalled();
		expect(toasts.info).not.toHaveBeenCalled();
	});

	it("hands the keyboard focus back to the row when its Abort goes", () => {
		const { rerender } = render(rows([bash()]));
		const abort = abortOf("b1")!;
		abort.focus();
		fireEvent.click(abort);
		rerender(rows([bash({ state: "aborted", result: { text: "x", isError: true, userAborted: true } })]));
		expect(document.activeElement).toBe(within(row("b1")).getByRole("button", { expanded: false }));
	});

	it("says a call already finished and drops the control, for a late or stale click", async () => {
		for (const outcome of ["not-running", "stale"]) {
			request.abortHarnessToolCall.mockResolvedValueOnce({ outcome });
			const { unmount } = render(rows([bash()]));
			fireEvent.click(abortOf("b1")!);
			await settle();
			expect(abortOf("b1")).toBeNull();
			expect(row("b1").dataset.state).toBe("running");
			unmount();
		}
		expect(toasts.info).toHaveBeenCalledTimes(2);
		expect(toasts.info).toHaveBeenCalledWith("That call had already finished.");
	});

	it("says why it could not abort and offers the control again", async () => {
		request.abortHarnessToolCall.mockResolvedValueOnce({ outcome: "ambiguous" }).mockResolvedValueOnce({ outcome: "unsupported" }).mockRejectedValueOnce(new Error("socket closed"));
		render(rows([bash()]));
		for (const said of ["Could not tell which call to abort. Use Stop to end the whole turn.", "This call cannot be aborted on its own. Use Stop to end the whole turn.", "Could not abort the call: socket closed"]) {
			fireEvent.click(abortOf("b1")!);
			await settle();
			expect(toasts.error).toHaveBeenLastCalledWith(said);
			expect(abortOf("b1")).not.toHaveAttribute("aria-disabled");
		}
		expect(request.abortHarnessToolCall).toHaveBeenCalledTimes(3);
	});

	it("draws on a lone card too", () => {
		render(rows([bash()], "run-1", false));
		expect(abortOf("b1")).not.toBeNull();
	});
});

describe("Abort on a subagent and on its own steps", () => {
	const push = (event: Record<string, unknown>) => act(() => applySubagentEvent({ ...ids, runId: "run-1", ...event } as HarnessConversationEvent));
	const subagent: ToolCardProps = { id: "call_s", name: "subagent", args: { task: "slow", label: "slow child" }, state: "running", ...ids };
	const view = (props: ToolCardProps = subagent) => (
		<I18nProvider>
			<ToolAbortRunContext.Provider value="run-1">
				<SubagentCard {...props} />
			</ToolAbortRunContext.Provider>
		</I18nProvider>
	);

	it("aborts the child as the parent's call, and one step of the child by its own id", async () => {
		push({ kind: "subagent-started", subagentId: "run-1:sub:1", toolCallId: "call_s", label: "slow child", role: "worker", model: "fake/m", modelLabel: null, task: "slow", startedAt: "x" });
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c1", name: "bash", args: { command: "sleep 600" } });
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c2", name: "read", args: { path: "a" } });
		const { rerender } = render(view());
		const card = screen.getByTestId("harness-subagent");
		const header = within(card).getAllByTestId("harness-tool-abort")[0];
		expect(header).toHaveAccessibleName("Abort this call: slow child");
		fireEvent.click(within(card).getByRole("button", { expanded: false }));
		const step = row("call_s/c1");
		expect(abortOf("call_s/c1")).not.toBeNull();
		expect(within(row("call_s/c2")).queryByTestId("harness-tool-abort")).toBeNull();
		fireEvent.click(within(step).getByTestId("harness-tool-abort"));
		await act(async () => {});
		expect(request.abortHarnessToolCall).toHaveBeenLastCalledWith({ ...ids, runId: "run-1", toolCallId: "c1", subagentId: "run-1:sub:1" });
		fireEvent.click(header);
		await act(async () => {});
		expect(request.abortHarnessToolCall).toHaveBeenLastCalledWith({ ...ids, runId: "run-1", toolCallId: "call_s" });

		push({ kind: "subagent-tool-ended", subagentId: "run-1:sub:1", toolCallId: "c1", result: { text: "sub-started", isError: true, userAborted: true } });
		expect(row("call_s/c1").dataset.state).toBe("aborted");
		push({ kind: "subagent-ended", subagentId: "run-1:sub:1", outcome: "aborted" });
		rerender(view({ ...subagent, state: "aborted", result: { text: "stopped", isError: true, userAborted: true, subagent: { subagentId: "run-1:sub:1", cardId: "run-1:sub:1", label: "slow child", role: "worker", model: "fake/m", modelLabel: null, outcome: "aborted", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, priced: true, billing: "api" }, durationMs: 900, notRun: 0 } } }));
		expect(screen.getByTestId("harness-subagent-verdict")).toHaveTextContent("Aborted");
		expect(within(screen.getByTestId("harness-subagent")).queryByTestId("harness-tool-abort")).toBeNull();
	});
});
