import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HarnessActiveSubagent, HarnessConversationEvent, HarnessSubagentPart, HarnessSubagentSummary, HarnessToolResult } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { activeSubagentItem, SubagentCard, type SubagentCardProps, SubagentDetail, SubagentResultCard } from "../SubagentCard";
import { _resetSubagentLive, applySubagentEvent, MAX_ENDED, subagentFor } from "../subagent-live";
import { type ToolCardProps } from "../HarnessBlocks";
import { RestartedSubagentsContext } from "../RestartSubagentButton";
import type { SubagentRoute } from "../../../shared/harness-subagent-roles";

const request = vi.hoisted(() => ({ getHarnessSubagentTranscript: vi.fn(), restartHarnessSubagent: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast: toasts }));

const ids = { projectId: "p1", taskId: "t1" };
const usage = { input: 1200, output: 340, cacheRead: 0, cacheWrite: 0, cost: 0.5, priced: true, billing: "api" as const };
const summary: HarnessSubagentSummary = { subagentId: "run-1:sub:1", cardId: "run-1:sub:1", label: "scan logs", role: "worker", model: "fake/m", modelLabel: null, outcome: "settled", usage, durationMs: 2400, notRun: 0 };
const props: ToolCardProps = { id: "call_1", name: "subagent", args: { task: "find the bug", label: "scan logs" }, state: "running", ...ids };

type Push = HarnessConversationEvent extends infer E ? (E extends { kind: infer K } ? Omit<Extract<HarnessConversationEvent, { kind: K }>, "projectId" | "taskId" | "runId"> & { runId?: string } : never) : never;
const push = (event: Push) => applySubagentEvent({ ...ids, runId: "run-1", ...event } as HarnessConversationEvent);
const started = (subagentId = "run-1:sub:1", toolCallId = "call_1", runId = "run-1") =>
	push({ kind: "subagent-started", subagentId, toolCallId, label: "scan logs", role: "scout", model: "fake/m", modelLabel: null, task: "find the bug", startedAt: "2026-12-18T00:00:00.000Z", runId });

const working = (over: Partial<HarnessActiveSubagent> = {}): HarnessActiveSubagent => ({ handle: "s1", subagentId: "run-1:sub:1", label: "scan logs", role: "scout", toolCallId: "call_1", state: "running", model: "fake/m", modelLabel: null, task: "find the bug", startedAt: "2026-12-18T00:00:00.000Z", ...over });
const result = (over: Partial<HarnessSubagentPart> = {}, facts: Partial<HarnessSubagentSummary> = {}): HarnessSubagentPart => ({ kind: "subagent", handle: "s1", toolCallId: "call_1", answer: "the bug is in x.ts", subagent: { ...summary, ...facts }, ...over });
const detail = (child: HarnessActiveSubagent) => (
	<I18nProvider>
		<SubagentDetail {...activeSubagentItem(child, ids.projectId, ids.taskId)} />
	</I18nProvider>
);
const resultCard = (part: HarnessSubagentPart) => (
	<I18nProvider>
		<SubagentResultCard part={part} {...ids} />
	</I18nProvider>
);

const card = (over: Partial<SubagentCardProps> = {}) => (
	<I18nProvider>
		<SubagentCard {...props} {...over} />
	</I18nProvider>
);

beforeEach(() => {
	localStorage.setItem("dev3-locale", "en");
	_resetSubagentLive();
	request.getHarnessSubagentTranscript.mockReset().mockResolvedValue({ messages: [], truncated: false });
});

describe("subagent-live store (H9 slice 4)", () => {
	it("follows one child from its start through its tools to its end", () => {
		started();
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c1", name: "bash", args: { command: "ls" } });
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c1", name: "bash", args: { command: "ls" } });
		push({ kind: "subagent-tool-progress", subagentId: "run-1:sub:1", toolCallId: "c1", tail: "a b" });
		push({ kind: "subagent-tool-ended", subagentId: "run-1:sub:1", toolCallId: "c1", result: { text: "a b", isError: false } });
		push({ kind: "subagent-ended", subagentId: "run-1:sub:1", outcome: "settled", usage, durationMs: 2400 });
		expect(subagentFor("p1", "t1", "run-1:sub:1")).toMatchObject({ subagentId: "run-1:sub:1", role: "scout", tools: [{ id: "c1", name: "bash", tail: "a b", result: { text: "a b" } }], end: { outcome: "settled", usage, durationMs: 2400 } });
		expect(subagentFor("p1", "t1", "run-1:sub:1")?.tools).toHaveLength(1);
		expect(subagentFor("p1", "t2", "run-1:sub:1")).toBeNull();
		// Events for a child it never saw start change nothing.
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:9", toolCallId: "c1", name: "bash", args: {} });
		expect(subagentFor("p1", "t1", "run-1:sub:9")).toBeNull();
	});

	it("keeps a child's earlier steps when it goes on after a sign-in", () => {
		started();
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c1", name: "bash", args: {} });
		push({ kind: "subagent-tool-ended", subagentId: "run-1:sub:1", toolCallId: "c1", result: { text: "ok", isError: false } });
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "cut", name: "bash", args: {} });
		started();
		expect(subagentFor("p1", "t1", "run-1:sub:1")?.tools.map(({ id }) => id)).toEqual(["c1"]);
	});

	it("tells two children that share a repeated call id apart by their own id (review 2676 W1)", () => {
		started("run-1:sub:1", "call_1");
		started("run-1:sub:2", "call_1");
		push({ kind: "subagent-ended", subagentId: "run-1:sub:2", outcome: "settled", usage, durationMs: 1 });
		expect(subagentFor("p1", "t1", "run-1:sub:1")?.end).toBeUndefined();
		expect(subagentFor("p1", "t1", "run-1:sub:2")?.end).toMatchObject({ outcome: "settled" });
	});

	it("drops only finished children past its bound, never one at work", () => {
		started("run-1:sub:0");
		for (let index = 1; index <= MAX_ENDED + 2; index++) {
			started(`run-1:sub:${index}`);
			push({ kind: "subagent-ended", subagentId: `run-1:sub:${index}`, outcome: "settled", usage, durationMs: 1 });
		}
		started("run-1:sub:last");
		expect(subagentFor("p1", "t1", "run-1:sub:0")).not.toBeNull();
		expect(subagentFor("p1", "t1", "run-1:sub:1")).toBeNull();
		expect(subagentFor("p1", "t1", `run-1:sub:${MAX_ENDED + 2}`)).not.toBeNull();
	});
});

