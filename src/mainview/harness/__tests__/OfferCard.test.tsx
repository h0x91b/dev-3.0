import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageOfferState, MessageOfferView } from "../../../shared/message-offers";
import { ToolCardChain } from "../../harness-slots/tool-renderers";
import { NEVER_RENDERED_TOOLS } from "../../harness-slots/public";
import { I18nProvider } from "../../i18n";

const request = vi.hoisted(() => ({ getMessageOffer: vi.fn(), sendMessageOffer: vi.fn(), resolveTaskPrRef: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const copyText = vi.hoisted(() => vi.fn());
vi.mock("../../utils/clipboard", () => ({ copyTextInClick: copyText }));
const openTask = vi.hoisted(() => vi.fn());
vi.mock("../../task-ref-open", async (original) => ({ ...(await original<object>()), openTaskBySeq: openTask }));

const TEXT = "You may commit, push and open the PR.\nDo not merge.";
const view = (state: MessageOfferState = { kind: "ready" }, over: Partial<MessageOfferView> = {}): MessageOfferView => ({
	id: "o1", text: TEXT, at: "2026-12-22T10:00:00Z", state,
	recipient: { projectId: "p2", projectName: "Shop", taskId: "t2", conversationId: "t2", seq: 7, variantIndex: null, title: "Publish the fix", agent: null },
	...over,
});
const card = (args: Record<string, unknown> = { message: "what the model wrote" }, result: { text: string; isError: boolean; offerId?: string } = { text: "ok", isError: false, offerId: "o1" }) => (
	<I18nProvider>
		<textarea aria-label="composer" defaultValue="draft" />
		<ToolCardChain id="c1" name="offer_task_message" args={args} result={result} state="done" projectId="p1" taskId="t1" />
	</I18nProvider>
);
const ready = async () => {
	const button = await screen.findByTestId("offer-send");
	now += 1_000;
	return button;
};
let now = 0;

beforeEach(() => {
	now = 0;
	copyText.mockReset().mockResolvedValue(true);
	openTask.mockReset();
	vi.spyOn(performance, "now").mockImplementation(() => now);
	for (const mock of Object.values(request)) mock.mockReset();
	request.getMessageOffer.mockResolvedValue(view());
	request.sendMessageOffer.mockResolvedValue(view({ kind: "sent", mode: "started", at: "2026-12-22T10:01:00Z" }));
});
afterEach(() => vi.restoreAllMocks());

describe("OfferCard", () => {
	it("shows the host's recipient and whole text, and sends nothing by itself", async () => {
		render(card());
		await ready();
		expect(screen.getByTestId("offer-text").textContent).toBe(TEXT);
		expect(screen.getByTestId("offer-recipient").textContent).toBe("#7Publish the fixShop");
		expect(screen.queryByText("what the model wrote")).toBeNull();
		expect(screen.getByRole("button", { name: "Send to task #7" })).toHaveAccessibleDescription(/Publish the fix.*You may commit.*Goes as your own message/s);
		expect(request.sendMessageOffer).not.toHaveBeenCalled();
	});

	it("draws references in the text and in the quoted question as chips of the recipient's project", async () => {
		request.resolveTaskPrRef.mockResolvedValue(null);
		request.getMessageOffer.mockResolvedValue(view({ kind: "ready" }, { text: "Merge <pr:9>.", question: { text: "Ship <seq:4>?", answers: true } }));
		render(card());
		await ready();
		expect(screen.getByTestId("offer-text").textContent).toBe("Merge pr:9.");
		expect(screen.getByTestId("offer-question").querySelector('[data-task-ref="seq:4"]')).not.toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /<pr:9>/ }));
		await waitFor(() => expect(request.resolveTaskPrRef).toHaveBeenCalledWith(expect.objectContaining({ ref: "pr:9", contextProjectId: "p2" })));
		expect(request.sendMessageOffer).not.toHaveBeenCalled();
	});

	it("sends once for a double click and tells the outcome", async () => {
		let finish: (value: MessageOfferView) => void = () => {};
		request.sendMessageOffer.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
		render(card());
		const button = await ready();
		fireEvent.click(button);
		fireEvent.click(button);
		expect(button).toHaveAttribute("aria-disabled", "true");
		await act(async () => finish(view({ kind: "sent", mode: "steered", at: "" })));
		expect(request.sendMessageOffer).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", taskId: "t1", offerId: "o1" });
		expect(screen.getByRole("status")).toHaveTextContent("Sent. The agent reads it at its next step.");
		expect(screen.queryByTestId("offer-send")).toBeNull();
	});

	it("ignores a click that was already on its way as the button appeared", async () => {
		render(card());
		const button = await screen.findByTestId("offer-send");
		now += 100;
		fireEvent.click(button);
		expect(request.sendMessageOffer).not.toHaveBeenCalled();
	});

	it("leaves the composer's focus alone, and moves a keyboard user from the used button to its outcome", async () => {
		render(card());
		const button = await ready();
		expect(fireEvent.mouseDown(button)).toBe(false);
		act(() => button.focus());
		fireEvent.click(button);
		await waitFor(() => expect(screen.getByTestId("offer-status")).toHaveFocus());
		expect(screen.getByLabelText("composer")).toHaveValue("draft");
	});

	it.each([
		[{ kind: "changed", reason: "input" }, /got a new message/],
		[{ kind: "blocked", reason: "approval-open" }, /waits for your answer/],
		[{ kind: "unknown" }, /will not send it again/],
	] as [MessageOfferState, RegExp][])("offers no send in %o, only the reason and the task", async (state, reason) => {
		request.getMessageOffer.mockResolvedValue(view(state));
		render(card());
		await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(reason));
		expect(screen.queryByTestId("offer-send")).toBeNull();
		expect(screen.getByRole("status").querySelector("button")).toHaveAccessibleName("Open task #7");
	});

	it("says why the last click sent nothing and offers it again", async () => {
		request.getMessageOffer.mockResolvedValue(view({ kind: "ready" }, { notSent: { reason: "refused", detail: "Signed out" } }));
		render(card());
		await ready();
		expect(screen.getByRole("alert")).toHaveTextContent("Not sent: Signed out");
	});

	it("names an answer as one, and says when an open question stays open", async () => {
		request.getMessageOffer.mockResolvedValueOnce(view({ kind: "ready" }, { question: { text: "Publish?", answers: true } }));
		const { unmount } = render(card());
		await ready();
		expect(screen.getByTestId("offer-send")).toHaveTextContent("Send answer to task #7");
		unmount();
		request.getMessageOffer.mockResolvedValueOnce(view({ kind: "ready" }, { question: { text: "Publish?", answers: false } }));
		render(card());
		await ready();
		expect(screen.getByTestId("offer-question")).toHaveTextContent("Does not answer its open question: Publish?");
	});

	it("re-reads when the recipient moves on, not while it streams", async () => {
		startAutoClock();
		render(card());
		await ready();
		const event = (kind: string, taskId = "t2") => act(() => void window.dispatchEvent(new CustomEvent("rpc:harnessConversationEvent", { detail: { projectId: "p2", taskId, runId: "r", kind } })));
		request.getMessageOffer.mockResolvedValue(view({ kind: "changed", reason: "input" }));
		event("assistant-delta");
		event("turn-started", "t9");
		await new Promise((resolve) => setTimeout(resolve, 350));
		expect(request.getMessageOffer).toHaveBeenCalledOnce();
		event("turn-started");
		await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/got a new message/));
	});

	it("shows a host refusal with a retry instead of a button", async () => {
		request.getMessageOffer.mockRejectedValueOnce(new Error("does not belong"));
		render(card());
		expect(await screen.findByRole("alert")).toHaveTextContent("does not belong");
		fireEvent.click(screen.getByText("Try again"));
		await ready();
	});

	describe("for a terminal agent", () => {
		const inTerminal = (terminal: "direct" | "typed" | "manual", state?: MessageOfferState, over: Partial<MessageOfferView> = {}) => {
			const base = view(state, over);
			return { ...base, recipient: { ...base.recipient, agent: "Claude", terminal } };
		};

		it("sends to a connected Claude in place: one primary button, no copy, no navigation", async () => {
			request.getMessageOffer.mockResolvedValue(inTerminal("direct"));
			request.sendMessageOffer.mockResolvedValue(inTerminal("direct", { kind: "queued", at: "" }));
			render(card());
			const button = await ready();
			expect(button).toHaveClass("primary");
			expect(button).toHaveAccessibleDescription(/straight into its Claude session. It does not answer permission prompts/);
			expect(screen.queryByTestId("offer-copy")).toBeNull();
			fireEvent.click(button);
			await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Waits for the end of the agent's current turn."));
			expect(screen.getByTestId("offer-status")).not.toHaveClass("text-success-strong");
			expect(screen.queryByTestId("offer-send")).toBeNull();
			expect(copyText).not.toHaveBeenCalled();
			expect(openTask).not.toHaveBeenCalled();
		});

		it.each<[MessageOfferState, string]>([
			[{ kind: "queued", at: "", after: "step" }, "Sent. The agent reads it after its current step."],
			[{ kind: "sent", mode: "started", at: "", read: true }, "Read by the agent."],
		])("tells a working Claude's progress as it is: %j", async (state, says) => {
			request.getMessageOffer.mockResolvedValue(inTerminal("direct", state));
			render(card());
			await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(says));
		});

		it("sends to a terminal with no direct connection with the same one button, and does not call it accepted", async () => {
			request.getMessageOffer.mockResolvedValue(inTerminal("typed"));
			request.sendMessageOffer.mockResolvedValue(inTerminal("typed", { kind: "typed", at: "" }));
			render(card());
			const button = await ready();
			expect(button).toHaveClass("primary");
			expect(button).toHaveTextContent("Send to task #7");
			expect(button).toHaveAccessibleDescription(/types it into the terminal and presses Enter/);
			expect(screen.queryByTestId("offer-copy")).toBeNull();
			fireEvent.click(button);
			fireEvent.click(button);
			await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("The agent has not confirmed it yet."));
			expect(request.sendMessageOffer).toHaveBeenCalledOnce();
			expect(screen.getByTestId("offer-status")).not.toHaveClass("text-success-strong");
			expect(screen.queryByTestId("offer-send")).toBeNull();
			expect(screen.queryByTestId("offer-copy")).toBeNull();
			expect(copyText).not.toHaveBeenCalled();
			expect(openTask).not.toHaveBeenCalled();
		});

		it.each([
			["busy", "dev3 is typing something else there"],
			["prompt", "only you can answer"],
			["draft", "once the input is free"],
			["scrolled", "scrolled back"],
		] as const)("says what a clicked message waits for (%s), with no second send", async (reason, words) => {
			request.getMessageOffer.mockResolvedValue(inTerminal("typed", { kind: "waiting", reason }));
			render(card());
			await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(`Waiting: `));
			expect(screen.getByRole("status")).toHaveTextContent(words);
			expect(screen.getByRole("status").querySelector("button")).toHaveAccessibleName("Open task #7");
			expect(screen.queryByTestId("offer-send")).toBeNull();
		});

		it.each([
			["no-agent", "is not running in that terminal"],
			["prompt", "asking something only you can answer"],
			["draft", "unsent text"],
			["scrolled", "scrolled back"],
			["terminal", "could not type"],
		] as const)("says why nothing was typed (%s), with another try and a copy", async (reason, words) => {
			request.getMessageOffer.mockResolvedValue(inTerminal("typed", { kind: "ready" }, { notSent: { reason } }));
			render(card());
			await ready();
			expect(screen.getByTestId("offer-failure")).toHaveTextContent(words);
			fireEvent.click(screen.getByTestId("offer-copy"));
			await waitFor(() => expect(copyText).toHaveBeenCalledExactlyOnceWith(TEXT));
		});

		it("offers no second send when it cannot tell, and a copy only if the text is not already sitting there", async () => {
			request.getMessageOffer.mockResolvedValue(inTerminal("typed", { kind: "unknown" }));
			const { unmount } = render(card());
			expect(await screen.findByTestId("offer-copy")).toBeInTheDocument();
			expect(screen.queryByTestId("offer-send")).toBeNull();
			unmount();
			request.getMessageOffer.mockResolvedValue(inTerminal("typed", { kind: "unknown", unsubmitted: true }));
			render(card());
			await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Typed into its terminal but not submitted"));
			expect(screen.queryByTestId("offer-send")).toBeNull();
			expect(screen.queryByTestId("offer-copy")).toBeNull();
		});

		it("offers copying beside another try when the session never picked it up, and keeps the reason once the task moved on", async () => {
			request.getMessageOffer.mockResolvedValue(inTerminal("direct", { kind: "ready" }, { notSent: { reason: "unreached" } }));
			const { unmount } = render(card());
			await ready();
			expect(screen.getByTestId("offer-failure")).toHaveTextContent("did not pick it up");
			expect(screen.getByTestId("offer-copy")).toBeInTheDocument();
			unmount();
			request.getMessageOffer.mockResolvedValue(inTerminal("direct", { kind: "changed", reason: "status" }, { notSent: { reason: "dropped" } }));
			render(card());
			expect(await screen.findByTestId("offer-failure")).toHaveTextContent("Not sent: Claude was stopped");
		});

		it("only copies for one it cannot reach, and stays where it is", async () => {
			request.getMessageOffer.mockResolvedValue(inTerminal("manual"));
			render(card());
			const button = await screen.findByTestId("offer-copy");
			expect(screen.queryByTestId("offer-send")).toBeNull();
			expect(button).not.toHaveClass("primary");
			fireEvent.click(button);
			await waitFor(() => expect(button).toHaveTextContent("Copied"));
			expect(copyText).toHaveBeenCalledExactlyOnceWith(TEXT);
			expect(openTask).not.toHaveBeenCalled();
			expect(request.sendMessageOffer).not.toHaveBeenCalled();
		});

		it("says so when copying failed, selects the text for the user, and copies on the next try", async () => {
			request.getMessageOffer.mockResolvedValue(inTerminal("manual"));
			copyText.mockResolvedValueOnce(false);
			render(card());
			fireEvent.click(await screen.findByTestId("offer-copy"));
			expect(await screen.findByRole("alert")).toHaveTextContent("Could not copy. The text above is selected");
			expect(window.getSelection()?.toString()).toBe(TEXT);
			expect(screen.getByLabelText("composer")).toHaveValue("draft");
			fireEvent.click(screen.getByTestId("offer-copy"));
			await waitFor(() => expect(screen.getByTestId("offer-copy")).toHaveTextContent("Copied"));
			expect(screen.queryByRole("alert")).toBeNull();
			expect(openTask).not.toHaveBeenCalled();
		});
	});

	it("is an ordinary tool row without a stored offer, and no extension may draw it", () => {
		render(card({ message: "x" }, { text: "offer_task_message: is closed", isError: true }));
		expect(screen.queryByTestId("offer-card")).toBeNull();
		expect(request.getMessageOffer).not.toHaveBeenCalled();
		expect(NEVER_RENDERED_TOOLS.has("offer_task_message")).toBe(true);
	});
});
