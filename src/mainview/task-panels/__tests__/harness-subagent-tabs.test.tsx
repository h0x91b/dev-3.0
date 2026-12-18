import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { HarnessConversationEvent, HarnessSubagentSummary, HarnessToolResult } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import type { ToolCardProps } from "../../harness/HarnessBlocks";
import { itemPanelId, subagentItemId } from "../../harness/item-tabs";
import { SubagentCard } from "../../harness/SubagentCard";
import { _resetSubagentLive, applySubagentEvent } from "../../harness/subagent-live";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { getTaskDock } from "../dock-store";
import { installTaskPanelBuiltins } from "./install-builtins";

const request = vi.hoisted(() => ({ getHarnessSubagentTranscript: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const ids = { projectId: "p1", taskId: "t1" };
const usage = { input: 1200, output: 340, cacheRead: 0, cacheWrite: 0, cost: 0.5, priced: true, billing: "api" as const };
const summary: HarnessSubagentSummary = { subagentId: "run-1:sub:1", cardId: "run-1:sub:1", label: "scan logs", role: "worker", model: "fake/m", outcome: "settled", usage, durationMs: 2400, notRun: 0 };
const props: ToolCardProps = { id: "call_1", name: "subagent", args: { task: "find the bug", label: "scan logs" }, state: "done", ...ids };
const stored = (over: Partial<HarnessSubagentSummary> = {}, text = "the bug is in x.ts"): HarnessToolResult => ({ text, isError: false, subagent: { ...summary, ...over } });

function Screen({ cards }: { cards: readonly ToolCardProps[] }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace="t1" className="relative flex">
				<div data-testid="chat">
					{cards.map((card, index) => (
						<SubagentCard key={index} {...card} />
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
	it("opens as a tab keyed by its card key, reads its steps there, and opens its steps in place", async () => {
		request.getHarnessSubagentTranscript.mockResolvedValue({
			truncated: false,
			messages: [{ id: "a", at: "x", role: "assistant", blocks: [{ kind: "tool", id: "c1", name: "bash", args: { command: "grep -r bug" }, result: { text: "x.ts:3", isError: false } }] }],
		});
		render(<Screen cards={[{ ...props, result: stored() }]} />);
		fireEvent.click(header("scan logs"));
		const panelId = itemPanelId("t1", subagentItemId("run-1:sub:1"));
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

	it("gives old cards that repeat a subagent id their own tabs and their own child (review 2679 W1)", async () => {
		request.getHarnessSubagentTranscript.mockImplementation(async ({ entryId }: { entryId?: string }) => ({
			truncated: false,
			messages: [{ id: "a", at: "x", role: "assistant", blocks: [{ kind: "tool", id: "k1", name: "bash", args: { command: `echo FROM-${entryId}` }, result: { text: "", isError: false } }] }],
		}));
		const old = (entryId: string, label: string) => stored({ subagentId: "subagent-1", entryId, cardId: `entry:${entryId}`, label }, `answer of ${label}`);
		render(<Screen cards={[{ ...props, id: "", result: old("r2", "child A") }, { ...props, id: "", result: old("r3", "child B") }]} />);
		fireEvent.click(header("child A"));
		fireEvent.click(header("child B"));
		expect(getTaskDock("t1").open).toEqual([itemPanelId("t1", subagentItemId("entry:r2")), itemPanelId("t1", subagentItemId("entry:r3"))]);
		expect(header("child A").hasAttribute("aria-current")).toBe(false);
		expect(header("child B").getAttribute("aria-current")).toBe("true");
		const panels = screen.getAllByTestId("harness-item-panel");
		const front = panels.find((panel) => panel.textContent?.includes("answer of child B"));
		expect(front).toBeDefined();
		expect(await within(front!).findByText(/FROM-r3/)).toBeInTheDocument();
	});

	it("follows a running child live in its tab", () => {
		render(<Screen cards={[{ ...props, state: "running" }]} />);
		act(() => applySubagentEvent({ ...ids, runId: "run-1", kind: "subagent-started", subagentId: "run-1:sub:1", toolCallId: "call_1", label: "scan logs", role: "worker", model: null, task: "find the bug", startedAt: "2026-12-18T00:00:00.000Z" } as HarnessConversationEvent));
		fireEvent.click(header("scan logs"));
		expect(getTaskDock("t1").active).toBe(itemPanelId("t1", subagentItemId("run-1:sub:1")));
		act(() => applySubagentEvent({ ...ids, runId: "run-1", kind: "subagent-tool-started", subagentId: "run-1:sub:1", toolCallId: "k9", name: "read", args: { path: "a.ts" } } as HarnessConversationEvent));
		const panel = screen.getByTestId("harness-item-panel");
		expect(within(panel).getByTestId("harness-tool-card").getAttribute("data-tool")).toBe("read");
		expect(request.getHarnessSubagentTranscript).not.toHaveBeenCalled();
	});
});
