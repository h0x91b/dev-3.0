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
import { _resetComposerImages } from "../../harness/composer-images";
import { _resetComposerPastes } from "../../harness/composer-pastes";

const request = vi.hoisted(() => ({
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
	readFilePreview: vi.fn(),
	readHarnessMessageImage: vi.fn(),
	readHarnessPastedText: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

installImmediateIntersectionObserver();

const ids = { projectId: "p1", taskId: "t1" };
type EventBody = HarnessConversationEvent extends infer E ? (E extends unknown ? Omit<E, "projectId" | "taskId"> : never) : never;

function conversation(messages: HarnessConversation["messages"] = []): HarnessConversation {
	return {
		messages,
		truncated: false, sessionId: "session-1",
		runningRunId: null,
		runningMessage: null,
		interrupted: false,
		newerVersion: false,
		queued: 0,
		questions: { open: [], settled: [] },
		approval: null,
		extensionFailure: null,
		unsentTurn: null,
		runStats: {},
		composer: { account: { id: "acc-1", label: "Work", signedIn: true, status: "ready" }, choice: { accountId: "acc-1", model: { provider: "fake", id: "m" }, thinkingLevel: null } },
	} as unknown as HarnessConversation;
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
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
	await installTaskPanelBuiltins();
	_resetComposerImages();
	_resetComposerPastes();
	request.readHarnessMessageImage.mockReset().mockImplementation(async ({ index }: { index: number }) => ({ dataUrl: index === 0 ? "data:image/png;base64,aW1n" : null }));
	request.readHarnessPastedText.mockReset().mockImplementation(async ({ index }: { index: number }) => ({ text: index === 0 ? "pasted body\nsecond line" : null }));
});

describe("item tab keys (review 2684 delta W1)", () => {
	it("gives rows that repeat a call id in two messages a tab each", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation([reply("a1", [bash("call_0", "make one", "first")]), reply("a2", [bash("call_0", "make two", "second")])]));
		renderScreen();
		await screen.findAllByTestId("harness-tool-card");
		// Both messages hold calls alone, so they share one step (review 2723 W3): unfold it first.
		fireEvent.click(screen.getByTestId("harness-tool-group-toggle"));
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
});

describe("item tabs and rows by run (review 2687 W2 and delta W1)", () => {
	const T = (minute: number) => `2026-12-18T10:${String(minute).padStart(2, "0")}:00.000Z`;
	const user = (id: string, text: string, minute: number) => ({ id, role: "user" as const, text, at: T(minute) });
	const stamped = (id: string, minute: number, blocks: HarnessBlock[]) => ({ ...reply(id, blocks), at: T(minute) });
	const panelText = () => screen.getAllByTestId("harness-item-panel").map((panel) => panel.textContent ?? "");
	const running = (over: Partial<HarnessConversation>, messages: HarnessConversation["messages"]) => ({ ...conversation(messages), runningMessage: [], ...over }) as HarnessConversation;

	it("settles a failed run's tab once a queued run is already running, and never carries it onto that run's row", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-A", kind: "turn-started", prompt: "first", at: T(5) });
		push({ runId: "run-A", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo A" } });
		push({ runId: "run-A", kind: "tool-progress", toolCallId: "b", tail: "A half" });
		fireEvent.click(row("echo A"));
		const tabA = itemPanelId("t1", "run:run-A/b");

		request.getHarnessConversation.mockResolvedValue(running({ runningRunId: "run-B" }, [user("uA", "first", 5), user("uB", "second", 7)]));
		push({ runId: "run-A", kind: "turn-ended", outcome: "failed", error: "boom" });
		push({ runId: "run-B", kind: "turn-started", prompt: "second", at: T(7) });
		await waitFor(() => expect(panelText().join("")).toContain("No result"));
		expect(panelText().join("")).toContain("A half");

		push({ runId: "run-B", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo B" } });
		request.getHarnessConversation.mockResolvedValue(conversation([user("uA", "first", 5), user("uB", "second", 7), stamped("aB", 8, [bash("b", "echo B", "B OUTPUT")])]));
		push({ runId: "run-B", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(screen.getAllByTestId("harness-tool-card").some((card) => card.textContent?.includes("echo B"))).toBe(true));
		await act(async () => {});
		expect(getTaskDock("t1").open).toContain(tabA);
		expect(getTaskDock("t1").open).not.toContain(itemPanelId("t1", "m:aB/b"));
		const text = panelText().join(" | ");
		expect(text).not.toContain("B OUTPUT");
		expect(text).toContain("No result");
	});

	it("carries a tab of the run that stored the call, not of an earlier run with the same id", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation([user("u0", "first", 0), stamped("a0", 1, [bash("b", "echo OLD", "old")])]));
		renderScreen();
		await screen.findAllByTestId("harness-tool-card");
		push({ runId: "run-1", kind: "turn-started", prompt: "again", at: T(5) });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo NEW" } });
		fireEvent.click(row("echo NEW"));
		request.getHarnessConversation.mockResolvedValue(conversation([user("u0", "first", 0), stamped("a0", 1, [bash("b", "echo OLD", "old")]), user("u1", "again", 5), stamped("a1", 6, [bash("b", "echo NEW", "new output")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").active).toBe(itemPanelId("t1", "m:a1/b")));
		expect(getTaskDock("t1").open).not.toContain(itemPanelId("t1", "m:a0/b"));
	});
});
