import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { HarnessModelRef } from "../../../shared/harness-conversation";
import HarnessModelMenu from "../HarnessModelMenu";

vi.mock("../../i18n", () => ({
	useT: () => (key: string) => ({ "harness.model": "Model", "harness.modelDefault": "Account default", "harness.searchModels": "Search models" })[key] ?? key,
}));

const models = [
	{ provider: "openai", id: "gpt-5-mini", name: "GPT-5 mini" },
	{ provider: "openai", id: "gpt-5", name: "GPT-5" },
	{ provider: "fake", id: "fake-text", name: "Fake text" },
];

function renderMenu(model: HarnessModelRef | null = { provider: "fake", id: "fake-text" }) {
	const onChange = vi.fn();
	render(<HarnessModelMenu model={model} models={models} failed={false} onOpen={() => {}} onChange={onChange} />);
	fireEvent.click(screen.getByRole("button", { name: "Model" }));
	const search = screen.getByRole("searchbox", { name: "Search models" });
	const enter = (text: string) => {
		fireEvent.change(search, { target: { value: text } });
		fireEvent.keyDown(search, { key: "Enter" });
	};
	return { onChange, enter, panel: screen.getByTestId("harness-model-menu") };
}

describe("HarnessModelMenu: Enter in the filter (review 2654 S2)", () => {
	it("keeps the model when nothing is typed, and closes the menu", () => {
		const { onChange, enter, panel } = renderMenu();
		enter("");
		expect(onChange).not.toHaveBeenCalled();
		expect(panel.dataset.open).toBeUndefined();
	});

	it("commits the exactly typed model over a longer listed match", () => {
		const { onChange, enter } = renderMenu();
		enter("openai/gpt-5");
		expect(onChange).toHaveBeenCalledWith({ provider: "openai", id: "gpt-5" });
	});

	it("commits a typed provider/id the list does not have, not the listed model it prefixes", () => {
		const { onChange, enter } = renderMenu();
		enter("openai/gpt-5-m");
		expect(onChange).toHaveBeenCalledWith({ provider: "openai", id: "gpt-5-m" });
	});

	it("commits the first match for a plain search word", () => {
		const { onChange, enter } = renderMenu();
		enter("mini");
		expect(onChange).toHaveBeenCalledWith({ provider: "openai", id: "gpt-5-mini" });
	});

	it("shows an off-list current model as its own selected row", () => {
		renderMenu({ provider: "custom", id: "x-1" });
		expect(screen.getByRole("option", { name: "custom/x-1" })).toHaveAttribute("aria-selected", "true");
	});

	it("announces a listbox and names each provider group", () => {
		renderMenu();
		const trigger = screen.getByRole("button", { name: "Model" });
		expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
		expect(trigger.getAttribute("aria-controls")).toBe(screen.getByTestId("harness-model-menu").id);
		expect(within(screen.getByRole("group", { name: "openai" })).getAllByRole("option")).toHaveLength(2);
	});
});
