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
import { _resetComposerImages } from "../../harness/composer-images";
import { _resetComposerPastes } from "../../harness/composer-pastes";

const request = vi.hoisted(() => ({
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
		runStats: {},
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
	_resetComposerImages();
	_resetComposerPastes();
	request.readHarnessMessageImage.mockReset().mockImplementation(async ({ index }: { index: number }) => ({ dataUrl: index === 0 ? "data:image/png;base64,aW1n" : null }));
	request.readHarnessPastedText.mockReset().mockImplementation(async ({ index }: { index: number }) => ({ text: index === 0 ? "pasted body\nsecond line" : null }));
});

describe("image tabs (A1)", () => {
	it("opens an attached image as a dock tab named for its place, and says so when the session lost it", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "look", at: "", images: [{ index: 0, mimeType: "image/png" }, { index: 1, mimeType: "image/png" }] }]));
		renderScreen();
		const [first, second] = await screen.findAllByTestId("harness-message-image");
		fireEvent.click(first);
		const panelId = itemPanelId("t1", "image:u1/0");
		expect(getTaskDock("t1").active).toBe(panelId);
		expect(await screen.findByRole("tab", { name: /Image 1/ })).toBeInTheDocument();
		await waitFor(() => expect(screen.getByTestId("harness-image-panel").getAttribute("src")).toBe("data:image/png;base64,aW1n"));
		expect(first.getAttribute("aria-current")).toBe("true");
		// A lost image is not drawn like one still loading (review 2693 N2).
		await waitFor(() => expect(within(second).getByTestId("harness-message-image-gone")).toBeInTheDocument());
		expect(within(first).queryByTestId("harness-message-image-gone")).toBeNull();
		fireEvent.click(second);
		expect(await screen.findByText("This image is no longer in the conversation.")).toBeInTheDocument();
	});

	it("names two messages' first images apart by when each was sent (review 2693 N1)", async () => {
		const at = (hour: number) => new Date(2026, 11, 18, hour, 5).toISOString();
		request.getHarnessConversation.mockResolvedValue(
			conversation([
				{ id: "u1", role: "user", text: "one", at: at(9), images: [{ index: 0, mimeType: "image/png" }] },
				{ id: "u2", role: "user", text: "two", at: at(11), images: [{ index: 0, mimeType: "image/png" }] },
			]),
		);
		renderScreen();
		const [first, second] = await screen.findAllByTestId("harness-message-image");
		fireEvent.click(first);
		fireEvent.click(second);
		const names = (await screen.findAllByRole("tab", { name: /Image 1/ })).map((tab) => tab.textContent);
		expect(names).toHaveLength(2);
		expect(new Set(names).size).toBe(2);
		expect(names[0]).toMatch(/09:05|9:05/);
	});

	it("names apart two messages' first images sent within the same minute (review 2693 n1)", async () => {
		const at = (second: number) => new Date(2026, 11, 18, 11, 5, second).toISOString();
		request.getHarnessConversation.mockResolvedValue(
			conversation([
				{ id: "u1", role: "user", text: "one", at: at(4), images: [{ index: 0, mimeType: "image/png" }] },
				{ id: "u2", role: "user", text: "two", at: at(41), images: [{ index: 0, mimeType: "image/png" }] },
			]),
		);
		renderScreen();
		const [first, second] = await screen.findAllByTestId("harness-message-image");
		fireEvent.click(first);
		fireEvent.click(second);
		const names = (await screen.findAllByRole("tab", { name: /Image 1/ })).map((tab) => tab.textContent);
		expect(new Set(names).size).toBe(2);
		expect(names[1]).toMatch(/05:41/);
	});

	it("tells a failed read from a gone image, and retries it on click instead of opening a tab (review 2693 n2)", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "look", at: "", images: [{ index: 0, mimeType: "image/png" }] }]));
		let fail = true;
		request.readHarnessMessageImage.mockImplementation(async () => {
			if (fail) throw new Error("timed out");
			return { dataUrl: "data:image/png;base64,aW1n" };
		});
		renderScreen();
		const thumb = await screen.findByTestId("harness-message-image");
		await waitFor(() => expect(within(thumb).getByTestId("harness-message-image-failed")).toBeInTheDocument());
		expect(within(thumb).queryByTestId("harness-message-image-gone")).toBeNull();
		expect(thumb.getAttribute("aria-label")).toMatch(/try again/i);
		fail = false;
		fireEvent.click(thumb);
		await waitFor(() => expect(thumb.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,aW1n"));
		expect(getTaskDock("t1").open.some((id) => id.includes("harness-item"))).toBe(false);
		expect(request.readHarnessMessageImage).toHaveBeenCalledTimes(2);
	});
});

