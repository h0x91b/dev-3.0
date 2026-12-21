import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { registerOverlayLayer } from "../overlay-layers";
import { useFocusTrap } from "../useFocusTrap";

function Dialog({ empty = false }: { empty?: boolean }) {
	const ref = useFocusTrap<HTMLDivElement>();
	return (
		<div ref={ref} role="dialog" tabIndex={-1}>
			{!empty && (
				<>
					<button>first</button>
					<button>middle</button>
					<button>last</button>
				</>
			)}
		</div>
	);
}

describe("useFocusTrap", () => {
	it("moves focus into the container on mount", () => {
		render(<Dialog />);
		const dialog = screen.getByRole("dialog");
		expect(dialog.contains(document.activeElement)).toBe(true);
	});

	it("Tab from the last focusable wraps to the first", async () => {
		const user = userEvent.setup();
		render(<Dialog />);
		const dialog = screen.getByRole("dialog");

		screen.getByText("last").focus();
		await user.tab();

		expect(document.activeElement).toBe(screen.getByText("first"));
		expect(dialog.contains(document.activeElement)).toBe(true);
	});

	it("Shift+Tab from the first focusable wraps to the last", async () => {
		const user = userEvent.setup();
		render(<Dialog />);

		screen.getByText("first").focus();
		await user.tab({ shift: true });

		expect(document.activeElement).toBe(screen.getByText("last"));
	});

	it("Tab from the container itself goes to the first focusable", async () => {
		const user = userEvent.setup();
		render(<Dialog />);
		const dialog = screen.getByRole("dialog");

		dialog.focus();
		await user.tab();

		expect(document.activeElement).toBe(screen.getByText("first"));
	});

	// Regression: the first Tab after the dialog auto-focuses its container must
	// land on the FIRST focusable (not skip it to the second). The container is
	// focused on mount, so the first forward Tab must not be swallowed.
	it("does not skip the first focusable on the opening Tab", async () => {
		const user = userEvent.setup();
		render(<Dialog />);
		const dialog = screen.getByRole("dialog");
		expect(document.activeElement).toBe(dialog); // auto-focused container

		await user.tab();
		expect(document.activeElement).toBe(screen.getByText("first"));

		await user.tab();
		expect(document.activeElement).toBe(screen.getByText("middle"));
	});

	it("keeps focus from escaping to elements outside the container", async () => {
		const user = userEvent.setup();
		const outside = document.createElement("button");
		outside.textContent = "outside";
		document.body.appendChild(outside);

		render(<Dialog />);
		const dialog = screen.getByRole("dialog");

		for (let i = 0; i < 8; i++) {
			await user.tab();
			expect(dialog.contains(document.activeElement)).toBe(true);
			expect(document.activeElement).not.toBe(outside);
		}

		document.body.removeChild(outside);
	});

	it("does nothing harmful when there are no focusable children", async () => {
		const user = userEvent.setup();
		render(<Dialog empty />);
		const dialog = screen.getByRole("dialog");

		// Container is focused on mount; Tab is swallowed (preventDefault), focus stays put.
		await user.tab();
		expect(document.activeElement).toBe(dialog);
	});

	it("does not steal focus from an autoFocus child", () => {
		function DialogWithInput() {
			const ref = useFocusTrap<HTMLDivElement>();
			return (
				<div ref={ref} role="dialog" tabIndex={-1}>
					<input autoFocus aria-label="name" />
					<button>ok</button>
				</div>
			);
		}
		render(<DialogWithInput />);
		expect(document.activeElement).toBe(screen.getByLabelText("name"));
	});

	it("restores focus to the previously focused element on unmount", () => {
		const trigger = document.createElement("button");
		trigger.textContent = "trigger";
		document.body.appendChild(trigger);
		trigger.focus();
		expect(document.activeElement).toBe(trigger);

		const { unmount } = render(<Dialog />);
		// Focus moved into the dialog.
		expect(document.activeElement).not.toBe(trigger);

		unmount();
		expect(document.activeElement).toBe(trigger);

		document.body.removeChild(trigger);
	});

	describe("when one dialog replaces another in the same commit", () => {
		function Swappable({ which }: { which: "a" | "b" | null }) {
			if (which === null) return null;
			return <InputDialog key={which} label={which} />;
		}
		function InputDialog({ label }: { label: string }) {
			const ref = useFocusTrap<HTMLDivElement>();
			return (
				<div ref={ref} role="dialog" tabIndex={-1}>
					{/* biome-ignore lint/a11y/noAutofocus: mirrors the palette input */}
					<input aria-label={label} autoFocus />
				</div>
			);
		}

		it("leaves focus in the new dialog and restores the original trigger when it closes", () => {
			const trigger = document.createElement("button");
			document.body.appendChild(trigger);
			trigger.focus();

			const { rerender } = render(<Swappable which="a" />);
			expect(document.activeElement).toBe(screen.getByLabelText("a"));

			rerender(<Swappable which="b" />);
			expect(document.activeElement).toBe(screen.getByLabelText("b"));

			rerender(<Swappable which={null} />);
			expect(document.activeElement).toBe(trigger);
			trigger.remove();
		});

		it("still returns focus into an outer dialog when a nested one closes", () => {
			function Nested({ inner }: { inner: boolean }) {
				const ref = useFocusTrap<HTMLDivElement>();
				return (
					<div ref={ref} role="dialog" tabIndex={-1}>
						<button>outer</button>
						{inner && <InputDialog label="inner" />}
					</div>
				);
			}
			const { rerender } = render(<Nested inner={false} />);
			screen.getByText("outer").focus();
			rerender(<Nested inner />);
			expect(document.activeElement).toBe(screen.getByLabelText("inner"));
			rerender(<Nested inner={false} />);
			expect(document.activeElement).toBe(screen.getByText("outer"));
		});
	});

	// A portalled dropdown / popover is a sibling of the dialog on document.body,
	// so without the overlay-layer stack the trap pulled focus straight back into
	// the dialog and the panel's rows were unreachable by keyboard.
	describe("with an open portalled panel", () => {
		function renderWithPanel(rowsTabbable: boolean, passive = false) {
			const panel = document.createElement("div");
			panel.innerHTML = rowsTabbable
				? `<button>row one</button><button>row two</button>`
				: `<button tabindex="-1">option one</button><button tabindex="-1">option two</button>`;
			document.body.appendChild(panel);
			const unregister = registerOverlayLayer(panel, () => {}, { passive });
			const view = render(<Dialog />);
			return {
				panel,
				cleanup: () => {
					unregister();
					view.unmount();
					document.body.removeChild(panel);
				},
			};
		}

		it("pulls the first Tab out of the dialog and into the panel", async () => {
			const user = userEvent.setup();
			const { panel, cleanup } = renderWithPanel(true);

			screen.getByText("middle").focus();
			await user.tab();

			expect(document.activeElement).toBe(screen.getByText("row one"));
			expect(panel.contains(document.activeElement)).toBe(true);
			cleanup();
		});

		it("cycles Tab within the panel instead of the dialog behind it", async () => {
			const user = userEvent.setup();
			const { panel, cleanup } = renderWithPanel(true);

			screen.getByText("row two").focus();
			await user.tab();

			expect(document.activeElement).toBe(screen.getByText("row one"));
			expect(panel.contains(document.activeElement)).toBe(true);
			cleanup();
		});

		it("leaves the dialog ring alone for a hover preview, which closes when focus moves on", async () => {
			const user = userEvent.setup();
			const { panel, cleanup } = renderWithPanel(true, true);

			screen.getByText("first").focus();
			await user.tab();

			expect(document.activeElement).toBe(screen.getByText("middle"));
			expect(panel.contains(document.activeElement)).toBe(false);
			cleanup();
		});

		it("leaves the dialog ring alone for a roving-focus listbox", async () => {
			// `Select` keeps focus on its trigger and roves with
			// aria-activedescendant, so its rows are tabindex="-1" and must not
			// capture Tab.
			const user = userEvent.setup();
			const { cleanup } = renderWithPanel(false);

			screen.getByText("first").focus();
			await user.tab();

			expect(document.activeElement).toBe(screen.getByText("middle"));
			cleanup();
		});
	});

	// WKWebView under macOS's default keyboard setting (Full Keyboard Access off)
	// moves Tab only between text fields and selects, document-wide. A trap that
	// wrapped only at its own first/last element let that move skip the dialog's
	// buttons and land on the board behind it.
	describe("when the native Tab skips buttons (WKWebView default keyboard mode)", () => {
		/** Dispatches Tab like a browser, then performs WebKit's default-mode move unless prevented. */
		function webkitDefaultTab(shift = false) {
			const from = document.activeElement ?? document.body;
			const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true });
			from.dispatchEvent(event);
			if (event.defaultPrevented) return;
			const stops = Array.from(document.querySelectorAll<HTMLElement>("input, textarea, select"));
			const ahead = stops.filter((el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
			const behind = stops.filter((el) => el.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING);
			const target = shift ? behind[behind.length - 1] : ahead[0];
			if (target) target.focus();
			else (from as HTMLElement).blur?.();
		}

		function FormDialog({ onFieldKeyDown }: { onFieldKeyDown?: (e: ReactKeyboardEvent) => void }) {
			const ref = useFocusTrap<HTMLDivElement>();
			return (
				<div ref={ref} role="dialog" tabIndex={-1}>
					<button>help</button>
					<button>close</button>
					<input aria-label="project" onKeyDown={onFieldKeyDown} />
					<textarea aria-label="description" onKeyDown={onFieldKeyDown} />
					<button>create</button>
				</div>
			);
		}

		let search: HTMLInputElement;
		beforeEach(() => {
			search = document.createElement("input");
			search.setAttribute("aria-label", "search");
			document.body.prepend(search);
		});
		afterEach(() => search.remove());

		it("Shift+Tab from the first text field steps onto the button before it, not the page behind", () => {
			render(<FormDialog />);
			screen.getByLabelText("project").focus();

			webkitDefaultTab(true);
			expect(document.activeElement).toBe(screen.getByText("close"));
			webkitDefaultTab(true);
			expect(document.activeElement).toBe(screen.getByText("help"));
			webkitDefaultTab(true);
			expect(document.activeElement).toBe(screen.getByText("create"));
		});

		it("Tab from the last text field steps onto the trailing button, then wraps", () => {
			render(<FormDialog />);
			screen.getByLabelText("description").focus();

			webkitDefaultTab();
			expect(document.activeElement).toBe(screen.getByText("create"));
			webkitDefaultTab();
			expect(document.activeElement).toBe(screen.getByText("help"));
		});

		it("leaves Tab to a field that claims it, like an autocomplete accepting a suggestion", () => {
			render(<FormDialog onFieldKeyDown={(e) => e.key === "Tab" && e.preventDefault()} />);
			const description = screen.getByLabelText("description");
			description.focus();

			webkitDefaultTab();
			expect(document.activeElement).toBe(description);
		});

		it("pulls focus back when a handler stops propagation and the native move leaves the dialog", async () => {
			render(<FormDialog onFieldKeyDown={(e) => e.stopPropagation()} />);
			screen.getByLabelText("project").focus();

			webkitDefaultTab(true);
			expect(document.activeElement).toBe(search);
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(document.activeElement).toBe(screen.getByText("create"));
		});
	});

	it("asks for a visible focus ring when it moves focus", async () => {
		const user = userEvent.setup();
		render(<Dialog />);
		const middle = screen.getByText("middle");
		const focus = vi.spyOn(middle, "focus");

		screen.getByText("first").focus();
		await user.tab();

		expect(focus).toHaveBeenCalledWith({ focusVisible: true });
	});

	it("skips an element that refuses focus", async () => {
		const user = userEvent.setup();
		render(<Dialog />);
		Object.defineProperty(screen.getByText("middle"), "focus", { value: () => {} });

		screen.getByText("first").focus();
		await user.tab();

		expect(document.activeElement).toBe(screen.getByText("last"));
	});

	it("treats a radio group as one Tab stop on its checked button", async () => {
		const user = userEvent.setup();
		function RadioDialog() {
			const ref = useFocusTrap<HTMLDivElement>();
			return (
				<div ref={ref} role="dialog" tabIndex={-1}>
					<button>before</button>
					<input type="radio" name="kind" aria-label="a" />
					<input type="radio" name="kind" aria-label="b" defaultChecked />
					<button>after</button>
				</div>
			);
		}
		render(<RadioDialog />);

		screen.getByText("before").focus();
		await user.tab();
		expect(document.activeElement).toBe(screen.getByLabelText("b"));
		await user.tab();
		expect(document.activeElement).toBe(screen.getByText("after"));
	});

	it("lets only the dialog on top move focus when another is portalled over it", async () => {
		const user = userEvent.setup();
		function Inner() {
			const ref = useFocusTrap<HTMLDivElement>();
			return createPortal(
				<div ref={ref} role="alertdialog" tabIndex={-1}>
					<button>yes</button>
					<button>no</button>
				</div>,
				document.body,
			);
		}
		function Outer({ inner }: { inner: boolean }) {
			const ref = useFocusTrap<HTMLDivElement>();
			return (
				<div ref={ref} role="dialog" tabIndex={-1}>
					<button>outer</button>
					{inner && <Inner />}
				</div>
			);
		}
		const { rerender } = render(<Outer inner={false} />);
		rerender(<Outer inner />);

		screen.getByText("yes").focus();
		await user.tab();
		expect(document.activeElement).toBe(screen.getByText("no"));
		await user.tab();
		expect(document.activeElement).toBe(screen.getByText("yes"));
	});
});
