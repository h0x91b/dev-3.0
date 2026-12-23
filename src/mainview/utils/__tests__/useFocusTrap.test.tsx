import { fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import userEvent from "@testing-library/user-event";
import { registerOverlayLayer } from "../overlay-layers";
import { trapCovers, useFocusTrap } from "../useFocusTrap";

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

	it("covers what is outside the dialog, only while it is mounted", () => {
		const { unmount } = render(<Dialog />);
		expect(trapCovers(document.body)).toBe(true);
		expect(trapCovers(screen.getByText("first"))).toBe(false);
		unmount();
		expect(trapCovers(document.body)).toBe(false);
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

	// WebKit without macOS Full Keyboard Access skips buttons on Tab, so a native move
	// the trap let through can jump past its first/last and out of the dialog. These
	// tests play the browser: the Tab keydown goes through, then focus lands outside.
	describe("when the browser's own Tab order leaves the dialog", () => {
		function withOutside() {
			const outside = document.createElement("input");
			outside.setAttribute("aria-label", "outside");
			document.body.appendChild(outside);
			return { outside, cleanup: () => document.body.removeChild(outside) };
		}

		it("wraps a Shift+Tab that escaped to the last focusable", () => {
			const { outside, cleanup } = withOutside();
			render(<Dialog />);
			const middle = screen.getByText("middle");
			middle.focus();

			fireEvent.keyDown(middle, { key: "Tab", shiftKey: true });
			outside.focus();

			expect(document.activeElement).toBe(screen.getByText("last"));
			cleanup();
		});

		it("wraps a Tab that escaped to the first focusable", () => {
			const { outside, cleanup } = withOutside();
			render(<Dialog />);
			const middle = screen.getByText("middle");
			middle.focus();

			fireEvent.keyDown(middle, { key: "Tab" });
			outside.focus();

			expect(document.activeElement).toBe(screen.getByText("first"));
			cleanup();
		});

		it("does not let the outside element see the escaped focus", () => {
			const { outside, cleanup } = withOutside();
			const onFocusIn = vi.fn();
			outside.addEventListener("focusin", onFocusIn);
			render(<Dialog />);
			const middle = screen.getByText("middle");
			middle.focus();

			fireEvent.keyDown(middle, { key: "Tab" });
			outside.focus();

			expect(onFocusIn).not.toHaveBeenCalled();
			cleanup();
		});

		it("pulls focus back when the Tab left the page entirely", async () => {
			render(<Dialog />);
			const middle = screen.getByText("middle");
			middle.focus();

			fireEvent.keyDown(middle, { key: "Tab", shiftKey: true });
			middle.blur();
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(document.activeElement).toBe(screen.getByText("last"));
		});

		// The ends native order skipped are the buttons; wrapping onto one would put a
		// Shift+Tabbing user on a submit button.
		function FieldDialog() {
			const ref = useFocusTrap<HTMLDivElement>();
			return (
				<div ref={ref} role="dialog" tabIndex={-1}>
					<button>close</button>
					<input aria-label="title" />
					<textarea aria-label="body" />
					<button>submit</button>
				</div>
			);
		}

		it("wraps an escaped Shift+Tab to the last field native order stops on, not a button", () => {
			const { outside, cleanup } = withOutside();
			render(<FieldDialog />);
			const title = screen.getByLabelText("title");
			title.focus();

			fireEvent.keyDown(title, { key: "Tab", shiftKey: true });
			outside.focus();

			expect(document.activeElement).toBe(screen.getByLabelText("body"));
			cleanup();
		});

		it("wraps an escaped Tab to the first field native order stops on, not a button", () => {
			const { outside, cleanup } = withOutside();
			render(<FieldDialog />);
			const body = screen.getByLabelText("body");
			body.focus();

			fireEvent.keyDown(body, { key: "Tab" });
			outside.focus();

			expect(document.activeElement).toBe(screen.getByLabelText("title"));
			cleanup();
		});

		it("falls back to the dialog itself when the wrap target ignores focus", () => {
			const { outside, cleanup } = withOutside();
			render(<FieldDialog />);
			const body = screen.getByLabelText("body");
			// Stands in for a hidden or inert field: focus() does nothing.
			Object.defineProperty(screen.getByLabelText("title"), "focus", { value: () => {} });
			body.focus();

			fireEvent.keyDown(body, { key: "Tab" });
			outside.focus();

			expect(document.activeElement).toBe(screen.getByRole("dialog"));
			cleanup();
		});

		it("leaves a Tab a component prevented alone, even when focus then moves outside", () => {
			const { outside, cleanup } = withOutside();
			render(<Dialog />);
			const middle = screen.getByText("middle");
			middle.focus();
			middle.addEventListener("keydown", (e) => e.preventDefault());

			fireEvent.keyDown(middle, { key: "Tab" });
			outside.focus();

			expect(document.activeElement).toBe(outside);
			cleanup();
		});

		it("leaves focus that moved outside without a Tab alone", () => {
			const { outside, cleanup } = withOutside();
			render(<Dialog />);
			screen.getByText("middle").focus();

			outside.focus();

			expect(document.activeElement).toBe(outside);
			cleanup();
		});

		it("leaves a Tab into an open portalled panel alone", () => {
			const panel = document.createElement("div");
			panel.innerHTML = `<input aria-label="panel field">`;
			document.body.appendChild(panel);
			const unregister = registerOverlayLayer(panel, () => {}, { passive: true });
			render(<Dialog />);
			const middle = screen.getByText("middle");
			middle.focus();

			fireEvent.keyDown(middle, { key: "Tab" });
			const field = panel.querySelector("input") as HTMLInputElement;
			field.focus();

			expect(document.activeElement).toBe(field);
			unregister();
			document.body.removeChild(panel);
		});
	});

	// A confirm() host opened over a modal: both traps are live, the inner one portalled
	// to body. Only the trap holding focus may answer Tab.
	describe("with a dialog portalled over another", () => {
		function Inner() {
			const ref = useFocusTrap<HTMLDivElement>();
			return (
				<div ref={ref} role="alertdialog" tabIndex={-1}>
					<button>inner-a</button>
					<button>inner-b</button>
					<button>inner-c</button>
				</div>
			);
		}
		function Outer() {
			const ref = useFocusTrap<HTMLDivElement>();
			return (
				<div ref={ref} role="dialog" tabIndex={-1}>
					<button>outer-a</button>
					<button>outer-b</button>
					{createPortal(<Inner />, document.body)}
				</div>
			);
		}

		it("lets Tab walk the inner dialog instead of jumping to its first element", async () => {
			const user = userEvent.setup();
			render(<Outer />);
			screen.getByText("inner-a").focus();

			await user.tab();
			expect(document.activeElement).toBe(screen.getByText("inner-b"));
			await user.tab();
			expect(document.activeElement).toBe(screen.getByText("inner-c"));
		});

		it("gives the first Tab to the inner dialog when both mount in one commit", async () => {
			const user = userEvent.setup();
			render(<Outer />);
			(document.activeElement as HTMLElement | null)?.blur();

			await user.tab();
			expect(document.activeElement).toBe(screen.getByText("inner-a"));
		});

		it("catches an escape from the inner dialog into the one underneath", () => {
			function FieldInner() {
				const ref = useFocusTrap<HTMLDivElement>();
				return (
					<div ref={ref} role="alertdialog" tabIndex={-1}>
						<button>cancel</button>
						<input aria-label="inner-field" />
						<button>accept</button>
					</div>
				);
			}
			function FieldOuter({ inner }: { inner: boolean }) {
				const ref = useFocusTrap<HTMLDivElement>();
				return (
					<div ref={ref} role="dialog" tabIndex={-1}>
						<input aria-label="outer-field" />
						{inner && createPortal(<FieldInner />, document.body)}
					</div>
				);
			}
			const { rerender } = render(<FieldOuter inner={false} />);
			rerender(<FieldOuter inner />);
			const innerField = screen.getByLabelText("inner-field");
			innerField.focus();

			fireEvent.keyDown(innerField, { key: "Tab", shiftKey: true });
			screen.getByLabelText("outer-field").focus();

			expect(document.activeElement).toBe(innerField);
		});

		it("wraps within the inner dialog in both directions", async () => {
			const user = userEvent.setup();
			render(<Outer />);
			screen.getByText("inner-c").focus();

			await user.tab();
			expect(document.activeElement).toBe(screen.getByText("inner-a"));
			await user.tab({ shift: true });
			expect(document.activeElement).toBe(screen.getByText("inner-c"));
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

		it("ignores a layer opened before the dialog when the dialog is a layer itself", async () => {
			// A file picker over the dialog that opened it: Tab must not jump back into the dialog behind.
			const user = userEvent.setup();
			const { panel, cleanup } = renderWithPanel(true);
			const unregister = registerOverlayLayer(screen.getByRole("dialog"), () => {});

			screen.getByText("first").focus();
			await user.tab();

			expect(document.activeElement).toBe(screen.getByText("middle"));
			expect(panel.contains(document.activeElement)).toBe(false);
			unregister();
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

		it("catches a native Tab that leaves the panel for the dialog behind it", () => {
			const { panel, cleanup } = renderWithPanel(true);
			const rowTwo = screen.getByText("row two");
			rowTwo.focus();

			fireEvent.keyDown(rowTwo, { key: "Tab", shiftKey: true });
			screen.getByText("middle").focus();

			expect(panel.contains(document.activeElement)).toBe(true);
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
});
