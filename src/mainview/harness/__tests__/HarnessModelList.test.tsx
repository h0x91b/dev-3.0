import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { type ComponentProps, useState } from "react";
import type { HarnessComposerAccount } from "../../../shared/harness-conversation";
import HarnessModelList from "../HarnessModelList";
import { modelEntries } from "../model-routes";

vi.mock("../../i18n", () => ({
	useT: () => (key: string) => ({ "harness.model": "Model", "harness.modelDefault": "Account default", "harness.searchModels": "Search models" })[key] ?? key,
}));

const account: HarnessComposerAccount = { id: "acc-1", label: "Work", email: null, signedIn: true };
const entriesOf = (models: { provider: string; id: string; name: string }[]) => modelEntries([{ account, status: "ready", models }], null);
const entries = entriesOf([
	{ provider: "openai", id: "gpt-5-mini", name: "GPT-5 mini" },
	{ provider: "openai", id: "gpt-5", name: "GPT-5" },
	{ provider: "fake", id: "fake-text", name: "Fake text" },
]);

function List(props: Partial<ComponentProps<typeof HarnessModelList>>) {
	const [query, setQuery] = useState("");
	return (
		<HarnessModelList entries={entries} currentKey="fake/fake-text" accountDefault={null} asks={() => false} onPick={vi.fn()} query={query} onQuery={setQuery} onCancel={vi.fn()} empty="none" {...props} />
	);
}

function renderMenu() {
	const onPick = vi.fn();
	const onTyped = vi.fn();
	const onCancel = vi.fn();
	render(<List onPick={(entry) => onPick(entry.key)} onTyped={onTyped} onCancel={onCancel} />);
	const search = screen.getByRole("searchbox", { name: "Search models" });
	const enter = (text: string) => {
		fireEvent.change(search, { target: { value: text } });
		fireEvent.keyDown(search, { key: "Enter" });
	};
	return { onPick, onTyped, onCancel, enter, search };
}

describe("HarnessModelList: Enter in the filter (review 2654 S2)", () => {
	it("keeps the model when nothing is typed, and leaves the list", () => {
		const { onPick, onCancel, enter } = renderMenu();
		enter("");
		expect(onPick).not.toHaveBeenCalled();
		expect(onCancel).toHaveBeenCalled();
	});

	it("takes focus in the filter when it opens", () => {
		const { search } = renderMenu();
		expect(search).toHaveFocus();
	});

	it("commits the exactly typed model over a longer listed match", () => {
		const { onPick, enter } = renderMenu();
		enter("openai/gpt-5");
		expect(onPick).toHaveBeenCalledWith("openai/gpt-5");
	});

	it("commits a typed provider/id the list does not have, not the listed model it prefixes", () => {
		const { onTyped, enter } = renderMenu();
		enter("openai/gpt-5-m");
		expect(onTyped).toHaveBeenCalledWith({ provider: "openai", id: "gpt-5-m" });
	});

	it("commits the first match for a plain search word", () => {
		const { onPick, enter } = renderMenu();
		enter("mini");
		expect(onPick).toHaveBeenCalledWith("openai/gpt-5-mini");
	});

	it("does nothing on Enter when nothing matches", () => {
		const { onPick, onCancel, onTyped, enter } = renderMenu();
		enter("no such model");
		expect(onPick).not.toHaveBeenCalled();
		expect(onTyped).not.toHaveBeenCalled();
		expect(onCancel).not.toHaveBeenCalled();
	});

	it("names each provider group in the listbox", () => {
		renderMenu();
		expect(screen.getByRole("listbox", { name: "Model" })).toBeInTheDocument();
		expect(within(screen.getByRole("group", { name: "OpenAI" })).getAllByRole("option")).toHaveLength(2);
	});

	it("gives a provider one header when the launch order interleaves it with another (review 2678 D1)", () => {
		const interleaved = [
			{ provider: "anthropic", id: "claude-new", name: "Claude new" },
			{ provider: "openai", id: "gpt-6", name: "GPT-6" },
			{ provider: "anthropic", id: "claude-old", name: "Claude old" },
		];
		render(<List entries={entriesOf(interleaved)} currentKey={null} />);
		const groups = screen.getAllByRole("group");
		expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["Claude", "OpenAI"]);
		expect(within(groups[0]).getAllByRole("option").map((option) => option.textContent)).toEqual(["Claude newanthropic/claude-new", "Claude oldanthropic/claude-old"]);
	});
});
