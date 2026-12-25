import type { ReactElement } from "react";
import { act, fireEvent, render as rtlRender, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../i18n";
import { createPortal } from "react-dom";
import { _setToastArmDelayForTests, setToastSuppressed, ToastHost, toast } from "../toast";
import { Z_LAYER } from "../z-layers";

/** `ToastHost` localizes its dismiss label, so every render needs the provider. */
function render(ui: ReactElement) {
	return rtlRender(<I18nProvider>{ui}</I18nProvider>);
}

function toastCard(): Element {
	const card = screen.getByRole("alert").querySelector("[data-toast-card]");
	if (!card) throw new Error("toast card not found");
	return card;
}

function setRendererActivity(visible: boolean, focused: boolean): void {
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		value: visible ? "visible" : "hidden",
	});
	Object.defineProperty(document, "hasFocus", {
		configurable: true,
		value: () => focused,
	});
	act(() => {
		document.dispatchEvent(new Event("visibilitychange"));
		window.dispatchEvent(new Event(focused ? "focus" : "blur"));
	});
}

beforeEach(() => {
	setRendererActivity(true, true);
});

afterEach(() => {
	act(() => setToastSuppressed(false));
	vi.useRealTimers();
	setRendererActivity(true, true);
});

describe("toast service", () => {
	it("wraps a message's private part so streamer mode blurs it, and nothing else", async () => {
		render(<ToastHost />);
		act(() => {
			toast.info("Switched to the Claude Max account to apply Claude Opus 5.5.", { privateText: "Claude Max" });
		});
		const name = await screen.findByText("Claude Max");
		expect(name).toHaveClass("streamer-private");
		expect(name.parentElement).toHaveTextContent("Switched to the Claude Max account to apply Claude Opus 5.5.");
		expect(name.parentElement).not.toHaveClass("streamer-private");
	});

	it("suppresses the click that follows a drag on a clickable toast", () => {
		const onClick = vi.fn();
		render(<ToastHost />);
		act(() => {
			toast.info("Open task", { onClick, durationMs: 60_000 });
		});
		const alert = screen.getByRole("alert");
		const card = alert.querySelector("[data-toast-card]") as Element;
		act(() => {
			fireEvent.pointerDown(card, { pointerId: 1, clientX: 0 });
			fireEvent.pointerMove(card, { pointerId: 1, clientX: 30 });
			fireEvent.pointerUp(card, { pointerId: 1, clientX: 30 });
		});
		// The browser fires a click after the drag ends — it must be swallowed.
		fireEvent.click(within(alert).getByRole("button", { name: "Open task" }));
		expect(onClick).not.toHaveBeenCalled();
		expect(screen.getByText("Open task")).toBeInTheDocument();
	});

	describe("quietWhileTaskInView", () => {
		it("drops the toast when its task is the one on screen", () => {
			render(<ToastHost isTaskInView={(id) => id === "t1"} />);
			act(() => toast.info("Handed off", { taskId: "t1", quietWhileTaskInView: true }));
			expect(screen.queryByText("Handed off")).not.toBeInTheDocument();
		});

		it("never drops a toast that did not opt in, errors included", () => {
			render(<ToastHost isTaskInView={() => true} />);
			act(() => toast.error("Push failed", { taskId: "t1" }));
			expect(screen.getByText("Push failed")).toBeInTheDocument();
		});
	});

	it("never fabricates a source line for a task it cannot resolve", () => {
		render(<ToastHost resolveOrigin={() => undefined} />);
		act(() => {
			toast.error("Save failed", { taskId: "gone", durationMs: 60_000 });
		});

		const card = toastCard() as HTMLElement;
		expect(within(card).getByText("Save failed")).toBeInTheDocument();
		// No resolution -> no source line and no click target, just the message.
		expect(within(card).queryByRole("button", { name: /Save failed/ })).not.toBeInTheDocument();
		expect(card.querySelector(".font-mono")).toBeNull();
	});

	describe("source-line links and labelled actions", () => {
		function raise(card = vi.fn(), sender = vi.fn(), traffic = vi.fn()) {
			act(() => {
				toast.agent("check the payload", {
					context: "#7 Coordinator → #42 Receiver",
					clickLabel: "Open agent traffic",
					onClick: card,
					contextParts: [
						{ lead: "#7", label: "Coordinator", ariaLabel: "Open sender task #7 Coordinator", onClick: sender },
						"→",
						{ lead: "#42", label: "Receiver", suffix: "· Billing", ariaLabel: "Open recipient task #42", onClick: vi.fn() },
					],
					actions: [
						{ label: "Sender #7", emphasis: true, onClick: sender },
						{ label: "Agent traffic", onClick: traffic },
					],
					durationMs: 60_000,
				});
			});
			return { card, sender, traffic };
		}

		it("runs a link or an action alone, then dismisses — the card's click never fires", async () => {
			render(<ToastHost />);
			const { card, sender } = raise();
			await userEvent.click(screen.getByRole("button", { name: "Open sender task #7 Coordinator" }));
			expect(sender).toHaveBeenCalledTimes(1);
			expect(card).not.toHaveBeenCalled();
			expect(screen.queryByRole("alert")).toBeNull();

			const second = raise();
			await userEvent.click(screen.getByRole("button", { name: "Agent traffic" }));
			expect(second.traffic).toHaveBeenCalledTimes(1);
			expect(second.card).not.toHaveBeenCalled();
		});
	});

	it("auto-dismisses after the given duration", () => {
		vi.useFakeTimers();
		render(<ToastHost />);
		act(() => {
			toast.error("Temporary", { durationMs: 5000 });
		});
		expect(screen.getByText("Temporary")).toBeInTheDocument();
		act(() => {
			vi.advanceTimersByTime(5000);
		});
		expect(screen.queryByText("Temporary")).not.toBeInTheDocument();
	});

	it("pauses a toast while the renderer is hidden and resumes its remaining time", () => {
		vi.useFakeTimers();
		render(<ToastHost />);
		act(() => {
			toast.info("Hidden", { durationMs: 5000 });
			vi.advanceTimersByTime(2000);
		});

		setRendererActivity(false, false);
		const progress = document.querySelector("[data-toast-progress]") as HTMLElement;
		expect(progress.style.animationPlayState).toBe("paused");
		act(() => {
			vi.advanceTimersByTime(5000);
		});
		expect(screen.getByText("Hidden")).toBeInTheDocument();

		setRendererActivity(true, true);
		act(() => {
			vi.advanceTimersByTime(2999);
		});
		expect(screen.getByText("Hidden")).toBeInTheDocument();
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText("Hidden")).not.toBeInTheDocument();
	});

	it("keeps five newest entries and evicts the oldest regardless of variant or interaction", async () => {
		const user = userEvent.setup();
		const onTaskOverflow = vi.fn();
		render(<ToastHost onTaskOverflow={onTaskOverflow} />);
		act(() => {
			toast.error("Oldest", { durationMs: 60_000, taskId: "task-1" });
		});
		await user.hover(screen.getByRole("alert"));
		act(() => {
			toast.success("Second", { durationMs: 60_000 });
			toast.warning("Third", { durationMs: 60_000 });
			toast.info("Fourth", { durationMs: 60_000 });
			toast.error("Fifth", { durationMs: 60_000 });
			toast.success("Newest", { durationMs: 60_000 });
		});
		expect(screen.getAllByRole("alert")).toHaveLength(5);
		expect(screen.queryByText("Oldest")).not.toBeInTheDocument();
		expect(screen.getByText("Second")).toBeInTheDocument();
		expect(screen.getByText("Newest")).toBeInTheDocument();
		expect(onTaskOverflow).toHaveBeenCalledOnce();
		expect(onTaskOverflow).toHaveBeenCalledWith(expect.objectContaining({ message: "Oldest", taskId: "task-1" }));
	});

	it("keeps only the newest agent toast and never bells the one it replaced", () => {
		const onTaskOverflow = vi.fn();
		render(<ToastHost onTaskOverflow={onTaskOverflow} />);
		act(() => {
			toast.agent("First agent message", { durationMs: 60_000, taskId: "task-1" });
			toast.agent("Second agent message", { durationMs: 60_000, taskId: "task-2" });
		});
		expect(screen.getAllByRole("alert")).toHaveLength(1);
		expect(screen.queryByText("First agent message")).not.toBeInTheDocument();
		expect(screen.getByText("Second agent message")).toBeInTheDocument();
		expect(onTaskOverflow).not.toHaveBeenCalled();
	});

	it("does not turn a Clear all sweep into attention badges", async () => {
		const user = userEvent.setup();
		const onTaskOverflow = vi.fn();
		render(<ToastHost onTaskOverflow={onTaskOverflow} />);
		act(() => {
			toast.info("First", { durationMs: 60_000, taskId: "task-1" });
			toast.error("Second", { durationMs: 60_000, taskId: "task-2" });
		});
		await user.click(screen.getByRole("button", { name: /Clear all/ }));
		expect(onTaskOverflow).not.toHaveBeenCalled();
	});

	// `ToastHost` subscribes from a passive effect, so a push message handled in the
	// window before React flushes it used to drop the toast outright — invisible in
	// production and a source of flaky assertions in tests.
	it("delivers a toast raised before the host subscribed", async () => {
		toast.info("Raised before mount");

		render(<ToastHost />);

		expect(await screen.findByText("Raised before mount")).toBeInTheDocument();
	});

	it("queues toasts while suppressed and flushes them in order", async () => {
		render(<ToastHost />);
		setToastSuppressed(true);
		act(() => {
			toast.info("First queued");
			toast.error("Second queued");
		});

		expect(screen.queryByText("First queued")).not.toBeInTheDocument();
		expect(screen.queryByText("Second queued")).not.toBeInTheDocument();

		act(() => setToastSuppressed(false));
		expect(await screen.findByText("First queued")).toBeInTheDocument();
		expect(screen.getByText("Second queued")).toBeInTheDocument();
	});
});

