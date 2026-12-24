import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useRef, useState } from "react";
import { act, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPortal } from "react-dom";
import { I18nProvider } from "../i18n";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { ToastHost, toast, usePinnedToastSlot, type ToastEntry } from "../toast";
import { useHoverPreviewLayer, useOverlayLayer } from "../utils/useOverlayLayer";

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

	it("still holds a background error, and says so in the summary", async () => {
		const { rerender } = rtlRender(<Host>{modal}</Host>);
		act(() => toast.error("Board copy failed", { background: true }));
		news("Task finished");
		expect(alerts()).toHaveLength(0);
		rerender(<Host />);
		await settle();
		expect(alerts()[0]).toHaveTextContent("2 new notifications, some with errors");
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

	it("shows a lone held toast itself instead of a summary", async () => {
		const open = vi.fn();
		const { rerender } = rtlRender(<Host>{modal}</Host>);
		news("Task finished", { onClick: open });
		rerender(<Host />);
		await settle();
		expect(alerts()[0]).toHaveTextContent("Task finished");
		fireEvent.click(screen.getByRole("button", { name: "Task finished" }));
		expect(open).toHaveBeenCalledOnce();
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

	it("rings a task's bell when its toast folds into the summary", async () => {
		const bell = vi.fn();
		const { rerender } = rtlRender(<Host onTaskOverflow={bell}>{modal}</Host>);
		news("One", { taskId: "t1" });
		news("Two", { taskId: "t2" });
		expect(bell).not.toHaveBeenCalled();
		rerender(<Host onTaskOverflow={bell} />);
		await settle();
		expect(bell.mock.calls.map(([entry]) => entry.taskId)).toEqual(["t1", "t2"]);
	});

	it("takes background toasts already on screen away when a popup opens, and counts them once", async () => {
		const { rerender } = rtlRender(<Host />);
		news("One");
		news("Two");
		act(() => toast.success("Copied"));
		rerender(<Host>{modal}</Host>);
		await settle(20);
		expect(alerts().map((el) => el.textContent)).toEqual([expect.stringContaining("Copied")]);
		news("Three");
		rerender(<Host />);
		await settle();
		expect(screen.getByText("3 new notifications")).toBeInTheDocument();
	});

	it("puts the same toasts back after a menu that was open for a moment", async () => {
		const { rerender } = rtlRender(<Host />);
		news("One");
		news("Two");
		rerender(<Host><div role="menu" /></Host>);
		await settle(20);
		expect(alerts()).toHaveLength(0);
		rerender(<Host />);
		await settle();
		expect(alerts()).toHaveLength(2);
	});

	it("folds a summary into the next one when another popup opens over it", async () => {
		const { rerender } = rtlRender(<Host>{modal}</Host>);
		news("One");
		news("Two");
		rerender(<Host />);
		await settle();
		rerender(<Host>{modal}</Host>);
		await settle(20);
		expect(alerts()).toHaveLength(0);
		news("Three");
		rerender(<Host />);
		await settle();
		expect(alerts()).toHaveLength(1);
		expect(alerts()[0]).toHaveTextContent("3 new notifications");
	});

	it("waits for the outer popup when a nested one closes on Escape", async () => {
		function Nested() {
			const [outer, setOuter] = useState(true);
			const [inner, setInner] = useState(true);
			return <>{outer && <Popup onClose={() => setOuter(false)} />}{inner && <Panel onClose={() => setInner(false)} />}</>;
		}
		function Panel({ onClose }: { onClose: () => void }) {
			const ref = useRef<HTMLDivElement>(null);
			useOverlayLayer(ref, { onDismiss: onClose });
			return <div ref={ref} />;
		}
		rtlRender(<Host><Nested /></Host>);
		news("Task finished");
		act(() => { fireEvent.keyDown(window, { key: "Escape" }); });
		await settle();
		expect(alerts()).toHaveLength(0);
		act(() => { fireEvent.keyDown(window, { key: "Escape" }); });
		await settle();
		expect(alerts()).toHaveLength(1);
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

	it("is not held by a hover preview, a hover readout or a hidden panel", () => {
		function Preview() {
			const ref = useRef<HTMLDivElement>(null);
			useHoverPreviewLayer(ref, true, () => {});
			return <div ref={ref} role="dialog" data-hover-preview="" />;
		}
		rtlRender(<Host><Preview /><div role="dialog" data-header-flyout="true" /></Host>);
		news("Task finished");
		expect(alerts()).toHaveLength(1);
	});

	it("a docked viewer holds only while the user works in it", async () => {
		rtlRender(<Host><div data-holds-toasts="focused"><textarea aria-label="Comment" /></div></Host>);
		news("Before");
		expect(alerts()).toHaveLength(1);
		act(() => screen.getByLabelText("Comment").focus());
		await settle(20);
		news("During");
		expect(alerts()).toHaveLength(0);
		act(() => screen.getByLabelText("Comment").blur());
		await settle();
		expect(alerts()[0]).toHaveTextContent("2 new notifications");
	});

	it("moves the pinned update prompt aside and keeps it mounted", async () => {
		function Prompt() {
			const slot = usePinnedToastSlot();
			return slot && createPortal(<div data-testid="prompt" />, slot);
		}
		const { rerender } = rtlRender(<Host><Prompt /></Host>);
		await settle(20);
		rerender(<Host><Prompt />{modal}</Host>);
		await settle(20);
		expect(screen.getByTestId("prompt").parentElement).toHaveClass("hidden");
		rerender(<Host><Prompt /></Host>);
		await settle();
		expect(screen.getByTestId("prompt").parentElement).not.toHaveClass("hidden");
	});
});

describe("the same message from the same sender", () => {
	it("becomes one card with a count", () => {
		rtlRender(<Host />);
		for (let i = 0; i < 3; i++) news("Build failed", { context: "#5 · dev-3.0" });
		news("Build failed", { context: "#6 · dev-3.0" });
		expect(alerts()).toHaveLength(2);
		expect(alerts()[0]).toHaveTextContent("×3");
		expect(alerts()[0]).toHaveTextContent("Received 3 times");
		expect(alerts()[1]).not.toHaveTextContent("×");
	});

	it("stays one card after a popup, not a summary of itself", async () => {
		const { rerender } = rtlRender(<Host>{modal}</Host>);
		for (let i = 0; i < 3; i++) news("Build failed", { context: "#5" });
		rerender(<Host />);
		await settle();
		expect(alerts()).toHaveLength(1);
		expect(alerts()[0]).toHaveTextContent("Build failed");
		expect(alerts()[0]).toHaveTextContent("×3");
	});
});

it("every toast App.tsx raises for a push is marked as background news", () => {
	const source = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
	/** The user's own action or its direct result: shown at once. */
	const ownResults = [
		"mobile.backExitToast", "toast.agent.taskGone", "streamer.projectLocked", "spaces.boardGone",
		"update.devBuildNotice", "update.upToDateVersion", "update.checkFailedDetail", "String(err", "String((err",
	];
	const calls = [...source.matchAll(/\btoast(?:\.\w+|\[\w+\])\(/g)].map((match) => source.slice(match.index, match.index! + 420));
	expect(calls.length).toBeGreaterThan(15);
	const unmarked = calls.filter((call) => {
		const statement = call.slice(0, call.indexOf(";") + 1 || undefined);
		return !statement.includes("background: true") && !ownResults.some((key) => statement.includes(key));
	});
	expect(unmarked).toEqual([]);
});
