import { act, render as rtlRender, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { ToastHost, toast, type ToastEntry } from "../toast";

function Host({ children, onTaskOverflow }: { children?: React.ReactNode; onTaskOverflow?: (entry: ToastEntry) => void }) {
	return <I18nProvider>{children}<ToastHost onTaskOverflow={onTaskOverflow} /></I18nProvider>;
}

/** Lets the document watcher run and the popup-closed grace pass. */
function settle(ms = 400) {
	return act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

const alerts = () => screen.queryAllByRole("alert");
const cards = () => [...document.querySelectorAll("[data-toast-id]")].map((el) => el.textContent);
const news = (message: string, opts = {}) => act(() => toast.info(message, { background: true, ...opts }));
const modal = <div role="dialog" aria-modal="true"><textarea aria-label="Comment" /></div>;

function Popup({ onClose }: { onClose: () => void }) {
	useEscapeKey(onClose);
	return <div data-testid="popup" />;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	Reflect.deleteProperty(document, "elementsFromPoint");
	document.body.innerHTML = "";
});

describe("background toasts under a popup", () => {
	it("replays what waited in arrival order, with the usual limit, bells and agent deck", async () => {
		const onTaskOverflow = vi.fn();
		const { rerender } = rtlRender(<Host onTaskOverflow={onTaskOverflow}>{modal}</Host>);
		for (let i = 0; i < 3; i++) act(() => toast.agent(`message ${i}`, { background: true, burstKey: `#${i} → #9` }));
		for (let i = 0; i < 6; i++) news(`Task ${i} finished`, { taskId: `t${i}` });
		act(() => toast.agent("message 3", { background: true, burstKey: "#3 → #9" }));
		expect(cards()).toHaveLength(0);
		expect(onTaskOverflow).not.toHaveBeenCalled();

		rerender(<Host onTaskOverflow={onTaskOverflow} />);
		await settle();
		// The agent slot was pushed out by five newer cards, so the last message starts its own.
		expect(cards()).toEqual([2, 3, 4, 5].map((i) => expect.stringContaining(`Task ${i} finished`)).concat(expect.stringContaining("message 3")));
		expect(onTaskOverflow.mock.calls.map(([entry]) => entry.taskId)).toEqual(["t0", "t1"]);
		await settle(29_000);
		expect(cards()).toHaveLength(5);
		await settle(1_000);
		expect(cards()).toHaveLength(0);
	});

	it("brings a card the popup covered back once, with the time it had left", async () => {
		const { rerender } = rtlRender(<Host />);
		news("Seen before");
		await settle(20_000);
		rerender(<Host>{modal}</Host>);
		await settle();
		expect(cards()).toHaveLength(0);
		news("Waited");
		act(() => toast.error("Could not add the comment"));
		await settle(60_000);
		act(() => toast.error("Could not add it again"));
		rerender(<Host />);
		await settle();
		expect(cards()).toEqual(["Seen before", "Waited", "Could not add it again"].map((text) => expect.stringContaining(text)));
		expect(alerts()).toHaveLength(2);
		await settle(10_000);
		expect(cards()).toEqual(["Waited", "Could not add it again"].map((text) => expect.stringContaining(text)));
	});

	it("shows the user's own result at once, over the popup", async () => {
		rtlRender(<Host>{modal}</Host>);
		news("Task finished");
		act(() => toast.error("Could not add the comment"));
		await settle();
		expect(alerts()).toHaveLength(1);
		expect(alerts()[0]).toHaveTextContent("Could not add the comment");
	});

	it("keeps a corner toast in the corner while other results move off the popup's controls", async () => {
		// The comment field reaches under the corner cards; everything unnamed has no height, so it is no obstacle.
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
			if (this.matches("textarea")) return new DOMRect(600, 200, 400, 90);
			return new DOMRect(592, 100, 416, this.matches("[data-toast-slot]") ? 72 : 0);
		});
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(72);
		vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(416);
		document.elementsFromPoint = () => [];
		const { rerender } = rtlRender(<Host>{modal}</Host>);
		act(() => toast.success("Comment sent", { keepsCorner: true }));
		act(() => toast.success("Second comment sent", { keepsCorner: true }));
		const clearAll = screen.getByRole("button", { name: /clear all/i });
		act(() => toast.error("Could not add the comment"));
		await settle();
		const nodes = () => [...document.querySelectorAll("[data-toast-id]")];
		const before = nodes();
		const placedAt = (text: string) => screen.getByText(text).closest("[data-toast-slot]")!.parentElement!.style.top;
		expect(placedAt("Comment sent")).toBe("");
		expect(placedAt("Could not add the comment")).toBe("296px");
		expect(screen.getByRole("button", { name: /clear all/i })).toBe(clearAll);

		rerender(<Host />);
		await settle();
		expect(placedAt("Could not add the comment")).toBe("");
		expect(nodes()).toHaveLength(3);
		nodes().forEach((node, index) => expect(node).toBe(before[index]));
	});

	it("keeps a toast off a confirmation dialog, and off its heading when the dialog fills the window", async () => {
		let rects = { panel: new DOMRect(312, 80, 700, 300), heading: new DOMRect(336, 104, 400, 28), button: new DOMRect(900, 330, 90, 32) };
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
			if (this.matches("[data-confirm-panel]")) return rects.panel;
			if (this.matches("h2")) return rects.heading;
			if (this.matches("[data-confirm-panel] button")) return rects.button;
			return new DOMRect(592, 100, 416, 0);
		});
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(72);
		vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(416);
		document.elementsFromPoint = () => [];
		rtlRender(
			<Host>
				<div role="dialog" aria-modal="true" data-confirm-panel><h2>Delete worktree?</h2><button>Delete</button></div>
			</Host>,
		);
		act(() => toast.success("Worktree kept"));
		await settle();
		const placed = () => screen.getByText("Worktree kept").closest("[data-toast-slot]")!.parentElement!.style;
		expect(placed().top).toBe("386px");

		// An anchored confirmation moves by inline style alone: no rerender and no resize follows.
		rects = { panel: new DOMRect(0, 0, 1024, 768), heading: new DOMRect(24, 24, 976, 28), button: new DOMRect(462, 700, 100, 32) };
		act(() => { document.querySelector<HTMLElement>("[data-confirm-panel]")!.style.top = "0px"; });
		await settle();
		expect([placed().left, placed().top]).toEqual(["596px", "684px"]);
	});

	it("does not let one popup handing over to the next leak a toast in between", async () => {
		const { rerender } = rtlRender(<Host>{modal}</Host>);
		news("Task finished");
		rerender(<Host />);
		await settle(100);
		news("Another");
		expect(alerts()).toHaveLength(0);
		rerender(<Host><Popup onClose={() => {}} /></Host>);
		await settle();
		expect(alerts()).toHaveLength(0);
	});
});

