import { act, fireEvent, render, screen } from "@testing-library/react";
import type { HarnessConversationEvent } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { ToolAbortRunContext } from "../AbortToolButton";
import { activeSubagentItem, SubagentDetail } from "../SubagentCard";
import { _resetSubagentLive, applySubagentEvent } from "../subagent-live";

const request = vi.hoisted(() => ({ abortHarnessToolCall: vi.fn(), getHarnessSubagentTranscript: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast: toasts }));

const ids = { projectId: "p1", taskId: "t1" };

const settle = () => act(async () => {});

beforeEach(() => {
	localStorage.setItem("dev3-locale", "en");
	_resetSubagentLive();
	vi.clearAllMocks();
	request.abortHarnessToolCall.mockResolvedValue({ outcome: "aborting" });
	request.getHarnessSubagentTranscript.mockResolvedValue({ messages: [], truncated: false });
});

describe("Abort on one step of a subagent", () => {
	const push = (event: Record<string, unknown>) => act(() => applySubagentEvent({ ...ids, runId: "child-run", ...event } as HarnessConversationEvent));

	it("names the child and its own run, never the parent's turn", async () => {
		const child = { handle: "s1", subagentId: "run-1:sub:1", toolCallId: "call_s", label: "slow child", role: "worker" as const, model: "fake/m", modelLabel: null, task: "slow", startedAt: "x" };
		push({ kind: "subagent-started", ...child });
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c1", name: "bash", args: { command: "sleep 600" } });
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c2", name: "read", args: { path: "a" } });
		render(
			<I18nProvider>
				<ToolAbortRunContext.Provider value="run-1">
					<SubagentDetail {...activeSubagentItem({ ...child, state: "running" }, "p1", "t1")} />
				</ToolAbortRunContext.Provider>
			</I18nProvider>,
		);
		const aborts = screen.getAllByTestId("harness-tool-abort");
		expect(aborts).toHaveLength(1);
		const step = aborts[0].closest("[data-tool-call-id]") as HTMLElement;
		expect(step.dataset.tool).toBe("bash");
		fireEvent.click(aborts[0]);
		await settle();
		expect(request.abortHarnessToolCall).toHaveBeenCalledWith({ ...ids, runId: "child-run", toolCallId: "c1", subagentId: "run-1:sub:1" });
		push({ kind: "subagent-tool-ended", subagentId: "run-1:sub:1", toolCallId: "c1", result: { text: "x", isError: true, userAborted: true } });
		expect(step.dataset.state).toBe("aborted");
		push({ kind: "subagent-ended", subagentId: "run-1:sub:1", outcome: "aborted" });
		expect(screen.queryByTestId("harness-tool-abort")).toBeNull();
	});
});
