import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarnessThinkingLevel } from "../../../shared/harness-conversation";
import { EffortSlider } from "../EffortSlider";

vi.mock("../../i18n", () => ({
	useT: () => (key: string) => key.replace("harness.effortLevel.", "").replace("harness.", ""),
}));

const LEVELS: HarnessThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

function renderSlider(value: HarnessThinkingLevel | null) {
	const onChange = vi.fn();
	const view = render(<EffortSlider levels={LEVELS} value={value} onChange={onChange} titleId="effort" />);
	const slider = screen.getByRole("slider");
	const rerender = (next: HarnessThinkingLevel | null) => view.rerender(<EffortSlider levels={LEVELS} value={next} onChange={onChange} titleId="effort" />);
	return { slider, onChange, rerender };
}

describe("EffortSlider while its saves are in flight", () => {
	afterEach(() => vi.useRealTimers());

	it("steps from the last pick, not the saved level, so held arrow keys lose no steps", () => {
		const { slider, onChange } = renderSlider("off");
		for (let i = 0; i < 3; i++) fireEvent.keyDown(slider, { key: "ArrowRight" });
		expect(onChange.mock.calls.map(([level]) => level)).toEqual(["minimal", "low", "medium"]);
		expect(slider.getAttribute("aria-valuenow")).toBe("3");
	});

	it("follows the saved level once it arrives, and falls back to it when a save never lands", () => {
		vi.useFakeTimers();
		const { slider, rerender } = renderSlider("off");
		fireEvent.keyDown(slider, { key: "End" });
		rerender("minimal");
		expect(slider.getAttribute("aria-valuenow")).toBe("4");
		rerender("high");
		fireEvent.keyDown(slider, { key: "Home" });
		act(() => vi.advanceTimersByTime(3_000));
		expect(slider.getAttribute("aria-valuenow")).toBe("4");
	});

	it("steps from the level Default runs and marks it on the track", () => {
		const onChange = vi.fn();
		render(<EffortSlider levels={LEVELS} value={null} fallback="low" onChange={onChange} titleId="effort" />);
		const slider = screen.getByRole("slider");
		expect(slider.getAttribute("aria-valuenow")).toBe("2");
		expect(screen.getByTestId("harness-effort-default-mark")).toBeInTheDocument();
		fireEvent.keyDown(slider, { key: "ArrowLeft" });
		expect(onChange).toHaveBeenLastCalledWith("minimal");
	});
});
