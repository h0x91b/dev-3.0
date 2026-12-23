import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerPastes } from "../composer-pastes";

const request = vi.hoisted(() => ({
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	steerHarnessMessage: vi.fn(),
	queueHarnessMessage: vi.fn(),
	editHarnessMessage: vi.fn(),
	compactHarnessConversation: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: true }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

installImmediateIntersectionObserver();

const TAB = { key: "Tab", code: "Tab" };
const chat = [
	{ id: "u1", role: "user" as const, text: "fix the flake", at: "" },
	{ id: "a1", role: "assistant" as const, blocks: [{ kind: "text" as const, text: "Done" }], at: "" },
];
const box = () => screen.getByTestId("harness-composer-input") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
/** True when the browser is left to move the focus. */
const tab = (init: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { ...TAB, ...init });

const conversation = (over: Partial<HarnessConversation> = {}): HarnessConversation => ({
	messages: [], truncated: false, sessionId: "session-1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {},
	interrupted: false, newerVersion: false, queued: 0, queue: { items: [], together: true, held: false, waitsFor: null },
	questions: { open: [], settled: [] }, approval: null, extensionFailure: null, unsentTurn: null,
	composer: { account: { id: "acc-1", label: "Work", email: null, signedIn: true, status: "ready" }, choice: { accountId: "acc-1", model: { provider: "fake", id: "fake-model" }, thinkingLevel: null } },
	...over,
});

async function renderView(over: Partial<HarnessConversation> = {}, props: { hibernated?: boolean } = {}) {
	request.getHarnessConversation.mockResolvedValue(conversation(over));
	render(
		<I18nProvider>
			<HarnessConversationView projectId="p1" taskId="t1" navigate={vi.fn()} {...props} />
		</I18nProvider>,
	);
	await screen.findByTestId("harness-composer");
	act(() => box().focus());
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	_resetComposerPastes();
	request.sendHarnessMessage.mockResolvedValue({ runId: "run-1" });
	request.steerHarnessMessage.mockResolvedValue({ mode: "steered" });
	request.queueHarnessMessage.mockResolvedValue({ id: "q1" });
	request.compactHarnessConversation.mockResolvedValue({ runId: "run-c" });
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-model", name: "Fake", images: true }]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
});

describe("Tab in the dev3 Agent composer while no run works", () => {
	it.each([
		["the first message of an empty chat", {}, {}],
		["a message in an existing chat", { messages: chat }, {}],
		["a message that wakes a sleeping task", { messages: chat }, { hibernated: true }],
	])("sends %s with the very request Enter makes", async (_name, over, props) => {
		await renderView(over, props);
		type("go on");
		expect(tab()).toBe(false);
		await waitFor(() => expect(box().value).toBe(""));
		type("go on");
		fireEvent.keyDown(box(), { key: "Enter", code: "Enter" });
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledTimes(2));
		const [[byTab], [byEnter]] = request.sendHarnessMessage.mock.calls;
		expect(byTab).toEqual({ projectId: "p1", taskId: "t1", text: "go on", ...("hibernated" in props ? { wake: true } : {}) });
		expect(byEnter).toEqual(byTab);
		expect(request.queueHarnessMessage).not.toHaveBeenCalled();
	});

	it("sends a draft that is only an attachment", async () => {
		await renderView();
		const text = Array.from({ length: 80 }, (_, i) => `row ${i}`).join("\n");
		fireEvent.paste(box(), { clipboardData: { files: [], types: ["text/plain"], getData: () => text } });
		expect(tab()).toBe(false);
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", taskId: "t1", text: "", pastes: [text] }));
	});

	it("runs a typed command, as Enter does", async () => {
		await renderView({ messages: chat });
		type("/compact keep the plan");
		expect(tab()).toBe(false);
		await waitFor(() => expect(request.compactHarnessConversation).toHaveBeenCalledOnce());
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it("sends an edit of the last message, as Enter does", async () => {
		request.editHarnessMessage.mockResolvedValue({ runId: "run-e" });
		await renderView({ messages: chat });
		fireEvent.keyDown(box(), { key: "ArrowUp", code: "ArrowUp", altKey: true, shiftKey: true });
		await waitFor(() => expect(box().value).toBe("fix the flake"));
		type("fix both flakes");
		expect(tab()).toBe(false);
		await waitFor(() => expect(request.editHarnessMessage).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", taskId: "t1", entryId: "u1", text: "fix both flakes" }));
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it.each(["", "  \n "])("moves the focus on from a blank box (%j)", async (blank) => {
		await renderView();
		type(blank);
		await userEvent.tab();
		expect(box()).not.toHaveFocus();
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it.each([
		["a chat a newer dev3 owns", { newerVersion: true }],
		["a chat with no account", { composer: { account: null, choice: null } }],
	])("sends nothing from %s", async (_name, over) => {
		await renderView(over as Partial<HarnessConversation>);
		type("go");
		expect(tab()).toBe(true);
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it.each(["shiftKey", "ctrlKey", "altKey", "metaKey"])("leaves %s+Tab alone", async (mod) => {
		await renderView();
		type("go");
		expect(tab({ [mod]: true })).toBe(true);
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it.each([["composing", { isComposing: true }], ["WebKit's composition-ending keydown", { keyCode: 229 }]])("leaves Tab to the IME (%s)", async (_name, init) => {
		await renderView();
		type("にほん");
		expect(tab(init)).toBe(true);
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it("accepts an open suggestion first; only the next press sends", async () => {
		request.listHarnessSkills.mockResolvedValue({ scope: "own:/w", skills: [{ name: "better-ui", description: "Polish", source: "global" }] });
		await renderView();
		type("run /better");
		await screen.findByTestId("harness-suggestions");
		tab();
		expect(box().value).toBe("run /skill:better-ui ");
		expect(tab({ repeat: true })).toBe(false);
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
		tab();
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledOnce());
	});

	it("keeps the draft when the send is refused, and the next press tries again", async () => {
		request.sendHarnessMessage.mockRejectedValueOnce(new Error("offline"));
		await renderView();
		type("keep me");
		tab();
		expect(await screen.findByTestId("harness-send-error")).toHaveTextContent("offline");
		expect(box().value).toBe("keep me");
		expect(box()).toHaveFocus();
		tab();
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledTimes(2));
	});
});

describe("one press of Tab delivers one draft", () => {
	it("sends once when Tab is pressed again while the send travels", async () => {
		let finish = (_: { runId: string }) => {};
		request.sendHarnessMessage.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
		await renderView();
		type("once");
		tab();
		expect(tab()).toBe(false);
		await act(async () => finish({ runId: "run-1" }));
		expect(request.sendHarnessMessage).toHaveBeenCalledOnce();
		expect(request.queueHarnessMessage).not.toHaveBeenCalled();
	});

	it("does not send the stashed draft that comes back while Tab is still held", async () => {
		await renderView();
		type("later");
		fireEvent.keyDown(box(), { key: "s", code: "KeyS", ctrlKey: true });
		expect(box().value).toBe("");
		type("now");
		tab();
		await waitFor(() => expect(box().value).toBe("later"));
		expect(tab({ repeat: true })).toBe(false);
		expect(request.sendHarnessMessage).toHaveBeenCalledOnce();
	});

	it("does not queue the draft a missed run refused while Tab is still held", async () => {
		await renderView({ messages: chat });
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: chat, runningRunId: "missed" }));
		request.sendHarnessMessage.mockResolvedValueOnce({ busy: true });
		type("mine");
		tab();
		await screen.findByTestId("harness-queue");
		expect(tab({ repeat: true })).toBe(false);
		expect(request.queueHarnessMessage).not.toHaveBeenCalled();
		expect(box().value).toBe("mine");
		tab();
		await waitFor(() => expect(request.queueHarnessMessage).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", taskId: "t1", text: "mine" }));
		expect(request.sendHarnessMessage).toHaveBeenCalledOnce();
	});

	it("passes through a box with a draft when a Tab held since another control arrives", async () => {
		await renderView();
		type("not yet");
		expect(tab({ repeat: true })).toBe(true);
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it("still queues with Tab and steers with Enter while a run works", async () => {
		await renderView({ messages: chat, runningRunId: "run-9" });
		type("after");
		tab();
		await waitFor(() => expect(request.queueHarnessMessage).toHaveBeenCalledOnce());
		await waitFor(() => expect(box().value).toBe(""));
		type("now");
		fireEvent.keyDown(box(), { key: "Enter", code: "Enter" });
		await waitFor(() => expect(request.steerHarnessMessage).toHaveBeenCalledOnce());
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});
});
