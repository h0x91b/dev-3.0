import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HarnessBlock, HarnessConversation, HarnessConversationEvent } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { itemPanelId } from "../../harness/item-tabs";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { getTaskDock, openTaskPanel, tabDomId } from "../dock-store";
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

	it("moves focus to the carried tab when it was on the live tab (review 2687 W1)", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"), { detail: 0 });
		await waitFor(() => expect(document.activeElement?.id).toBe(tabDomId("t1", itemPanelId("t1", "run:run-1/b"))));

		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }, reply("a1", [bash("b", "make", "built")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").active).toBe(itemPanelId("t1", "m:a1/b")));
		await waitFor(() => expect(document.activeElement?.id).toBe(tabDomId("t1", itemPanelId("t1", "m:a1/b"))));
	});

	it("moves focus to the carried tab when it was inside the live tab's panel", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));
		const panel = await screen.findByTestId("harness-item-panel");
		panel.tabIndex = -1;
		panel.focus();
		expect(document.activeElement).toBe(panel);

		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }, reply("a1", [bash("b", "make", "built")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(document.activeElement?.id).toBe(tabDomId("t1", itemPanelId("t1", "m:a1/b"))));
	});

	it("leaves focus alone when it was outside the dock at the handover", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));
		const composer = screen.getByRole("textbox");
		composer.focus();

		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }, reply("a1", [bash("b", "make", "built")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").active).toBe(itemPanelId("t1", "m:a1/b")));
		expect(document.activeElement).toBe(composer);
	});

	it("carries a tab to the newest stored message holding its call", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));

		request.getHarnessConversation.mockResolvedValue(conversation([reply("a0", [bash("b", "make old", "old")]), { id: "u1", role: "user", text: "go", at: "" }, reply("a1", [bash("b", "make", "built")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").active).toBe(itemPanelId("t1", "m:a1/b")));
		expect(getTaskDock("t1").open).not.toContain(itemPanelId("t1", "m:a0/b"));
	});

	it("stops a live tab from spinning when its turn fails before the call is stored (review 2687 W3)", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		push({ runId: "run-1", kind: "tool-progress", toolCallId: "b", tail: "half way" });
		fireEvent.click(row("make"));
		const live = itemPanelId("t1", "run:run-1/b");
		await waitFor(() => expect(screen.getByTestId("harness-item-panel").textContent).toContain("Running"));

		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "failed", error: "boom" });
		await waitFor(() => expect(screen.getByTestId("harness-item-panel").textContent).toContain("No result"));
		const text = screen.getByTestId("harness-item-panel").textContent ?? "";
		expect(text).not.toContain("Running");
		expect(text).toContain("half way");
		expect(getTaskDock("t1").open).toContain(live);
	});

	it("keeps a live tab running while its turn still runs", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));
		await waitFor(() => expect(screen.getByTestId("harness-item-panel").textContent).toContain("Running"));
		push({ runId: "run-1", kind: "tool-progress", toolCallId: "b", tail: "more" });
		await waitFor(() => expect(screen.getByTestId("harness-item-panel").textContent).toContain("more"));
		expect(screen.getByTestId("harness-item-panel").textContent).toContain("Running");
	});

	it("leaves focus on another tab, or in another panel's body, at the handover", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		openTaskPanel("t1", "builtin:session-panel", { activate: false });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));
		const session = await waitFor(() => {
			const tab = document.getElementById(tabDomId("t1", "builtin:session-panel"));
			if (!tab) throw new Error("no session tab");
			return tab;
		});
		session.focus();

		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }, reply("a1", [bash("b", "make", "built")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").open).toContain(itemPanelId("t1", "m:a1/b")));
		expect(document.activeElement).toBe(session);
	});

	it("leaves focus in the body when another panel is in front at the handover", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		openTaskPanel("t1", "builtin:session-panel", { activate: false });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));
		act(() => openTaskPanel("t1", "builtin:session-panel", { activate: true }));
		const body = screen.getByTestId("task-dock-body");
		body.tabIndex = -1;
		body.focus();

		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }, reply("a1", [bash("b", "make", "built")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").open).toContain(itemPanelId("t1", "m:a1/b")));
		expect(document.activeElement).toBe(body);
	});

	it("keeps a finished call's result on its tab when the turn fails before storing it", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		push({ runId: "run-1", kind: "tool-ended", toolCallId: "b", result: { text: "all built", isError: false } });
		fireEvent.click(row("make"));
		await waitFor(() => expect(screen.getByTestId("harness-item-panel").textContent).toContain("all built"));

		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "failed", error: "boom" });
		await waitFor(() => expect(screen.queryAllByTestId("harness-tool-card")).toHaveLength(0));
		const text = screen.getByTestId("harness-item-panel").textContent ?? "";
		expect(text).toContain("all built");
		expect(text).not.toContain("No result");
	});
});
