import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { HarnessActiveSubagent, HarnessConversationEvent, HarnessSubagentPart, HarnessSubagentSummary, HarnessToolResult } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import type { ToolCardProps } from "../../harness/HarnessBlocks";
import { childItemId, ItemScopeContext, itemPanelId, publishHarnessItem, subagentItemId } from "../../harness/item-tabs";
import { SubagentCard, SubagentResultCard, subagentResultItem } from "../../harness/SubagentCard";
import { SubagentStrip } from "../../harness/SubagentStrip";
import { _resetSubagentLive, applySubagentEvent } from "../../harness/subagent-live";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { getTaskDock } from "../dock-store";
import { installTaskPanelBuiltins } from "./install-builtins";

const request = vi.hoisted(() => ({ getHarnessSubagentTranscript: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const ids = { projectId: "p1", taskId: "t1" };
const usage = { input: 1200, output: 340, cacheRead: 0, cacheWrite: 0, cost: 0.5, priced: true, billing: "api" as const };
const summary: HarnessSubagentSummary = { subagentId: "run-1:sub:1", cardId: "run-1:sub:1", label: "scan logs", role: "worker", model: "fake/m", modelLabel: null, outcome: "settled", usage, durationMs: 2400, notRun: 0 };
const props: ToolCardProps = { id: "call_1", name: "subagent", args: { task: "find the bug", label: "scan logs" }, state: "done", ...ids };
const stored = (over: Partial<HarnessSubagentSummary> = {}, text = "the bug is in x.ts"): HarnessToolResult => ({ text, isError: false, subagent: { ...summary, ...over } });

const part: HarnessSubagentPart = { kind: "subagent", handle: "s1", toolCallId: "call_1", answer: "the bug is in x.ts", subagent: { ...summary, notRun: 2 } };
const active: HarnessActiveSubagent = { handle: "s1", subagentId: "run-1:sub:1", label: "scan logs", role: "worker", toolCallId: "call_1", state: "running", model: null, modelLabel: null, task: "find the bug", startedAt: "2026-12-18T00:00:00.000Z" };

function ChildScreen({ child, result }: { child?: HarnessActiveSubagent; result?: HarnessSubagentPart }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace="t1" className="relative flex">
				<div>
					{result && <SubagentResultCard part={result} {...ids} />}
					<SubagentStrip active={child ? [child] : []} {...ids} tight={false} onEmpty={() => {}} />
				</div>
				<TaskDock taskId="t1" covered={false} canDock dev3 paneWidth={1600} />
			</div>
		</I18nProvider>
	);
}

type Card = ToolCardProps & { scope?: string };

function Screen({ cards }: { cards: readonly Card[] }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace="t1" className="relative flex">
				<div data-testid="chat">
					{cards.map(({ scope = null, ...card }, index) => (
						<ItemScopeContext.Provider key={index} value={scope}>
							<SubagentCard {...card} />
						</ItemScopeContext.Provider>
					))}
				</div>
				<TaskDock taskId="t1" covered={false} canDock dev3 paneWidth={1600} />
			</div>
		</I18nProvider>
	);
}

function header(label: string): HTMLButtonElement {
	const card = screen.getAllByTestId("harness-subagent").find((node) => node.textContent?.includes(label));
	if (!card) throw new Error(`no card ${label}`);
	return within(card).getAllByRole("button")[0] as HTMLButtonElement;
}

beforeEach(async () => {
	localStorage.clear();
	localStorage.setItem("dev3-locale", "en");
	_resetSubagentLive();
	request.getHarnessSubagentTranscript.mockReset().mockResolvedValue({ messages: [], truncated: false });
	await installTaskPanelBuiltins();
});

describe("a subagent card as a dock tab", () => {
	it("opens as a tab keyed by its call, reads its steps there, and opens its steps in place", async () => {
		request.getHarnessSubagentTranscript.mockResolvedValue({
			truncated: false,
			messages: [{ id: "a", at: "x", role: "assistant", blocks: [{ kind: "tool", id: "c1", name: "bash", args: { command: "grep -r bug" }, result: { text: "x.ts:3", isError: false } }] }],
		});
		render(<Screen cards={[{ ...props, result: stored() }]} />);
		fireEvent.click(header("scan logs"));
		const panelId = itemPanelId("t1", subagentItemId("call_1"));
		expect(getTaskDock("t1").active).toBe(panelId);
		expect(header("scan logs").getAttribute("aria-current")).toBe("true");
		expect(header("scan logs").hasAttribute("aria-expanded")).toBe(false);
		screen.getByRole("tab", { name: "Subagent · scan logs" });
		const panel = screen.getByTestId("harness-item-panel");
		expect(within(panel).getByTestId("harness-subagent-answer").textContent).toBe("the bug is in x.ts");
		const step = await within(panel).findByTestId("harness-tool-card");
		fireEvent.click(within(step).getAllByRole("button")[0]);
		expect(getTaskDock("t1").active).toBe(panelId);
		expect(within(step).getByTestId("harness-tool-body").textContent).toContain("x.ts:3");
	});

	it("shows the answer in its tab as a reply: Markdown and a dev3 card, full height, no raw marks", async () => {
		const text = "**Found it** in `x.ts`:\n\n- one\n- two\n\n```dev3\n<div class=\"card\"><span class=\"pill success\">passed</span></div>\n```";
		render(<Screen cards={[{ ...props, result: stored({}, text) }]} />);
		fireEvent.click(header("scan logs"));
		const answer = within(screen.getByTestId("harness-item-panel")).getByTestId("harness-subagent-answer");
		expect(within(answer).getByText("Found it").tagName).toBe("STRONG");
		expect(within(answer).getByText("x.ts").tagName).toBe("CODE");
		expect(within(answer).getAllByRole("listitem")).toHaveLength(2);
		expect(within(await within(answer).findByTestId("harness-ui-block")).getByText("passed")).toHaveClass("pill", "success");
		expect(answer.textContent).not.toMatch(/\*\*|`|dev3/);
		// The tab has the height for all of it and the pane's width: it scrolls with the panel, never on its own.
		expect(answer).toHaveClass("min-w-0");
		expect(answer).not.toHaveClass("max-h-80");
	});

	it("gives cards whose parents repeat a call id in two messages their own tabs and their own child (review 2684 delta W1)", async () => {
		request.getHarnessSubagentTranscript.mockImplementation(async ({ subagentId }: { subagentId: string }) => ({
			truncated: false,
			messages: [{ id: "a", at: "x", role: "assistant", blocks: [{ kind: "tool", id: "k1", name: "bash", args: { command: `echo FROM-${subagentId}` }, result: { text: "", isError: false } }] }],
		}));
		const child = (subagentId: string, label: string) => stored({ subagentId, cardId: subagentId, label }, `answer of ${label}`);
		render(<Screen cards={[{ ...props, id: "call_0", scope: "m:a1", result: child("run-1:sub:1", "child A") }, { ...props, id: "call_0", scope: "m:a2", result: child("run-2:sub:1", "child B") }]} />);
		fireEvent.click(header("child A"));
		fireEvent.click(header("child B"));
		expect(getTaskDock("t1").open).toEqual([itemPanelId("t1", subagentItemId("m:a1/call_0")), itemPanelId("t1", subagentItemId("m:a2/call_0"))]);
		expect(header("child A").hasAttribute("aria-current")).toBe(false);
		expect(header("child B").getAttribute("aria-current")).toBe("true");
		const panels = screen.getAllByTestId("harness-item-panel");
		expect(panels.some((panel) => panel.textContent?.includes("answer of child A") && !panel.textContent.includes("child B"))).toBe(true);
		const front = panels.find((panel) => panel.textContent?.includes("answer of child B"));
		expect(await within(front!).findByText(/FROM-run-2:sub:1/)).toBeInTheDocument();
	});

	it("gives old cards that repeat both ids their own tabs by their message (review 2679 W1)", () => {
		const old = (entryId: string, label: string) => stored({ subagentId: "subagent-1", entryId, cardId: `entry:${entryId}`, label }, `answer of ${label}`);
		render(<Screen cards={[{ ...props, scope: "m:r1", result: old("r2", "child A") }, { ...props, scope: "m:r3", result: old("r4", "child B") }]} />);
		fireEvent.click(header("child A"));
		fireEvent.click(header("child B"));
		expect(getTaskDock("t1").open).toEqual([itemPanelId("t1", subagentItemId("m:r1/call_1")), itemPanelId("t1", subagentItemId("m:r3/call_1"))]);
	});

	it("shows a bidi override in its label as an escape in the tab title (review 2684 N1)", () => {
		render(<Screen cards={[{ ...props, result: stored({ label: "scan\u202Elogs" }) }]} />);
		fireEvent.click(header("scan"));
		expect(screen.getByRole("tab").textContent).toBe("Subagent · scan⟨U+202E⟩logs");
	});

	it("opens a child at work from the strip, follows it live, and keeps that one tab for its result", () => {
		const view = render(<ChildScreen child={active} />);
		const panelId = itemPanelId("t1", childItemId("run-1:sub:1"));
		act(() => applySubagentEvent({ ...ids, runId: "child-run", kind: "subagent-started", ...active } as HarnessConversationEvent));
		fireEvent.click(screen.getByTestId("harness-active-details"));
		expect(getTaskDock("t1").active).toBe(panelId);
		expect(screen.getByTestId("harness-active-details")).toHaveAttribute("aria-current", "true");
		expect(screen.queryByTestId("harness-active-body")).toBeNull();
		const panel = screen.getByTestId("harness-item-panel");
		act(() => applySubagentEvent({ ...ids, runId: "child-run", kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "k9", name: "read", args: { path: "a.ts" } } as HarnessConversationEvent));
		expect(within(panel).getByTestId("harness-tool-card").getAttribute("data-tool")).toBe("read");
		expect(within(panel).getByTestId("harness-subagent-stop")).toBeInTheDocument();
		expect(within(panel).queryByTestId("harness-subagent-answer")).toBeNull();
		expect(request.getHarnessSubagentTranscript).not.toHaveBeenCalled();

		view.rerender(<ChildScreen result={part} />);
		act(() => publishHarnessItem(panelId, { ...subagentResultItem(part, "p1", "t1"), id: childItemId("run-1:sub:1"), kind: "subagent", callId: "call_1" }));
		expect(within(panel).getByTestId("harness-subagent-answer").textContent).toBe("the bug is in x.ts");
		expect(within(panel).getByTestId("harness-subagent-usage").textContent).toContain("1.2k in");
		expect(within(panel).getByTestId("harness-subagent-not-run")).toBeTruthy();
		expect(within(panel).queryByTestId("harness-subagent-stop")).toBeNull();
		expect(header("scan logs").getAttribute("aria-current")).toBe("true");
		fireEvent.click(header("scan logs"));
		expect(getTaskDock("t1").open).toEqual([panelId]);
	});
});