describe("pasted text tabs (A2)", () => {
	it("opens a message's pasted text as a dock tab with its whole text, and says so when the session lost it", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation([
				{ id: "u1", role: "user", text: "see", at: new Date(2026, 11, 18, 11, 5, 9).toISOString(), parts: [{ kind: "text", text: "see" }, { kind: "pasted", index: 0, lines: 42, chars: 900 }, { kind: "pasted", index: 1, lines: 1, chars: 2400 }] },
			]),
		);
		renderScreen();
		const [first, second] = await screen.findAllByTestId("harness-message-paste");
		expect(first).toHaveTextContent("42 lines");
		expect(second).toHaveTextContent("2,400 characters");
		// Only the sizes came with the transcript: nothing is read until a chip opens.
		expect(request.readHarnessPastedText).not.toHaveBeenCalled();
		fireEvent.click(first);
		expect(getTaskDock("t1").active).toBe(itemPanelId("t1", "pasted:u1/0"));
		expect(await screen.findByRole("tab", { name: /Pasted text 1 · .*05:09/ })).toBeInTheDocument();
		expect(await screen.findByTestId("harness-paste-panel")).toHaveTextContent("pasted body second line");
		expect(request.readHarnessPastedText).toHaveBeenCalledWith({ ...ids, entryId: "u1", index: 0 });
		expect(first.getAttribute("aria-current")).toBe("true");
		fireEvent.click(second);
		expect(await screen.findByText("This pasted text is no longer in the conversation.")).toBeInTheDocument();
	});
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

	it("keeps a stored step open while one of its rows is the tab in front (review 2692 N3)", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: "" });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "a", name: "bash", args: { command: "lint" } });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));
		request.getHarnessConversation.mockResolvedValue(conversation([{ id: "u1", role: "user", text: "go", at: "" }, reply("a1", [bash("a", "lint", "clean"), bash("b", "make", "built")])]));
		push({ runId: "run-1", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").active).toBe(itemPanelId("t1", "m:a1/b")));
		const toggle = screen.getByTestId("harness-tool-group-toggle");
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		expect(row("make").getAttribute("aria-current")).toBe("true");
		// Another tab in front: the settled step folds.
		openTaskPanel("t1", "builtin:session-panel", { activate: true });
		await waitFor(() => expect(screen.getByTestId("harness-tool-group-toggle")).toHaveAttribute("aria-expanded", "false"));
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

describe("item tabs and rows by run (review 2687 W2 and delta W1)", () => {
	const T = (minute: number) => `2026-12-18T10:${String(minute).padStart(2, "0")}:00.000Z`;
	const user = (id: string, text: string, minute: number) => ({ id, role: "user" as const, text, at: T(minute) });
	const stamped = (id: string, minute: number, blocks: HarnessBlock[]) => ({ ...reply(id, blocks), at: T(minute) });
	const panelText = () => screen.getAllByTestId("harness-item-panel").map((panel) => panel.textContent ?? "");
	const running = (over: Partial<HarnessConversation>, messages: HarnessConversation["messages"]) => ({ ...conversation(messages), runningMessage: [], ...over }) as HarnessConversation;

	it("shows a live row whose call id an earlier turn already stored", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation([user("u0", "first", 0), stamped("a0", 1, [bash("e1", "echo OLD", "old")])]));
		renderScreen();
		await screen.findAllByTestId("harness-tool-card");
		push({ runId: "run-1", kind: "turn-started", prompt: "again", at: T(5) });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "e1", name: "bash", args: { command: "echo REPEATED" } });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "z9", name: "bash", args: { command: "echo FRESH" } });
		expect(row("echo REPEATED")).toBeTruthy();
		expect(row("echo FRESH")).toBeTruthy();
		fireEvent.click(row("echo REPEATED"));
		expect(getTaskDock("t1").active).toBe(itemPanelId("t1", "run:run-1/e1"));
	});

	it("still drops a live start the view already shows from this run's stored message, opened mid-run", async () => {
		request.getHarnessConversation.mockResolvedValue(
			running({ runningRunId: "run-1", runStarts: { "run-0": T(0), "run-1": T(5) } }, [user("u0", "first", 0), stamped("a0", 1, [bash("e1", "echo OLD", "old")]), user("u1", "go", 5), stamped("a1", 6, [bash("c1", "make", "built")])]),
		);
		renderScreen();
		await screen.findAllByTestId("harness-tool-card");
		push({ runId: "run-1", kind: "tool-started", toolCallId: "c1", name: "bash", args: { command: "make" } });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "e1", name: "bash", args: { command: "echo REPEATED" } });
		expect(screen.getAllByTestId("harness-tool-card").filter((card) => card.textContent?.includes("make"))).toHaveLength(1);
		expect(row("echo REPEATED")).toBeTruthy();
	});

	it("keeps a running tab running through a transcript read while its run goes on", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-1", kind: "turn-started", prompt: "go", at: T(5) });
		push({ runId: "run-1", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "make" } });
		fireEvent.click(row("make"));
		request.getHarnessConversation.mockResolvedValue(running({ runningRunId: "run-1" }, [user("u1", "go", 5)]));
		// A read in the middle of the run, as after a failed decision or answer.
		push({ runId: "run-0", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(request.getHarnessConversation).toHaveBeenCalledTimes(2));
		await act(async () => {});
		const text = panelText().join("");
		expect(text).toContain("Running");
		expect(text).not.toContain("No result");
	});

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

	it("keeps a run first met mid-run at its own start, so a queued run's row never takes its failed tab (review 2689 W1)", async () => {
		request.getHarnessConversation.mockResolvedValue(running({ runningRunId: "run-A", runStarts: { "run-A": T(0) } }, [user("u1", "first", 0)]));
		renderScreen();
		await waitFor(() => expect(request.getHarnessConversation).toHaveBeenCalled());
		push({ runId: "run-A", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo A" } });
		fireEvent.click(row("echo A"));
		const tabA = itemPanelId("t1", "run:run-A/b");

		request.getHarnessConversation.mockResolvedValue(running({ runningRunId: "run-B", runStarts: { "run-A": T(0), "run-B": T(5) } }, [user("u1", "first", 0), user("u2", "second", 5)]));
		push({ runId: "run-A", kind: "turn-ended", outcome: "failed", error: "boom" });
		push({ runId: "run-B", kind: "turn-started", prompt: "second", at: T(5) });
		await waitFor(() => expect(panelText().join("")).toContain("No result"));

		push({ runId: "run-B", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo B" } });
		request.getHarnessConversation.mockResolvedValue(({ ...conversation([user("u1", "first", 0), user("u2", "second", 5), stamped("aB", 6, [bash("b", "echo B", "B OUTPUT")])]), runStarts: { "run-A": T(0), "run-B": T(5) } }) as HarnessConversation);
		push({ runId: "run-B", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(screen.getAllByTestId("harness-tool-card").some((card) => card.textContent?.includes("echo B"))).toBe(true));
		await act(async () => {});
		expect(getTaskDock("t1").open).toContain(tabA);
		expect(getTaskDock("t1").open).not.toContain(itemPanelId("t1", "m:aB/b"));
		expect(panelText().join(" | ")).not.toContain("B OUTPUT");
	});

	it("carries a tab of a run first met mid-run into that run's message, not a queued run's later one", async () => {
		request.getHarnessConversation.mockResolvedValue(running({ runningRunId: "run-A", runStarts: { "run-A": T(0) } }, [user("u1", "first", 0)]));
		renderScreen();
		await waitFor(() => expect(request.getHarnessConversation).toHaveBeenCalled());
		push({ runId: "run-A", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo A" } });
		fireEvent.click(row("echo A"));

		push({ runId: "run-B", kind: "turn-started", prompt: "second", at: T(5) });
		request.getHarnessConversation.mockResolvedValue(
			running({ runningRunId: "run-B", runStarts: { "run-A": T(0), "run-B": T(5) } }, [user("u1", "first", 0), stamped("aA", 1, [bash("b", "echo A", "A OUTPUT")]), user("u2", "second", 5), stamped("aB", 6, [bash("b", "echo B", "B OUTPUT")])]),
		);
		push({ runId: "run-A", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").open).toContain(itemPanelId("t1", "m:aA/b")));
		expect(getTaskDock("t1").open).not.toContain(itemPanelId("t1", "m:aB/b"));
	});

	it("never carries a settled tab, even when a clock stepped back blurs the run windows", async () => {
		renderScreen();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-A", kind: "turn-started", prompt: "first", at: T(5) });
		push({ runId: "run-A", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo A" } });
		fireEvent.click(row("echo A"));
		const tabA = itemPanelId("t1", "run:run-A/b");
		request.getHarnessConversation.mockResolvedValue(running({ runningRunId: "run-B" }, [user("uA", "first", 5), user("uB", "second", 3)]));
		push({ runId: "run-A", kind: "turn-ended", outcome: "failed", error: "boom" });
		push({ runId: "run-B", kind: "turn-started", prompt: "second", at: T(3) });
		await waitFor(() => expect(panelText().join("")).toContain("No result"));

		request.getHarnessConversation.mockResolvedValue(conversation([user("uA", "first", 5), user("uB", "second", 3), stamped("aB", 6, [bash("b", "echo B", "B OUTPUT")])]));
		push({ runId: "run-B", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(screen.getAllByTestId("harness-tool-card").some((card) => card.textContent?.includes("echo B"))).toBe(true));
		await act(async () => {});
		expect(getTaskDock("t1").open).toContain(tabA);
		expect(panelText().join(" | ")).not.toContain("B OUTPUT");
	});

	function renderSwitchable() {
		const view = (mounted: boolean) => (
			<I18nProvider>
				<TaskPanelInstances tasks={[]} />
				<div data-task-workspace="t1" className="relative flex">
					{mounted && <HarnessConversationView {...ids} navigate={vi.fn()} />}
					<TaskDock taskId="t1" covered={false} canDock dev3 paneWidth={1600} />
				</div>
			</I18nProvider>
		);
		const { rerender } = render(view(true));
		return (mounted: boolean) => rerender(view(mounted));
	}

	it("keeps a running tab running through a task switch, then carries it to its stored message (review 2689 delta B1)", async () => {
		const mount = renderSwitchable();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-A", kind: "turn-started", prompt: "go", at: T(0) });
		push({ runId: "run-A", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo A" } });
		fireEvent.click(row("echo A"));
		mount(false);
		request.getHarnessConversation.mockResolvedValue(running({ runningRunId: "run-A", runStarts: { "run-A": T(0) } }, [user("u1", "go", 0)]));
		mount(true);
		await waitFor(() => expect(request.getHarnessConversation).toHaveBeenCalledTimes(2));
		await act(async () => {});
		expect(panelText().join("")).toContain("Running");
		expect(panelText().join("")).not.toContain("No result");

		request.getHarnessConversation.mockResolvedValue({ ...conversation([user("u1", "go", 0), stamped("aA", 1, [bash("b", "echo A", "A OUTPUT")])]), runStarts: { "run-A": T(0) } } as HarnessConversation);
		push({ runId: "run-A", kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(getTaskDock("t1").open).toContain(itemPanelId("t1", "m:aA/b")));
		await waitFor(() => expect(panelText().join("")).toContain("A OUTPUT"));
	});

	it("carries a tab whose run ended while the view was away into that run's message (review 2689 delta W1)", async () => {
		const mount = renderSwitchable();
		await screen.findByRole("heading", { name: "Start the conversation" });
		push({ runId: "run-A", kind: "turn-started", prompt: "go", at: T(0) });
		push({ runId: "run-A", kind: "tool-started", toolCallId: "b", name: "bash", args: { command: "echo A" } });
		fireEvent.click(row("echo A"));
		mount(false);
		request.getHarnessConversation.mockResolvedValue({
			...conversation([user("u1", "go", 0), stamped("aA", 1, [bash("b", "echo A", "A OUTPUT")]), user("u2", "next", 5), stamped("aB", 6, [bash("c", "echo B", "B OUTPUT")])]),
			runStarts: { "run-A": T(0), "run-B": T(5) },
		} as HarnessConversation);
		mount(true);
		await waitFor(() => expect(getTaskDock("t1").open).toContain(itemPanelId("t1", "m:aA/b")));
		await waitFor(() => expect(panelText().join("")).toContain("A OUTPUT"));
		expect(panelText().join("")).not.toContain("No result");
	});
});
