import { fireEvent, render, screen, within } from "@testing-library/react";
import type { HarnessSubagentSummary, HarnessToolResult } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import type { ToolCardProps } from "../../harness/HarnessBlocks";
import { ItemScopeContext, itemPanelId, subagentItemId } from "../../harness/item-tabs";
import { SubagentCard } from "../../harness/SubagentCard";
import { _resetSubagentLive } from "../../harness/subagent-live";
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
		expect(getTaskDock("t1").recent[0]).toBe(panelId);
		expect(header("scan logs").getAttribute("aria-current")).toBe("true");
		expect(header("scan logs").hasAttribute("aria-expanded")).toBe(false);
		screen.getByRole("tab", { name: "Subagent · scan logs" });
		const panel = screen.getByTestId("harness-item-panel");
		expect(within(panel).getByTestId("harness-subagent-answer").textContent).toBe("the bug is in x.ts");
		const step = await within(panel).findByTestId("harness-tool-card");
		fireEvent.click(within(step).getAllByRole("button")[0]);
		expect(getTaskDock("t1").recent[0]).toBe(panelId);
		expect(within(step).getByTestId("harness-tool-body").textContent).toContain("x.ts:3");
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
});
