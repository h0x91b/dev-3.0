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

	it("stops at 230px when dragged narrower", () => {
		const { panel, divider } = renderSplit();
		fireEvent.mouseDown(divider, { clientX: 500 });
		fireEvent.mouseMove(document, { clientX: 100 });
		expect(panel.style.width).toBe("230px");
		fireEvent.mouseUp(document, { clientX: 100 });
		expect(panel.style.width).toBe("230px");
		expect(localStorage.getItem(WIDTH_KEY)).toBe("230");
	});

	it("opens at the default width when the saved width is below the minimum", () => {
		localStorage.setItem(WIDTH_KEY, "200");
		expect(renderSplit().panel.style.width).toBe("240px");
	});

	it("keeps a saved width at the minimum", () => {
		localStorage.setItem(WIDTH_KEY, "230");
		expect(renderSplit().panel.style.width).toBe("230px");
	});
});
