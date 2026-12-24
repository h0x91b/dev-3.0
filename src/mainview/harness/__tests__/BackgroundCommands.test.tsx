import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { HarnessActiveCommand, HarnessActiveSubagent, HarnessCommandPart } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { CommandResultCard } from "../BackgroundCommands";
import { SubagentStrip } from "../SubagentStrip";

const request = vi.hoisted(() => ({ stopHarnessSubagent: vi.fn(), stopHarnessCommand: vi.fn(), getHarnessCommandOutput: vi.fn(), getHarnessSubagentTranscript: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast: toasts }));

const ids = { projectId: "p1", taskId: "t1" };
const command = (n: number, over: Partial<HarnessActiveCommand> = {}): HarnessActiveCommand => ({ commandId: `id${n}`, handle: `cmd-${n}`, toolCallId: `c${n}`, command: `serve\n  --port ${n}`, state: "running", elapsedMs: 65_000, ...over });
const child: HarnessActiveSubagent = { handle: "s1", subagentId: "sub1", label: "task", role: "worker", toolCallId: "c", state: "running", model: null, modelLabel: null, task: "text", startedAt: "2026-12-24T10:00:00.000Z" };
const strip = (commands: HarnessActiveCommand[], active: HarnessActiveSubagent[] = []) => (
	<I18nProvider><SubagentStrip active={active} commands={commands} {...ids} tight={false} onEmpty={() => {}} /></I18nProvider>
);
const rows = () => screen.queryAllByTestId("harness-active-command");
const inRow = (n: number, id: string) => within(rows().find((row) => row.dataset.commandId === `id${n}`)!).getByTestId(id);

beforeEach(() => {
	localStorage.setItem("dev3-locale", "en");
	vi.clearAllMocks();
	request.stopHarnessCommand.mockResolvedValue({ stopped: 1 });
	request.stopHarnessSubagent.mockResolvedValue({ stopped: 1 });
	request.getHarnessCommandOutput.mockResolvedValue({ output: "listening\n" });
	request.getHarnessSubagentTranscript.mockResolvedValue({ messages: [], truncated: false });
});
afterEach(() => vi.useRealTimers());

describe("background commands above the composer", () => {
	it("shows each command on one line with its time, counting on, and leaves nothing when they end", () => {
		vi.useFakeTimers();
		const { rerender, container } = render(strip([command(1), command(2, { state: "stopping" })]));
		expect(screen.getByRole("heading")).toHaveTextContent("2 background commands running");
		expect(inRow(1, "harness-command-text")).toHaveTextContent("serve --port 1");
		const before = inRow(1, "harness-command-elapsed").textContent;
		act(() => vi.advanceTimersByTime(3_000));
		expect(inRow(1, "harness-command-elapsed").textContent).not.toBe(before);
		expect(inRow(2, "harness-command-state")).toHaveTextContent("Stopping…");
		rerender(strip([]));
		expect(container).toBeEmptyDOMElement();
	});

	it("stops one by its id, and says when it had ended already", async () => {
		render(strip([command(1), command(2)]));
		request.stopHarnessCommand.mockResolvedValueOnce({ stopped: 0 });
		expect(inRow(2, "harness-command-stop")).toHaveAccessibleName("Stop “serve --port 2”");
		fireEvent.click(inRow(2, "harness-command-stop"));
		await act(async () => {});
		expect(request.stopHarnessCommand.mock.calls).toEqual([[{ ...ids, commandId: "id2" }]]);
		expect(toasts.info).toHaveBeenCalledWith("It had already ended.");
	});

	it("stops subagents and commands together with Stop all", async () => {
		render(strip([command(1)], [child]));
		expect(screen.getByRole("heading")).toHaveTextContent("Subagents and background commands: 2");
		fireEvent.click(screen.getByTestId("harness-subagent-stop-all"));
		await act(async () => {});
		expect(request.stopHarnessCommand).toHaveBeenCalledWith(ids);
		expect(request.stopHarnessSubagent).toHaveBeenCalledWith(ids);
	});

	it("asks for the output only while it is open", async () => {
		vi.useFakeTimers();
		render(strip([command(1)]));
		await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
		expect(request.getHarnessCommandOutput).not.toHaveBeenCalled();
		fireEvent.click(inRow(1, "harness-command-details"));
		await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
		expect(request.getHarnessCommandOutput.mock.calls.length).toBe(3);
		expect(inRow(1, "harness-command-body")).toHaveTextContent("listening");
		fireEvent.click(inRow(1, "harness-command-details"));
		await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
		expect(request.getHarnessCommandOutput.mock.calls.length).toBe(3);
	});

	it("offers no Stop for one another dev3 runs", () => {
		render(strip([command(1, { elsewhere: true })]));
		expect(within(rows()[0]).queryByRole("button")).toBeNull();
	});
});

describe("CommandResultCard", () => {
	const card = (over: Partial<HarnessCommandPart>) => (
		<I18nProvider><CommandResultCard {...ids} part={{ kind: "command", commandId: "id", handle: "cmd-1", toolCallId: "c", command: "bun test", cause: "exited", output: "3 broken", ...over }} /></I18nProvider>
	);
	it("shows the command and how it ended", () => {
		const { rerender } = render(card({ exitCode: 1, durationMs: 4_000 }));
		expect(screen.getByTestId("harness-command-result")).toHaveTextContent(/Background command.*bun test.*exit 1/i);
		rerender(card({ cause: "interrupted" }));
		expect(screen.getByTestId("harness-command-result")).toHaveTextContent("Ended when dev3 closed or restarted, exit code unknown");
		expect(screen.getByTestId("harness-command-result")).not.toHaveTextContent(/failed$/);
		rerender(card({ cause: "stopped" }));
		expect(screen.getByTestId("harness-command-result")).toHaveTextContent(/bun test.*stopped/);
		expect(screen.getByTestId("harness-command-result")).not.toHaveTextContent("by you");
	});
});
