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
const labels = () => rows().map((row) => within(row).getByTestId("harness-active-label").textContent);
const stopOf = (n: number) => within(rows().find((row) => row.dataset.subagentId === `run:sub:${n}`)!).getByTestId("harness-subagent-stop");

beforeEach(() => {
	localStorage.setItem("dev3-locale", "en");
	_resetSubagentLive();
	vi.clearAllMocks();
	request.stopHarnessSubagent.mockResolvedValue({ stopped: 1 });
	request.getHarnessSubagentTranscript.mockResolvedValue({ messages: [], truncated: false });
});

describe("SubagentStrip", () => {
	it("lists one whose executor is not settled as getting ready, and lets it be stopped", () => {
		render(strip([child(1, { state: "setup", role: "vision", model: null, modelLabel: null })]));
		expect(["role", "state"].map((part) => screen.getByTestId(`harness-active-${part}`).textContent)).toEqual(["Vision", "Getting ready"]);
		expect(stopOf(1)).toBeEnabled();
	});

	it("shows role, task and status only, and loses each child as it ends until nothing is left", () => {
		const five = [child(1), child(2, { role: "scout" }), child(3, { state: "approval" }), child(4, { state: "queued" }), child(5, { state: "stopping" })];
		const { rerender, container } = render(strip(five));
		expect(rows().map((row) => ["role", "label", "state"].map((part) => within(row).getByTestId(`harness-active-${part}`).textContent))).toEqual([
			["Worker", "task 1", "Running"],
			["Scout", "task 2", "Running"],
			["Worker", "task 3", "Needs approval"],
			["Worker", "task 4", "Queued"],
			["Worker", "task 5", "Stopping…"],
		]);
		expect(screen.getByTestId("harness-subagent-strip")).not.toHaveTextContent(/secret/i);
		expect(screen.getByRole("heading")).toHaveTextContent("5 subagents at work");
		rerender(strip([five[0], five[1], five[3], five[4]]));
		expect(labels()).toEqual(["task 1", "task 2", "task 4", "task 5"]);
		rerender(strip([five[3]]));
		expect(labels()).toEqual(["task 4"]);
		// One child needs no heading and no Stop all.
		expect(screen.queryByRole("heading")).toBeNull();
		expect(screen.queryByTestId("harness-subagent-stop-all")).toBeNull();
		rerender(strip([]));
		expect(container).toBeEmptyDOMElement();
	});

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

	it("says when a stop came too late or failed, and offers it again", async () => {
		render(strip([child(1)]));
		request.stopHarnessSubagent.mockResolvedValueOnce({ stopped: 0 }).mockRejectedValueOnce(new Error("socket closed"));
		fireEvent.click(stopOf(1));
		await act(async () => {});
		expect(toasts.info).toHaveBeenCalledTimes(1);
		fireEvent.click(stopOf(1));
		await act(async () => {});
		expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining("socket closed"));
		expect(stopOf(1)).not.toHaveAttribute("aria-disabled");
	});

	it("offers no stop for a child another dev3 runs", () => {
		render(strip([child(1, { elsewhere: true }), child(2)]));
		expect(within(rows()[0]).queryByTestId("harness-subagent-stop")).toBeNull();
		expect(screen.queryByTestId("harness-subagent-stop-all")).toBeNull();
		expect(within(rows()[0]).getByTestId("harness-active-state")).toHaveTextContent("another dev3");
	});

	it("opens details in place where there is no dock, one child at a time", () => {
		render(strip([child(1, { state: "queued" }), child(2, { state: "queued" })]));
		const [first, second] = screen.getAllByTestId("harness-active-details");
		fireEvent.click(first);
		expect(first).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByTestId("harness-active-body")).toHaveTextContent("full text 1");
		fireEvent.click(second);
		expect(first).toHaveAttribute("aria-expanded", "false");
		expect(screen.getByTestId("harness-active-body")).toHaveTextContent("full text 2");
	});

	it("hands the focus of a row that leaves to the one now in its place, then to the message box", () => {
		const { rerender } = render(strip([child(1), child(2), child(3)]));
		stopOf(2).focus();
		rerender(strip([child(1), child(3)]));
		expect(document.activeElement).toBe(stopOf(3));
		rerender(strip([child(1)]));
		expect(document.activeElement).toBe(stopOf(1));
		expect(onEmpty).not.toHaveBeenCalled();
		rerender(strip([]));
		expect(onEmpty).toHaveBeenCalledTimes(1);
	});

	it("never takes focus the user has elsewhere", () => {
		const outside = document.body.appendChild(document.createElement("textarea"));
		const { rerender } = render(strip([child(1), child(2)]));
		outside.focus();
		rerender(strip([child(2)]));
		rerender(strip([]));
		expect(document.activeElement).toBe(outside);
		expect(onEmpty).not.toHaveBeenCalled();
		outside.remove();
	});
});
