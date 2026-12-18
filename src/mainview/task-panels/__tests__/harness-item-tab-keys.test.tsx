import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HarnessBlock, HarnessConversation, HarnessConversationEvent } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { itemPanelId } from "../../harness/item-tabs";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { getTaskDock, openTaskPanel } from "../dock-store";
import { installTaskPanelBuiltins } from "./install-builtins";

const request = vi.hoisted(() => ({
	getHarnessConversation: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
	readFilePreview: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

installImmediateIntersectionObserver();

const ids = { projectId: "p1", taskId: "t1" };
type EventBody = HarnessConversationEvent extends infer E ? (E extends unknown ? Omit<E, "projectId" | "taskId"> : never) : never;

function conversation(messages: HarnessConversation["messages"] = []): HarnessConversation {
	return {
		messages,
		truncated: false,
		runningRunId: null,
		runningMessage: null,
		interrupted: false,
		newerVersion: false,
		queued: 0,
		question: null,
		approval: null,
		extensionFailure: null,
		unsentTurn: null,
		composer: { account: { id: "acc-1", label: "Work", email: null, signedIn: true, status: "ready" }, choice: { accountId: "acc-1", model: { provider: "fake", id: "m" }, thinkingLevel: null } },
	} as HarnessConversation;
}

const reply = (id: string, blocks: HarnessBlock[]) => ({ id, role: "assistant" as const, at: "", blocks });
const bash = (id: string, command: string, output: string): HarnessBlock => ({ kind: "tool", id, name: "bash", args: { command }, result: { text: output, isError: false } });

function push(event: EventBody) {
	act(() => {
		window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { ...ids, ...event } }));
	});
}

function renderScreen() {
	render(
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace="t1" className="relative flex">
				<HarnessConversationView {...ids} navigate={vi.fn()} />
				<TaskDock taskId="t1" covered={false} canDock dev3 paneWidth={1600} />
			</div>
		</I18nProvider>,
	);
}

function row(command: string): HTMLButtonElement {
	const card = screen.getAllByTestId("harness-tool-card").find((node) => node.textContent?.includes(command));
	if (!card) throw new Error(`no row for ${command}`);
	return within(card).getAllByRole("button")[0] as HTMLButtonElement;
}

beforeEach(async () => {
	localStorage.clear();
	localStorage.setItem("dev3-locale", "en");
	request.getHarnessConversation.mockReset().mockResolvedValue(conversation());
	request.listHarnessModels.mockResolvedValue([]);
	request.listHarnessSkills.mockResolvedValue([]);
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
	await installTaskPanelBuiltins();
});

describe("item tab keys (review 2684 delta W1)", () => {
	it("gives rows that repeat a call id in two messages a tab each", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation([reply("a1", [bash("call_0", "make one", "first")]), reply("a2", [bash("call_0", "make two", "second")])]));
		renderScreen();
		await screen.findAllByTestId("harness-tool-card");
		fireEvent.click(row("make one"));
		fireEvent.click(row("make two"));
		expect(getTaskDock("t1").open.filter((id) => id.includes("harness-item"))).toEqual([itemPanelId("t1", "m:a1/call_0"), itemPanelId("t1", "m:a2/call_0")]);
		expect(row("make one").hasAttribute("aria-current")).toBe(false);
		expect(row("make two").getAttribute("aria-current")).toBe("true");
		const outputs = screen.getAllByTestId("harness-item-panel").map((panel) => panel.textContent ?? "");
		expect(outputs.some((text) => text.includes("first") && !text.includes("second"))).toBe(true);
		expect(outputs.some((text) => text.includes("second") && !text.includes("first"))).toBe(true);
	});

	it("moves a tab opened on the live turn to its stored message in place, and keeps following the call", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		openTaskPanel("t1", "builtin:session-panel", { activate: false });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));
		const live = itemPanelId("t1", "run:run-1/b");
		expect(getTaskDock("t1").active).toBe(live);
		openTaskPanel("t1", "ext:probe", { activate: false });
		const position = getTaskDock("t1").open.indexOf(live);
		expect(position).toBeLessThan(getTaskDock("t1").open.length - 1);

		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }, reply("a1", [bash("b", "make", "built")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		const stored = itemPanelId("t1", "m:a1/b");
		await waitFor(() => expect(getTaskDock("t1").active).toBe(stored));
		expect(getTaskDock("t1").open.indexOf(stored)).toBe(position);
		expect(getTaskDock("t1").open).not.toContain(live);
		await waitFor(() => expect(screen.getAllByTestId("harness-item-panel").some((panel) => panel.textContent?.includes("built"))).toBe(true));
		expect(row("make").getAttribute("aria-current")).toBe("true");
	});
});