describe("SubagentCard (H9 slice 4)", () => {
	const stored = (over: Partial<HarnessSubagentSummary> = {}): HarnessToolResult => ({ text: "the bug is in x.ts", isError: false, subagent: { ...summary, ...over } });

	it("shows a stored child collapsed: verdict, label, usage and its id for the inspector, and reads its steps only when opened", async () => {
		request.getHarnessSubagentTranscript.mockResolvedValue({
			truncated: false,
			messages: [
				{ id: "u", at: "x", role: "user", text: "find the bug" },
				{ id: "a", at: "x", role: "assistant", blocks: [{ kind: "text", text: "looking" }, { kind: "tool", id: "c1", name: "bash", args: { command: "grep -r bug" }, result: { text: "x.ts:3", isError: false } }] },
			],
		});
		render(card({ result: stored(), state: "done" }));
		const root = screen.getByTestId("harness-subagent");
		expect(root).toHaveAttribute("data-subagent-id", "run-1:sub:1");
		expect(root).toHaveAttribute("data-state", "done");
		expect(within(root).getByTestId("harness-subagent-verdict")).toHaveTextContent("Done");
		expect(screen.getByTestId("harness-subagent-label")).toHaveTextContent("scan logs");
		// Collapsed, one line of facts: the model without its provider, time, all tokens, cost. No count was stored.
		expect(screen.getByTestId("harness-subagent-meta")).toHaveTextContent(/^m · 2 sec · 1.5k tok$/);
		expect(request.getHarnessSubagentTranscript).not.toHaveBeenCalled();
		const header = screen.getByRole("button", { name: /^Subagent scan logs/ });
		expect(header).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(header);
		expect(header).toHaveAttribute("aria-expanded", "true");
		await waitFor(() => expect(screen.getAllByTestId("harness-tool-card")).toHaveLength(1));
		expect(request.getHarnessSubagentTranscript).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", subagentId: "run-1:sub:1" });
		expect(screen.getByTestId("harness-tool-card")).toHaveAttribute("data-state", "done");
		expect(screen.getByTestId("harness-subagent-task")).toHaveTextContent("find the bug");
		expect(screen.getByTestId("harness-subagent-answer")).toHaveTextContent("the bug is in x.ts");
		// Open, the split usage; the loaded steps now give the count.
		expect(screen.getByTestId("harness-subagent-usage")).toHaveTextContent("1.2k in · 340 out · $0.50 · 2 sec");
		expect(screen.getByTestId("harness-subagent-meta")).toHaveTextContent(/^m · 1 tool · 2 sec · 1.5k tok$/);
	});

	it("names a sum on the collapsed card for a billed run, and on a subscription only as a copy's estimate", () => {
		const { rerender } = render(resultCard(result()));
		expect(screen.getByTestId("harness-subagent-cost")).toHaveTextContent("$0.50");
		rerender(resultCard(result({}, { usage: { ...usage, billing: "subscription" } })));
		expect(screen.queryByTestId("harness-subagent-cost")).not.toBeInTheDocument();
		rerender(resultCard(result({}, { fork: true, usage: { ...usage, billing: "subscription" } })));
		expect(screen.getByTestId("harness-subagent-cost")).toHaveTextContent("on a subscription · ≈$0.50 list price");
		rerender(resultCard(result({}, { usage: { ...usage, priced: false } })));
		expect(screen.queryByTestId("harness-subagent-cost")).not.toBeInTheDocument();
	});

	it("follows a child at work live from the pushes, without reading its file", () => {
		started();
		render(detail(working()));
		expect(screen.getByTestId("harness-subagent-verdict")).toHaveTextContent("Running");
		expect(screen.getByText("Read-only")).toBeInTheDocument();
		act(() => {
			push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c1", name: "bash", args: { command: "make" } });
			push({ kind: "subagent-tool-progress", subagentId: "run-1:sub:1", toolCallId: "c1", tail: "building" });
		});
		expect(screen.getByTestId("harness-tool-card")).toHaveAttribute("data-state", "running");
		expect(screen.getByTestId("harness-tool-card")).not.toHaveTextContent("building");
		act(() => {
			push({ kind: "subagent-tool-ended", subagentId: "run-1:sub:1", toolCallId: "c1", result: { text: "ok", isError: false } });
			push({ kind: "subagent-ended", subagentId: "run-1:sub:1", outcome: "settled", usage, durationMs: 2400 });
		});
		expect(screen.getByTestId("harness-subagent-verdict")).toHaveTextContent("Done");
		expect(screen.getByTestId("harness-tool-card")).toHaveAttribute("data-state", "done");
		expect(screen.getByTestId("harness-subagent-usage")).toHaveTextContent("$0.50");
		expect(screen.queryByTestId("harness-subagent-stop")).toBeNull();
		expect(request.getHarnessSubagentTranscript).not.toHaveBeenCalled();
	});

	it("names what a child waits for, reads no steps of a queued one, and cannot stop another dev3's", () => {
		const { rerender } = render(detail(working({ state: "queued" })));
		expect(screen.getByTestId("harness-subagent-verdict")).toHaveTextContent("Queued");
		expect(request.getHarnessSubagentTranscript).not.toHaveBeenCalled();
		expect(screen.getByTestId("harness-subagent-stop")).toBeInTheDocument();
		rerender(detail(working({ state: "approval" })));
		expect(screen.getByTestId("harness-subagent-verdict")).toHaveTextContent("Needs approval");
		rerender(detail(working({ elsewhere: true })));
		expect(screen.queryByTestId("harness-subagent-stop")).toBeNull();
	});

	it("never shows a newer child of the same repeated call id on an older stored card (review 2676 W1)", async () => {
		act(() => {
			started("run-2:sub:1", "call_1", "run-2");
			push({ kind: "subagent-tool-started", subagentId: "run-2:sub:1", toolCallId: "c9", name: "write", args: { path: "other.ts" }, runId: "run-2" });
		});
		render(card({ result: stored(), state: "done" }));
		expect(screen.getByTestId("harness-subagent")).toHaveAttribute("data-subagent-id", "run-1:sub:1");
		expect(screen.queryByText("Read-only")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /^Subagent scan logs/ }));
		// Its steps come from its own session, not from the newer child's pushes.
		await waitFor(() => expect(request.getHarnessSubagentTranscript).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", subagentId: "run-1:sub:1" }));
		expect(screen.queryByText("other.ts")).not.toBeInTheDocument();
	});
});

