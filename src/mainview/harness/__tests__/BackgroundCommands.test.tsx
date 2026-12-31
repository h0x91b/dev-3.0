import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HarnessActiveCommand, HarnessActiveSubagent, HarnessFailedCommand } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { _reloadCommandListMemory } from "../command-list-memory";
import { SubagentStrip } from "../SubagentStrip";

const request = vi.hoisted(() => ({ stopHarnessSubagent: vi.fn(), stopHarnessCommand: vi.fn(), getHarnessCommandOutput: vi.fn(), getHarnessSubagentTranscript: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast: toasts }));

const ids = { projectId: "p1", taskId: "t1" };
const command = (n: number, over: Partial<HarnessActiveCommand> = {}): HarnessActiveCommand => ({ commandId: `id${n}`, handle: `cmd-${n}`, toolCallId: `c${n}`, command: `serve\n  --port ${n}`, state: "running", elapsedMs: 65_000, ...over });
const child: HarnessActiveSubagent = { handle: "s1", subagentId: "sub1", label: "task", role: "worker", toolCallId: "c", state: "running", model: null, modelLabel: null, task: "text", startedAt: "2026-12-24T10:00:00.000Z" };
const strip = (commands: HarnessActiveCommand[], active: HarnessActiveSubagent[] = [], failed: HarnessFailedCommand[] = []) => (
	<I18nProvider><SubagentStrip active={active} commands={commands} failed={failed} {...ids} tight={false} onEmpty={() => {}} /></I18nProvider>
);
const toggle = () => screen.getByTestId("harness-command-list-toggle");
const rows = () => screen.queryAllByTestId("harness-active-command");
const inRow = (n: number, id: string) => within(rows().find((row) => row.dataset.commandId === `id${n}`)!).getByTestId(id);

beforeEach(() => {
	localStorage.clear();
	_reloadCommandListMemory();
	localStorage.setItem("dev3-locale", "en");
	vi.clearAllMocks();
	request.stopHarnessCommand.mockResolvedValue({ stopped: 1 });
	request.stopHarnessSubagent.mockResolvedValue({ stopped: 1 });
	request.getHarnessCommandOutput.mockResolvedValue({ output: "listening\n" });
	request.getHarnessSubagentTranscript.mockResolvedValue({ messages: [], truncated: false });
});
afterEach(() => vi.useRealTimers());

describe("background commands above the composer", () => {
	it("stops one by its id, and says when it had ended already", async () => {
		render(strip([command(1), command(2)]));
		fireEvent.click(toggle());
		request.stopHarnessCommand.mockResolvedValueOnce({ stopped: 0 });
		expect(inRow(2, "harness-command-stop")).toHaveAccessibleName("Stop “serve --port 2”");
		fireEvent.click(inRow(2, "harness-command-stop"));
		await act(async () => {});
		expect(request.stopHarnessCommand.mock.calls).toEqual([[{ ...ids, commandId: "id2" }]]);
		expect(toasts.info).toHaveBeenCalledWith("It had already ended.");
	});

	it("stops every command, and no subagent beside them, with the list's Stop all", async () => {
		render(strip([command(1), command(2)], [child]));
		fireEvent.click(toggle());
		fireEvent.click(screen.getByTestId("harness-command-stop-all"));
		await act(async () => {});
		expect(request.stopHarnessCommand.mock.calls).toEqual([[ids]]);
		expect(request.stopHarnessSubagent).not.toHaveBeenCalled();
	});

	it("names a failed one on the closed line until the list was opened, and keeps the list as it was left", () => {
		const failed: HarnessFailedCommand = { commandId: "bad", command: "test", title: "Slow tests", cause: "exited", exitCode: 1 };
		const { unmount } = render(strip([command(1), command(2, { stuck: true }), command(3)], [], [failed]));
		expect(toggle()).toHaveAccessibleName("3 background commands running, Slow tests, 1 failed · exit 1");
		expect(rows()).toHaveLength(0);
		fireEvent.click(toggle());
		expect(rows()).toHaveLength(3);
		expect(screen.getByTestId("harness-failed-command")).toHaveTextContent("Slow tests");
		unmount();
		_reloadCommandListMemory();
		render(strip([command(1), command(2, { stuck: true }), command(3)], [], [failed]));
		expect(toggle()).toHaveAttribute("aria-expanded", "true");
		fireEvent.click(toggle());
		expect(toggle()).toHaveAccessibleName("3 background commands running, serve --port 2, may be stuck");
	});

	it("keeps credentials and earlier output out of the preview, and consumes Escape before it can stop the turn", async () => {
		request.getHarnessCommandOutput.mockResolvedValue({ output: "earlier line\nready API_KEY=private-output\n", quietMs: 1234 });
		const stop = vi.fn();
		render(<div onKeyDown={stop}>{strip([command(1, { title: "Check", command: "run TOKEN=private-command" })])}</div>);
		await userEvent.tab();
		const preview = await screen.findByRole("tooltip");
		expect(preview).toHaveTextContent("ready");
		expect(preview).not.toHaveTextContent(/earlier line|private-output|private-command/);
		await userEvent.keyboard("{Escape}");
		expect(screen.queryByRole("tooltip")).toBeNull();
		expect(stop).not.toHaveBeenCalled();
		expect(screen.getByTestId("harness-command-details")).toHaveFocus();
	});

	it("offers no Stop for one another dev3 runs", () => {
		render(strip([command(1, { elsewhere: true })]));
		expect(within(rows()[0]).queryByRole("button")).toBeNull();
	});
});

