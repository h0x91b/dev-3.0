import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { HarnessModelRef } from "../../../shared/harness-conversation";
import HarnessModelList from "../HarnessModelList";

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
	const onCancel = vi.fn();
	render(<HarnessModelList model={model} models={models} failed={false} onChange={onChange} onCancel={onCancel} />);
	const search = screen.getByRole("searchbox", { name: "Search models" });
	const enter = (text: string) => {
		fireEvent.change(search, { target: { value: text } });
		fireEvent.keyDown(search, { key: "Enter" });
	};
	return { onChange, onCancel, enter, search };
}

describe("HarnessModelList: Enter in the filter (review 2654 S2)", () => {
	it("keeps the model when nothing is typed, and leaves the list", () => {
		const { onChange, onCancel, enter } = renderMenu();
		enter("");
		expect(onChange).not.toHaveBeenCalled();
		expect(onCancel).toHaveBeenCalled();
	});

	it("takes focus in the filter when it opens", () => {
		const { search } = renderMenu();
		expect(search).toHaveFocus();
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

	it("names each provider group in the listbox", () => {
		renderMenu();
		expect(screen.getByRole("listbox", { name: "Model" })).toBeInTheDocument();
		expect(within(screen.getByRole("group", { name: "openai" })).getAllByRole("option")).toHaveLength(2);
	});

	it("gives a provider one header when the launch order interleaves it with another (review 2678 D1)", () => {
		const interleaved = [
			{ provider: "anthropic", id: "claude-new", name: "Claude new" },
			{ provider: "openai", id: "gpt-6", name: "GPT-6" },
			{ provider: "anthropic", id: "claude-old", name: "Claude old" },
		];
		render(<HarnessModelList model={null} models={interleaved} failed={false} onChange={vi.fn()} onCancel={vi.fn()} />);
		const groups = screen.getAllByRole("group");
		expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["anthropic", "openai"]);
		expect(within(groups[0]).getAllByRole("option").map((option) => option.textContent)).toEqual(["Claude newanthropic/claude-new", "Claude oldanthropic/claude-old"]);
	});
});
