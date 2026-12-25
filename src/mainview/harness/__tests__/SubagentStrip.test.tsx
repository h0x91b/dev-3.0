import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { HarnessActiveSubagent } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { _resetSubagentLive } from "../subagent-live";
import { SubagentStrip } from "../SubagentStrip";

const request = vi.hoisted(() => ({ stopHarnessSubagent: vi.fn(), getHarnessSubagentTranscript: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast: toasts }));

const ids = { projectId: "p1", taskId: "t1" };
const child = (n: number, over: Partial<HarnessActiveSubagent> = {}): HarnessActiveSubagent => ({
	handle: `s${n}`, subagentId: `run:sub:${n}`, label: `task ${n}`, role: "worker", toolCallId: `c${n}`, state: "running", model: "fake/secret-model", modelLabel: "Secret Model", task: `full text ${n}`, startedAt: "2026-12-23T10:00:00.000Z", ...over,
});
const onEmpty = vi.fn();
const strip = (active: HarnessActiveSubagent[], tight = false) => (
	<I18nProvider>
		<SubagentStrip active={active} {...ids} tight={tight} onEmpty={onEmpty} />
	</I18nProvider>
);
const rows = () => screen.queryAllByTestId("harness-active-subagent");
const stopOf = (n: number) => within(rows().find((row) => row.dataset.subagentId === `run:sub:${n}`)!).getByTestId("harness-subagent-stop");

beforeEach(() => {
	localStorage.setItem("dev3-locale", "en");
	_resetSubagentLive();
	vi.clearAllMocks();
	request.stopHarnessSubagent.mockResolvedValue({ stopped: 1 });
	request.getHarnessSubagentTranscript.mockResolvedValue({ messages: [], truncated: false });
});

describe("SubagentStrip", () => {
	it("stops one child by its id, once, and all of them with none", async () => {
		let done: (value: { stopped: number }) => void = () => {};
		request.stopHarnessSubagent.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
		render(strip([child(1), child(2)]));
		expect(stopOf(2)).toHaveAccessibleName("Stop subagent “task 2”");
		fireEvent.click(stopOf(2));
		fireEvent.click(stopOf(2));
		expect(request.stopHarnessSubagent.mock.calls).toEqual([[{ ...ids, subagentId: "run:sub:2" }]]);
		expect(stopOf(2)).toHaveAttribute("aria-disabled", "true");
		expect(stopOf(1)).not.toHaveAttribute("aria-disabled");
		await act(async () => done({ stopped: 1 }));
		fireEvent.click(screen.getByTestId("harness-subagent-stop-all"));
		await act(async () => {});
		expect(request.stopHarnessSubagent).toHaveBeenLastCalledWith(ids);
		expect(toasts.info).not.toHaveBeenCalled();
	});

	it("offers no stop for a child another dev3 runs", () => {
		render(strip([child(1, { elsewhere: true }), child(2)]));
		expect(within(rows()[0]).queryByTestId("harness-subagent-stop")).toBeNull();
		expect(screen.queryByTestId("harness-subagent-stop-all")).toBeNull();
		expect(within(rows()[0]).getByTestId("harness-active-state")).toHaveTextContent("another dev3");
	});
});
