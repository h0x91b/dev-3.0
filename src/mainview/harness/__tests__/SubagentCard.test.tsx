import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import type { HarnessActiveSubagent, HarnessConversationEvent, HarnessSubagentPart, HarnessSubagentSummary, HarnessToolResult } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { ToolCardChain } from "../../harness-slots/tool-renderers";
import { activeSubagentItem, formatSubagentDuration, SubagentCard, type SubagentCardProps, SubagentDetail, SubagentResultCard, subagentAnswer } from "../SubagentCard";
import { _resetSubagentLive, applySubagentEvent, joinSubagents, MAX_ENDED, MAX_LIVE_TOOLS, subagentFor } from "../subagent-live";
import { HARNESS_EVENT } from "../useHarnessConversation";
import { OpenToolsContext, type ToolCardProps } from "../HarnessBlocks";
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

	it("tells two children that share a repeated call id apart by their own id (review 2676 W1)", () => {
		started("run-1:sub:1", "call_1");
		started("run-1:sub:2", "call_1");
		push({ kind: "subagent-ended", subagentId: "run-1:sub:2", outcome: "settled", usage, durationMs: 1 });
		expect(subagentFor("p1", "t1", "run-1:sub:1")?.end).toBeUndefined();
		expect(subagentFor("p1", "t1", "run-1:sub:2")?.end).toMatchObject({ outcome: "settled" });
	});

	it("keeps a child past the end of its parent's turn and into the next one, and forgets a restarted task", () => {
		started();
		push({ kind: "turn-ended", outcome: "settled" } as Push);
		push({ kind: "turn-started", runId: "run-2", prompt: "next" } as Push);
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c1", name: "bash", args: {} });
		expect(subagentFor("p1", "t1", "run-1:sub:1")).toMatchObject({ tools: [{ id: "c1" }] });
		expect(subagentFor("p1", "t1", "run-1:sub:1")?.end).toBeUndefined();
		push({ kind: "restarted" } as Push);
		expect(subagentFor("p1", "t1", "run-1:sub:1")).toBeNull();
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

	it("follows a child whose start this window missed, and leaves a queued or known one alone", () => {
		started("run-1:sub:1");
		joinSubagents("p1", "t1", [working(), working({ subagentId: "run-1:sub:2" }), working({ subagentId: "run-1:sub:3", state: "queued" })]);
		expect(subagentFor("p1", "t1", "run-1:sub:1")?.joined).toBeUndefined();
		expect(subagentFor("p1", "t1", "run-1:sub:2")).toMatchObject({ joined: true, tools: [] });
		expect(subagentFor("p1", "t1", "run-1:sub:3")).toBeNull();
	});

	it("keeps a bounded number of tool calls per child", () => {
		started();
		for (let index = 0; index < MAX_LIVE_TOOLS + 5; index++) push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: `c${index}`, name: "read", args: {} });
		const tools = subagentFor("p1", "t1", "run-1:sub:1")?.tools ?? [];
		expect(tools).toHaveLength(MAX_LIVE_TOOLS);
		expect(tools[tools.length - 1].id).toBe(`c${MAX_LIVE_TOOLS + 4}`);
	});

	it("is fed by the conversation pushes on the window, even before any card mounts", () => {
		window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { ...ids, runId: "run-1", kind: "subagent-started", subagentId: "run-1:sub:1", toolCallId: "call_1", label: "l", role: "worker", model: null, task: "t", startedAt: "x" } }));
		expect(subagentFor("p1", "t1", "run-1:sub:1")?.label).toBe("l");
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

	it("names its model as the account does and counts the tools the host stored", () => {
		render(card({ result: stored({ modelLabel: "Haiku 5.5", toolCalls: 3, durationMs: 21_000 }), state: "done" }));
		expect(screen.getByTestId("harness-subagent-meta")).toHaveTextContent("Haiku 5.5 · 3 tools · 21 sec · 1.5k tok");
		expect(screen.getByTestId("harness-subagent")).toHaveClass("bg-agent/5");
	});

	it("keeps the open mark with the verdict and facts at the end edge, and hides a zero tool count", () => {
		render(card({ result: stored({ toolCalls: 0 }), state: "done" }));
		const trailing = screen.getByTestId("harness-subagent-trailing");
		expect(within(trailing).getByTestId("harness-subagent-verdict")).toBeInTheDocument();
		expect(trailing.lastElementChild?.querySelector("svg")).not.toBeNull();
		expect(screen.getByTestId("harness-subagent-meta")).toHaveTextContent(/^m · 2 sec · 1.5k tok$/);
	});

	it("names how it ended, and never shows dollars for a subscription or an unpriced model", () => {
		const { rerender } = render(card({ result: stored({ outcome: "aborted", usage: { ...usage, billing: "subscription" } }), state: "done" }));
		expect(screen.getByText("Stopped")).toBeInTheDocument();
		expect(screen.getByTestId("harness-subagent-meta").textContent).not.toContain("$");
		fireEvent.click(screen.getByRole("button", { name: /^Subagent scan logs/ }));
		expect(screen.getByTestId("harness-subagent-usage")).toHaveTextContent("1.2k in · 340 out · on a subscription · 2 sec");
		rerender(card({ result: stored({ outcome: "error", usage: { ...usage, priced: false } }), state: "done" }));
		expect(screen.getByText("Failed")).toBeInTheDocument();
		expect(screen.getByTestId("harness-subagent-meta").textContent).not.toContain("$");
		expect(screen.getByTestId("harness-subagent-usage").textContent).not.toContain("$");
		rerender(card({ result: undefined, state: "unfinished" }));
		expect(screen.getByText("No result")).toBeInTheDocument();
	});

	it("says how many of its calls never ran, and marks a scout read-only", () => {
		render(card({ result: stored({ notRun: 2, role: "scout" }), state: "done" }));
		expect(screen.getByText("Read-only")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /^Subagent scan logs/ }));
		expect(screen.getByTestId("harness-subagent-not-run")).toHaveTextContent("2 calls not run");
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
		expect(screen.getByTestId("harness-tool-tail")).toHaveTextContent("building");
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

	it("joins the stored steps and the pushed ones of a child whose start this window missed", async () => {
		request.getHarnessSubagentTranscript.mockResolvedValue({
			truncated: false,
			messages: [{ id: "a", at: "x", role: "assistant", blocks: [{ kind: "tool", id: "c1", name: "read", args: { path: "early.ts" }, result: { text: "x", isError: false } }] }],
		});
		joinSubagents("p1", "t1", [working()]);
		push({ kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "c2", name: "bash", args: { command: "later" } });
		render(detail(working()));
		await waitFor(() => expect(screen.getAllByTestId("harness-tool-card")).toHaveLength(2));
		expect(screen.getAllByTestId("harness-tool-card").map((node) => [node.dataset.tool, node.dataset.state])).toEqual([["read", "done"], ["bash", "running"]]);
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

	it("shows a delivered result by how it ended, with its answer or its error", () => {
		const cases: [Partial<HarnessSubagentPart>, Partial<HarnessSubagentSummary>, string][] = [
			[{}, {}, "Done"],
			[{ error: "overloaded" }, { outcome: "error" }, "Failed"],
			[{ stopCause: "wall-deadline" }, { outcome: "aborted" }, "Timed out"],
			[{ stopCause: "idle-deadline" }, { outcome: "aborted" }, "Timed out"],
			[{ stopCause: "user-aborted" }, { outcome: "aborted" }, "Stopped"],
			[{}, { outcome: "interrupted" }, "Interrupted"],
		];
		for (const [part, facts, word] of cases) {
			const { unmount } = render(resultCard(result(part, facts)));
			expect(screen.getByTestId("harness-subagent-verdict")).toHaveTextContent(word);
			fireEvent.click(screen.getByRole("button", { name: /^Subagent scan logs/ }));
			expect(screen.getByTestId("harness-subagent-answer")).toHaveTextContent("the bug is in x.ts");
			if (part.error) expect(screen.getByTestId("harness-subagent-error")).toHaveTextContent("overloaded");
			else expect(screen.queryByTestId("harness-subagent-error")).toBeNull();
			unmount();
		}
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

	it("gives old cards that share a repeated id their own open state and their own child's steps (review 2679 W1)", async () => {
		request.getHarnessSubagentTranscript.mockImplementation(async ({ entryId }: { entryId?: string }) => ({
			truncated: false,
			messages: [{ id: "a", at: "x", role: "assistant", blocks: [{ kind: "tool", id: "k1", name: "bash", args: { command: `echo FROM-${entryId}` }, result: { text: "", isError: false } }] }],
		}));
		function SharedOpen({ children }: { children: ReactNode }) {
			const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
			const toggle = (key: string) => setOpen((current) => (current.has(key) ? new Set([...current].filter((k) => k !== key)) : new Set([...current, key])));
			return <OpenToolsContext.Provider value={{ open, toggle }}>{children}</OpenToolsContext.Provider>;
		}
		const old = (entryId: string, label: string) => stored({ subagentId: "subagent-1", entryId, cardId: `entry:${entryId}`, label });
		render(
			<I18nProvider>
				<SharedOpen>
					<SubagentCard {...props} id="" result={old("r2", "child A")} state="done" />
					<SubagentCard {...props} id="" result={old("r3", "child B")} state="done" />
				</SharedOpen>
			</I18nProvider>,
		);
		const [a, b] = screen.getAllByTestId("harness-subagent");
		fireEvent.click(within(a).getByRole("button", { name: /child A/ }));
		expect(within(a).getByRole("button", { name: /child A/ })).toHaveAttribute("aria-expanded", "true");
		expect(within(b).getByRole("button", { name: /child B/ })).toHaveAttribute("aria-expanded", "false");
		expect(await within(a).findByText(/FROM-r2/)).toBeInTheDocument();
		fireEvent.click(within(b).getByRole("button", { name: /child B/ }));
		expect(await within(b).findByText(/FROM-r3/)).toBeInTheDocument();
		expect(request.getHarnessSubagentTranscript.mock.calls.map(([params]) => params)).toEqual([
			{ projectId: "p1", taskId: "t1", subagentId: "subagent-1", entryId: "r2" },
			{ projectId: "p1", taskId: "t1", subagentId: "subagent-1", entryId: "r3" },
		]);
	});

	it("never lets a stored call with no summary borrow a running child of the same call id (review 2679 N2)", () => {
		act(() => started("run-2:sub:1", "call_1", "run-2"));
		render(card({ result: { text: "Provider error", isError: true }, state: "failed" }));
		expect(screen.getByTestId("harness-subagent")).not.toHaveAttribute("data-subagent-id");
		expect(screen.queryByText("Read-only")).not.toBeInTheDocument();
	});

	it("says how long it ran in the locale's own units", () => {
		expect(formatSubagentDuration(2400, "en")).toBe("2 sec");
		expect(formatSubagentDuration(600_000, "en")).toBe("10 min");
		expect(formatSubagentDuration(41_000, "ru")).toBe("41 с");
		expect(formatSubagentDuration(600_000, "ru")).toBe("10 мин");
		expect(formatSubagentDuration(0, "en")).toBe("0 sec");
	});

	it("draws each card from its own block's result when old sessions repeat an id (review 2676 R1)", () => {
		render(
			<I18nProvider>
				<SubagentCard {...props} id="call_a" result={stored({ subagentId: "subagent-1", label: "second" })} state="done" />
				<SubagentCard {...props} id="call_b" result={stored({ subagentId: "subagent-1", label: "third", outcome: "aborted" })} state="done" />
			</I18nProvider>,
		);
		const cards = screen.getAllByTestId("harness-subagent");
		expect(cards.map((card) => [card.getAttribute("data-tool-call-id"), card.getAttribute("data-subagent-id"), within(card).getByTestId("harness-subagent-label").textContent, card.getAttribute("data-state")])).toEqual([
			["call_a", "subagent-1", "second", "done"],
			["call_b", "subagent-1", "third", "stopped"],
		]);
	});

	it("shows the answer without the usage line the model gets, and no answer when only that line is left", async () => {
		expect(subagentAnswer('found it\n\nThe subagent did not finish (aborted).\n\n[subagent "x" · aborted · 3 s · 1 in / 1 out tokens]')).toBe("found it\n\nThe subagent did not finish (aborted).");
		expect(subagentAnswer('\n\n[subagent "x" · settled · 3 s]')).toBe("");
		expect(subagentAnswer("an answer that mentions [subagent \"x\"] mid-line\nand goes on")).toBe("an answer that mentions [subagent \"x\"] mid-line\nand goes on");
		request.getHarnessSubagentTranscript.mockResolvedValue(null);
		render(card({ result: { ...stored(), text: '\n\n[subagent "scan logs" · settled · 2 s]' }, state: "done" }));
		fireEvent.click(screen.getByRole("button", { name: /^Subagent scan logs/ }));
		// A child stopped before it wrote its file ran nothing: that is not a failure.
		expect(await screen.findByText("No steps were recorded.")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-subagent-answer")).not.toBeInTheDocument();
	});

	it("says so when its steps cannot be read", async () => {
		request.getHarnessSubagentTranscript.mockRejectedValue(new Error("boom"));
		render(card({ result: stored(), state: "done" }));
		fireEvent.click(screen.getByRole("button", { name: /^Subagent scan logs/ }));
		expect(await screen.findByText("Couldn’t load its steps.")).toBeInTheDocument();
		// The host's message may name a path: it goes to the log, never into the view (review 2679 N3).
		expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
		request.getHarnessSubagentTranscript.mockResolvedValue({ messages: [], truncated: false });
		fireEvent.click(screen.getByTestId("harness-subagent-retry"));
		expect(await screen.findByText("No steps were recorded.")).toBeInTheDocument();
		expect(request.getHarnessSubagentTranscript).toHaveBeenCalledTimes(2);
	});

	it("is dev3's own card for a subagent call at the end of the renderer chain", () => {
		render(
			<I18nProvider>
				<ToolCardChain {...props} result={stored()} state="done" />
				<ToolCardChain {...props} id="b1" name="bash" args={{ command: "ls" }} state="done" />
			</I18nProvider>,
		);
		expect(screen.getAllByTestId("harness-subagent")).toHaveLength(1);
		expect(screen.getAllByTestId("harness-tool-card")).toHaveLength(1);
	});

	it("is a line where the call started its child, before and after the launch is acknowledged", () => {
		render(
			<I18nProvider>
				<ToolCardChain {...props} />
				<ToolCardChain {...props} id="call_2" result={{ text: "started", isError: false, subagentStarted: { handle: "s2", subagentId: "run-1:sub:2", label: "read docs", role: "worker" } }} state="done" />
			</I18nProvider>,
		);
		expect(screen.queryByTestId("harness-subagent")).toBeNull();
		const [starting, launched] = screen.getAllByTestId("harness-subagent-launch");
		expect(starting).toHaveTextContent("scan logs");
		expect(launched).toHaveTextContent("Started subagent");
		expect(launched).toHaveTextContent("read docs");
		expect(launched).toHaveAttribute("data-subagent-id", "run-1:sub:2");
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

	it("says Default for the model's own effort, Auto when dev3 chose the account, and that a replacement was for once", () => {
		const { rerender } = render(detail(working({ route: { ...route, thinkingLevel: null, auto: true } })));
		expect(facts()).toEqual(["Scout", "Model M (fake/m)", "fake · “me@example.com” · Auto", "Default"]);
		rerender(detail(working({ route: { ...route, from: "attempt" } })));
		expect(facts()[2]).toBe("fake · “me@example.com” · for this attempt only");
	});

	it("reads no steps of one whose executor is not settled, and says so", () => {
		render(detail(working({ state: "setup", model: null })));
		expect(screen.getByTestId("harness-subagent-verdict")).toHaveTextContent("Getting ready");
		expect(facts()).toEqual(["Scout"]);
		expect(request.getHarnessSubagentTranscript).not.toHaveBeenCalled();
	});

	it("shows a result from before roles had accounts with what it knows", () => {
		render(resultCard(result()));
		fireEvent.click(screen.getByRole("button", { expanded: false }));
		expect(facts().slice(0, 2)).toEqual(["Worker", "m (fake/m)"]);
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

	it("offers it with the reason on a failed, timed-out or interrupted result, without opening the card, and on no other", () => {
		const { rerender } = render(resultCard(failed()));
		expect(screen.getByTestId("harness-subagent-failure")).toHaveTextContent("402 out of budget");
		expect(button()).toHaveAccessibleName("Restart subagent “scan logs”");
		for (const part of [failed({ stopCause: "wall-deadline" }, { outcome: "aborted" }), failed({}, { outcome: "interrupted" })]) {
			rerender(resultCard(part));
			expect(button()).toBeInTheDocument();
		}
		for (const part of [result(), failed({ stopCause: "user-aborted" }, { outcome: "aborted" }), failed({}, { outcome: "aborted" })]) {
			rerender(resultCard(part));
			expect(screen.queryByTestId("harness-subagent-failure")).toBeNull();
		}
	});

	it("puts why no account could run it in the user's words, not the agent's", () => {
		render(resultCard(failed({ error: "No worker could run: its account is signed out" }, { problem: { code: "signed-out", account: "me@example.com", provider: "anthropic" } })));
		expect(screen.getByTestId("harness-subagent-error")).toHaveTextContent("me@example.com is signed out of");
		expect(screen.queryByText(/No worker could run/)).toBeNull();
	});

	it("names a refusal in the user's words, with the time its provider gave", () => {
		render(resultCard(failed({ error: "429 {\"type\":\"usage_limit_reached\"}" }, { failure: { kind: "usage-limit", provider: "anthropic", credential: "oauth", phase: "before-reply", retryAt: "2099-01-05T10:00:00.000Z" } })));
		expect(screen.getByTestId("harness-subagent-error")).toHaveTextContent(/^Claude usage limit reached\. Try again after .+\.$/);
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

	it("says so when another window asked first, or the request fails", async () => {
		request.restartHarnessSubagent.mockResolvedValueOnce({ restarted: false }).mockRejectedValueOnce(new Error("offline"));
		render(withRestarted([], failed()));
		fireEvent.click(button());
		await waitFor(() => expect(toasts.info).toHaveBeenCalledWith("You already asked for this."));
		fireEvent.click(button());
		await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Couldn’t ask for a restart: offline"));
	});
});

describe("SubagentCard: the answer as a reply", () => {
	const fence = (html: string) => `\`\`\`dev3\n${html}\n\`\`\``;
	const answer = [
		"**Found it** in `x.ts`:",
		"- `parse()` drops the last token",
		"- *fix:* loop to `<=`",
		"| File | Line |\n| --- | --- |\n| x.ts | 42 |",
		"```ts\nconst y = 1;\n```",
		fence(`<div class="card fixed inset-0"><span class="pill success">passed</span><script>alert(1)</script></div>`),
		`<img src="https://example.com/x.png" onerror="alert(1)"> stays text`,
		'[subagent "scan logs" · fake/m]',
	].join("\n\n");
	const open = (text: string) => {
		render(card({ result: { text, isError: false, subagent: summary }, state: "done" }));
		fireEvent.click(screen.getByRole("button", { name: /^Subagent scan logs/ }));
		return screen.getByTestId("harness-subagent-answer");
	};

	it("renders Markdown, code, a table and a sanitized dev3 card, never the raw marks", async () => {
		const box = open(answer);
		expect(within(box).getByText("Found it").tagName).toBe("STRONG");
		expect(within(box).getByText("fix:").tagName).toBe("EM");
		expect(within(box).getAllByRole("listitem")).toHaveLength(2);
		expect(within(box).getByText("parse()").tagName).toBe("CODE");
		expect(within(box).getByTestId("harness-reply-table")).toHaveTextContent("x.ts42");
		expect(within(box).getByTestId("harness-reply-code")).toHaveAttribute("data-language", "typescript");
		const block = await within(box).findByTestId("harness-ui-block");
		expect(within(block).getByText("passed")).toHaveClass("pill", "success");
		expect(block.querySelector(".card")!.className).toBe("card");
		expect(block.querySelector("script")).toBeNull();
		// Raw HTML stays literal text: nothing to load, nothing to run.
		expect(box.querySelector("img")).toBeNull();
		expect(box).toHaveTextContent('<img src="https://example.com/x.png" onerror="alert(1)"> stays text');
		expect(box.textContent).not.toMatch(/\*\*|```|^- /m);
		// The usage line the tool adds for the model stays out.
		expect(box).not.toHaveTextContent("[subagent");
		expect(within(box).getByTestId("harness-reply-markdown")).toHaveClass("dev3-reply-compact", "text-xs", "text-fg-2");
	});

	it("keeps the fallbacks: an empty dev3 fence shows its source, an html fence stays code", () => {
		const box = open(`${fence("   ")}\n\n\`\`\`html\n<div class="card">not a block</div>\n\`\`\``);
		expect(within(box).getByTestId("harness-ui-block-fallback")).toHaveAttribute("data-reason", "empty");
		expect(within(box).queryByTestId("harness-ui-block")).toBeNull();
		expect(within(box).getByTestId("harness-reply-code")).toHaveAttribute("data-language", "html");
		expect(within(box).getByTestId("harness-reply-code")).toHaveTextContent('<div class="card">not a block</div>');
	});

	it("stays inside a narrow card: the answer box shrinks and scrolls, wide content scrolls in its own frame", () => {
		const box = open(answer);
		expect(box).toHaveClass("min-w-0", "max-h-80", "overflow-auto");
		expect(within(box).getByTestId("harness-reply-markdown")).toHaveClass("min-w-0", "dev3-pr-md");
		expect(within(box).getByTestId("harness-reply-table").closest(".dev3-reply-table-scroll")).not.toBeNull();
		expect(within(box).getByTestId("harness-reply-code").closest(".dev3-reply-md")).not.toBeNull();
	});
});

describe("what its agent wrote to it", () => {
	it("shows it in the call's step, in the subagent's own view and in a run that goes on", () => {
		const call = (args: Record<string, unknown>, act: Partial<NonNullable<HarnessToolResult["subagentStarted"]>>) => (
			<I18nProvider>
				<ToolCardChain {...props} state="done" args={args} result={{ text: "", isError: false, subagentStarted: { subagentId: "run-1:sub:1", handle: "sub-00000001", label: "scan logs", role: "worker", ...act } }} />
			</I18nProvider>
		);
		const view = render(call({ to: "sub-00000001", task: "port 4242" }, { act: "message" }));
		expect(screen.getByTestId("harness-subagent-launch")).toHaveAttribute("data-act", "message");
		expect(screen.getByTestId("harness-subagent-words")).toHaveTextContent("port 4242");
		view.rerender(detail(working({ messages: ["port 4242", "host b"] })));
		expect(within(screen.getByTestId("harness-subagent-messages")).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["port 4242", "host b"]);
		view.rerender(resultCard(result({ stopCause: "agent-stopped" }, { outcome: "aborted", run: 2 })));
		expect(screen.getByTestId("harness-subagent")).toHaveAttribute("data-state", "stopped-by-agent");
		expect(screen.getByTestId("harness-subagent-run")).toHaveTextContent("2");
	});
});
