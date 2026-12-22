import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageOfferState, MessageOfferView } from "../../../shared/message-offers";
import { ToolCardChain } from "../../harness-slots/tool-renderers";
import { NEVER_RENDERED_TOOLS } from "../../harness-slots/public";
import { I18nProvider } from "../../i18n";

const request = vi.hoisted(() => ({ getMessageOffer: vi.fn(), sendMessageOffer: vi.fn(), resolveTaskPrRef: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const copyText = vi.hoisted(() => vi.fn());
vi.mock("../../utils/clipboard", () => ({ copyTextToClipboard: copyText }));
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
		expect(screen.getByTestId("offer-recipient").textContent).toBe("#7 Publish the fix · Shop");
		expect(screen.queryByText("what the model wrote")).toBeNull();
		expect(screen.getByRole("button", { name: "Send to #7" })).toHaveAccessibleDescription(/Publish the fix.*You may commit.*Goes as your own message/s);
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
		[{ kind: "blocked", reason: "approval-open" }, /waits for your approval/],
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
		expect(screen.getByTestId("offer-send")).toHaveTextContent("Send answer to #7");
		unmount();
		request.getMessageOffer.mockResolvedValueOnce(view({ kind: "ready" }, { question: { text: "Publish?", answers: false } }));
		render(card());
		await ready();
		expect(screen.getByTestId("offer-question")).toHaveTextContent("Does not answer its open question: Publish?");
	});

	it("re-reads when the recipient moves on, not while it streams", async () => {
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
		const inTerminal = () => {
			const base = view();
			request.getMessageOffer.mockResolvedValue({ ...base, recipient: { ...base.recipient, agent: "Claude", terminal: true } });
		};
		const copyButton = async () => {
			const button = await screen.findByTestId("offer-copy");
			now += 1_000;
			return button;
		};

		it("copies the exact text, then opens the task, and never sends or calls it sent", async () => {
			inTerminal();
			render(card());
			const button = await copyButton();
			expect(screen.queryByTestId("offer-send")).toBeNull();
			expect(button).toHaveAccessibleName("Copy and open #7");
			expect(button).toHaveAccessibleDescription(/paste it there and send it yourself/);
			let finish: (copied: boolean) => void = () => {};
			copyText.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
			fireEvent.click(button);
			fireEvent.click(button);
			expect(copyText).toHaveBeenCalledExactlyOnceWith(TEXT);
			expect(openTask).not.toHaveBeenCalled();
			await act(async () => finish(true));
			expect(openTask).toHaveBeenCalledExactlyOnceWith({ seq: 7, projectId: "p2", taskId: "t2" }, expect.anything());
			expect(request.sendMessageOffer).not.toHaveBeenCalled();
			expect(screen.getByTestId("offer-card")).toHaveAttribute("data-state", "ready");
		});

		it("stays in the chat with the text and says so when the clipboard refuses", async () => {
			inTerminal();
			copyText.mockResolvedValue(false);
			render(card());
			fireEvent.click(await copyButton());
			expect(await screen.findByRole("alert")).toHaveTextContent("Could not copy. Select the text above");
			expect(openTask).not.toHaveBeenCalled();
			expect(screen.getByTestId("offer-text").textContent).toBe(TEXT);
			expect(screen.getByLabelText("composer")).toHaveValue("draft");
			copyText.mockResolvedValue(true);
			fireEvent.click(screen.getByTestId("offer-copy"));
			await waitFor(() => expect(openTask).toHaveBeenCalledOnce());
			expect(screen.queryByRole("alert")).toBeNull();
		});
	});

	it("is an ordinary tool row without a stored offer, and no extension may draw it", () => {
		render(card({ message: "x" }, { text: "offer_task_message: is closed", isError: true }));
		expect(screen.queryByTestId("offer-card")).toBeNull();
		expect(request.getMessageOffer).not.toHaveBeenCalled();
		expect(NEVER_RENDERED_TOOLS.has("offer_task_message")).toBe(true);
	});
});