const route: SubagentRoute = { accountId: "red", accountLabel: "me@example.com", model: { provider: "fake", id: "m" }, modelLabel: "Model M", thinkingLevel: "high", payment: "subscription", from: "shared" };
const facts = () => within(screen.getByTestId("harness-subagent-facts")).getAllByRole("definition").map((node) => node.textContent);

describe("SubagentCard: who did the work", () => {
	it("names role, model, account and effort in the details, with the account masked in streamer mode", () => {
		render(detail(working({ role: "vision", modelLabel: "Model M", route })));
		expect(facts()).toEqual(["Vision", "Model M (fake/m)", "fake · “me@example.com”", "High"]);
		expect(screen.getByText("“me@example.com”")).toHaveClass("streamer-private");
		expect(screen.getByText("Read-only")).toBeInTheDocument();
	});
});

describe("SubagentCard: Restart", () => {
	const failed = (over: Partial<HarnessSubagentPart> = {}, more: Partial<HarnessSubagentSummary> = {}) => result({ answer: "", error: "402 out of budget", ...over }, { outcome: "error", route, ...more });
	const withRestarted = (ids: string[], part: HarnessSubagentPart) => <RestartedSubagentsContext.Provider value={ids}>{resultCard(part)}</RestartedSubagentsContext.Provider>;
	const button = () => screen.getByTestId("harness-subagent-restart-button");
	beforeEach(() => {
		vi.clearAllMocks();
		request.restartHarnessSubagent.mockResolvedValue({ restarted: true });
	});

	it("sends one request for two quick clicks, and stays spent once the host has it", async () => {
		const { rerender } = render(withRestarted([], failed()));
		fireEvent.click(button());
		fireEvent.click(button());
		expect(request.restartHarnessSubagent).toHaveBeenCalledTimes(1);
		expect(request.restartHarnessSubagent).toHaveBeenCalledWith({ ...ids, subagentId: "run-1:sub:1" });
		await waitFor(() => expect(button()).not.toHaveAttribute("aria-disabled"));
		rerender(withRestarted(["run-1:sub:1"], failed()));
		expect(button()).toHaveTextContent("Restart sent");
		fireEvent.click(button());
		expect(request.restartHarnessSubagent).toHaveBeenCalledTimes(1);
	});
});

