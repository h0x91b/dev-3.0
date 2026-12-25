import { fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import userEvent from "@testing-library/user-event";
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
	it("Tab from the last focusable wraps to the first", async () => {
		const user = userEvent.setup();
		render(<Dialog />);
		const dialog = screen.getByRole("dialog");

		screen.getByText("last").focus();
		await user.tab();

		expect(document.activeElement).toBe(screen.getByText("first"));
		expect(dialog.contains(document.activeElement)).toBe(true);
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
	});

	// A confirm() host opened over a modal: both traps are live, the inner one portalled
	// to body. Only the trap holding focus may answer Tab.
	describe("with a dialog portalled over another", () => {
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

		it("cycles Tab within the panel instead of the dialog behind it", async () => {
			const user = userEvent.setup();
			const { panel, cleanup } = renderWithPanel(true);

			screen.getByText("row two").focus();
			await user.tab();

			expect(document.activeElement).toBe(screen.getByText("row one"));
			expect(panel.contains(document.activeElement)).toBe(true);
			cleanup();
		});
	});
});
