import { act, fireEvent, render as rtlRender, screen } from "@testing-library/react";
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
const news = (message: string, opts = {}) => act(() => toast.info(message, { background: true, ...opts }));
const modal = <div role="dialog" aria-modal="true"><textarea aria-label="Comment" /></div>;

function Popup({ onClose }: { onClose: () => void }) {
	useEscapeKey(onClose);
	return <div data-testid="popup" />;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

describe("background toasts under a popup", () => {
	it("holds a burst while a dialog is open, then shows one summary with the exact count", async () => {
		const { rerender } = rtlRender(<Host>{modal}</Host>);
		for (let i = 0; i < 4; i++) act(() => toast.agent(`message ${i}`, { background: true, burstKey: `#${i} → #9` }));
		news("Task finished", { taskId: "t1" });
		expect(alerts()).toHaveLength(0);

		rerender(<Host />);
		await settle();
		expect(alerts()).toHaveLength(1);
		expect(alerts()[0]).toHaveTextContent("5 new notifications");
		await settle(5_000);
		expect(alerts()).toHaveLength(1);
	});

	it("shows the user's own result at once, over the popup", async () => {
		rtlRender(<Host>{modal}</Host>);
		news("Task finished");
		act(() => toast.error("Could not add the comment"));
		await settle();
		expect(alerts()).toHaveLength(1);
		expect(alerts()[0]).toHaveTextContent("Could not add the comment");
		expect(document.querySelector("[data-toast-stack]")).toHaveAttribute("data-over-popup", "true");
	});

	it("keeps every held toast reachable from the summary", async () => {
		const { rerender } = rtlRender(<Host>{modal}</Host>);
		news("First");
		news("Needs an answer", { durationMs: Infinity });
		rerender(<Host />);
		await settle(60_000);
		// One of them waits for the user, so the summary may not time out either.
		expect(alerts()).toHaveLength(1);
		fireEvent.click(screen.getByText("Show"));
		expect(alerts().map((el) => el.textContent)).toEqual([expect.stringContaining("Needs an answer"), expect.stringContaining("First")]);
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

