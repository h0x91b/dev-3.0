import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
	});

	it("is an ordinary tool row without a stored offer, and no extension may draw it", () => {
		render(card({ message: "x" }, { text: "offer_task_message: is closed", isError: true }));
		expect(screen.queryByTestId("offer-card")).toBeNull();
		expect(request.getMessageOffer).not.toHaveBeenCalled();
		expect(NEVER_RENDERED_TOOLS.has("offer_task_message")).toBe(true);
	});
});
