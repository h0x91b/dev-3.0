import { render, screen, act, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";
import BottomSheet from "../BottomSheet";
import { I18nProvider } from "../../i18n";
import { closeTopBackLayer, __resetBackLayersForTests } from "../../back-navigation";
import { overlayScaleUp } from "../../zoom";

vi.mock("../../zoom", () => ({ overlayScaleUp: vi.fn(() => 1) }));
const mockedScaleUp = vi.mocked(overlayScaleUp);

beforeEach(() => {
	__resetBackLayersForTests();
	mockedScaleUp.mockReturnValue(1);
});

function renderSheet(props: Partial<React.ComponentProps<typeof BottomSheet>> = {}) {
	const onClose = props.onClose ?? vi.fn();
	render(
		<I18nProvider>
			<BottomSheet open onClose={onClose} title="Filters" testId="sheet" {...props}>
				<button type="button">Inside</button>
			</BottomSheet>
		</I18nProvider>,
	);
	return { onClose };
}

describe("BottomSheet", () => {
	it("renders nothing when closed", () => {
		render(
			<I18nProvider>
				<BottomSheet open={false} onClose={vi.fn()} title="Filters" testId="sheet">
					<span>Inside</span>
				</BottomSheet>
			</I18nProvider>,
		);
		expect(screen.queryByTestId("sheet")).not.toBeInTheDocument();
	});

	it("renders the title and children when open", () => {
		renderSheet();
		expect(screen.getByText("Filters")).toBeInTheDocument();
		expect(screen.getByText("Inside")).toBeInTheDocument();
	});

	it("a backdrop tap closes the sheet and its click presses nothing underneath; the next click works", () => {
		const under = vi.fn();
		const { onClose } = renderSheet();
		render(<button type="button" onClick={under}>Under</button>);
		fireEvent.pointerDown(screen.getByTestId("sheet"));
		expect(onClose).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByText("Under"), { detail: 1 });
		expect(under).not.toHaveBeenCalled();
		fireEvent.click(screen.getByText("Under"), { detail: 1 });
		expect(under).toHaveBeenCalledOnce();
	});

	it("moves focus into the sheet on open", () => {
		renderSheet();
		expect(screen.getByRole("dialog")).toHaveFocus();
	});

	it("closes when the backdrop is clicked", async () => {
		const { onClose } = renderSheet();
		await userEvent.click(screen.getByTestId("sheet"));
		expect(onClose).toHaveBeenCalled();
	});

	it("closes via the close button", async () => {
		const { onClose } = renderSheet();
		await userEvent.click(screen.getByLabelText("Close"));
		expect(onClose).toHaveBeenCalled();
	});

	it("closes on Escape", async () => {
		const { onClose } = renderSheet();
		await userEvent.keyboard("{Escape}");
		expect(onClose).toHaveBeenCalled();
	});

	it("registers in the Android back-layer stack while open", () => {
		const { onClose } = renderSheet();
		act(() => {
			expect(closeTopBackLayer()).toBe(true);
		});
		expect(onClose).toHaveBeenCalled();
	});

	it("scales itself up to the roomy size on top of a dense phone screen", () => {
		mockedScaleUp.mockReturnValue(1.25);
		renderSheet();
		expect(screen.getByRole("dialog")).toHaveStyle({ zoom: "1.25" });
	});

	it("divides its max height by the scale so the zoomed panel still fits the viewport", () => {
		mockedScaleUp.mockReturnValue(1.25);
		renderSheet();
		expect(screen.getByRole("dialog").style.maxHeight).toBe("calc(85dvh / 1.25)");
	});

	it("leaves its own scale alone when the screen underneath is already roomy", () => {
		renderSheet();
		expect(screen.getByRole("dialog").style.zoom).toBe("");
	});

	it("does not register a back layer when closed", () => {
		render(
			<I18nProvider>
				<BottomSheet open={false} onClose={vi.fn()} title="Filters" testId="sheet">
					<span>Inside</span>
				</BottomSheet>
			</I18nProvider>,
		);
		expect(closeTopBackLayer()).toBe(false);
	});
});
