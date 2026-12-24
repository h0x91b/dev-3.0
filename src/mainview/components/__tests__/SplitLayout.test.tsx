import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import SplitLayout from "../SplitLayout";

const WIDTH_KEY = "dev3-split-sidebar-width";

function renderSplit() {
	render(<SplitLayout kanbanContent={<span>sidebar</span>} terminalContent={<span>terminal</span>} />);
	const panel = screen.getByText("sidebar").parentElement as HTMLElement;
	return { panel, divider: panel.nextElementSibling as HTMLElement };
}

describe("SplitLayout sidebar width", () => {
	beforeEach(() => localStorage.clear());

	it("stops at 240px when dragged narrower", () => {
		const { panel, divider } = renderSplit();
		fireEvent.mouseDown(divider, { clientX: 500 });
		fireEvent.mouseMove(document, { clientX: 100 });
		expect(panel.style.width).toBe("240px");
		fireEvent.mouseUp(document, { clientX: 100 });
		expect(panel.style.width).toBe("240px");
		expect(localStorage.getItem(WIDTH_KEY)).toBe("240");
	});

	it("opens at the default width when the saved width is below the minimum", () => {
		localStorage.setItem(WIDTH_KEY, "239");
		expect(renderSplit().panel.style.width).toBe("240px");
	});

	it("keeps a saved width above the minimum", () => {
		localStorage.setItem(WIDTH_KEY, "241");
		expect(renderSplit().panel.style.width).toBe("241px");
	});
});