describe("toast arming against stray clicks", () => {
	let now = 1_000_000;

	beforeEach(() => {
		now = 1_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => now);
		_setToastArmDelayForTests();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	function raiseClickable() {
		const card = vi.fn();
		const link = vi.fn();
		const action = vi.fn();
		act(() => {
			toast.agent("Status update", {
				durationMs: 60_000,
				clickLabel: "Open sender",
				onClick: card,
				contextParts: [{ lead: "#7", label: "Sender", ariaLabel: "Open sender task #7", onClick: link }, "→", "#42"],
				actions: [{ label: "#42", ariaLabel: "Recipient #42", onClick: action }],
			});
		});
		return { card, link, action };
	}

	it("ignores a pointer click pressed right after the toast appeared, on every destination", async () => {
		render(<ToastHost />);
		const { card, link, action } = raiseClickable();
		now += 100;

		await userEvent.click(screen.getByRole("button", { name: /^Open sender:/ }));
		await userEvent.click(screen.getByRole("button", { name: "Open sender task #7" }));
		await userEvent.click(screen.getByRole("button", { name: "Recipient #42" }));

		expect(card).not.toHaveBeenCalled();
		expect(link).not.toHaveBeenCalled();
		expect(action).not.toHaveBeenCalled();
		// Nothing was chosen, so nothing was answered: the toast stays.
		expect(screen.getByRole("alert")).toBeInTheDocument();
	});
});

describe("ToastHost over an open modal", () => {
	function Modal({ onClose }: { onClose: () => void }) {
		return createPortal(
			<div data-testid="backdrop" className="fixed inset-0" style={{ zIndex: Z_LAYER.modal }} onClick={(e) => e.target === e.currentTarget && onClose()}>
				<div role="dialog" aria-modal="true">
					<button type="button">Keep me focused</button>
				</div>
			</div>,
			document.body,
		);
	}

	it("dismisses without closing the modal or taking its focus", async () => {
		const onClose = vi.fn();
		render(<><Modal onClose={onClose} /><ToastHost /></>);
		const inside = screen.getByRole("button", { name: "Keep me focused" });
		inside.focus();
		act(() => {
			toast.info("Saved");
			toast.info("Copied");
		});

		await userEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0]);
		expect(screen.getAllByRole("alert")).toHaveLength(1);
		expect(document.activeElement).toBe(inside);

		act(() => toast.info("Sent"));
		await userEvent.click(await screen.findByRole("button", { name: /Clear all/ }));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(document.activeElement).toBe(inside);
		expect(onClose).not.toHaveBeenCalled();
	});
});
