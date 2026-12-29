import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import Select, { type SelectOption } from "../Select";
import { useEscapeKey } from "../../hooks/useEscapeKey";

const options: SelectOption[] = [
	{ value: "alpha", label: "Alpha" },
	{ value: "beta", label: "Beta" },
	{ value: "gamma", label: "Gamma", disabled: true },
	{ value: "delta", label: "Delta" },
];

/** Stands in for the launch modal that owns Escape around the dropdown. */
function Harness({
	onChange,
	onOuterEscape,
	onGated,
}: {
	onChange?: (v: string) => void;
	onOuterEscape?: () => void;
	onGated?: (v: string) => void;
}) {
	const [value, setValue] = useState("alpha");
	useEscapeKey(() => onOuterEscape?.(), { enabled: !!onOuterEscape });
	return (
		<Select
			id="test-select"
			value={value}
			options={options}
			onChange={(v) => {
				setValue(v);
				onChange?.(v);
			}}
			onOptionDisabledClick={onGated}
		/>
	);
}

const trigger = () => screen.getByRole("combobox");
const activeOptionLabel = () => {
	const id = trigger().getAttribute("aria-activedescendant");
	return id ? document.getElementById(id)?.textContent?.trim() : undefined;
};

describe("Select — combobox keyboard model", () => {
	it("ArrowDown opens the list, moves the active option, and Enter commits it", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<Harness onChange={onChange} />);

		trigger().focus();
		await user.keyboard("{ArrowDown}");
		expect(trigger()).toHaveAttribute("aria-expanded", "true");
		// Opens on the current value, not on the first row.
		expect(activeOptionLabel()).toBe("Alpha");

		await user.keyboard("{ArrowDown}");
		expect(activeOptionLabel()).toBe("Beta");

		await user.keyboard("{Enter}");
		expect(onChange).toHaveBeenCalledWith("beta");
		expect(screen.queryByRole("listbox")).toBeNull();
	});

	it("Enter on a gated option explains itself instead of committing", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		const onGated = vi.fn();
		render(<Harness onChange={onChange} onGated={onGated} />);
		trigger().focus();
		await user.keyboard("{ArrowDown}g{Enter}");
		expect(onGated).toHaveBeenCalledWith("gamma");
		expect(onChange).not.toHaveBeenCalled();
	});
});

const modes: SelectOption[] = [
	{ value: "auto", label: "Auto" },
	{ value: "bypassPermissions", label: "Bypass" },
	{ value: "xhigh", label: "X-High" },
];

function CreatableHarness({
	onChange,
	initial = "auto",
	allowCustom = true,
}: {
	onChange?: (v: string) => void;
	initial?: string;
	allowCustom?: boolean;
}) {
	const [value, setValue] = useState(initial);
	return (
		<Select
			value={value}
			options={modes}
			searchable
			allowCustom={allowCustom}
			searchPlaceholder="Filter or type your own"
			customOptionLabel={(q) => `Use “${q}”`}
			emptyLabel="Nothing matches"
			onChange={(v) => {
				setValue(v);
				onChange?.(v);
			}}
		/>
	);
}

const openBtn = () => screen.getByRole("button");
const filterField = () => screen.getByRole("combobox", { name: "Filter or type your own" });

describe("Select — searchable + creatable", () => {
	it("blurs the user's own values in streamer mode: listed, typed and off-list ones, and the filter text", async () => {
		const user = userEvent.setup();
		render(<Select value="off-list" options={modes} allowCustom privateValues onChange={() => {}} />);
		expect(screen.getByText("off-list").closest(".streamer-private")).not.toBeNull();
		await user.click(openBtn());
		await user.type(screen.getByRole("combobox"), "typed");
		expect(screen.getByRole("combobox")).toHaveClass("streamer-private");
		for (const option of screen.getAllByRole("option")) expect(option.querySelector(".streamer-private")).not.toBeNull();
	});

	it("commits typed text that matches nothing as the value", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<CreatableHarness onChange={onChange} />);
		await user.click(openBtn());
		await user.type(filterField(), "yolo-mode");
		await user.click(screen.getByRole("option", { name: "Use “yolo-mode”" }));
		expect(onChange).toHaveBeenCalledWith("yolo-mode");
		expect(openBtn()).toHaveTextContent("yolo-mode");
	});
});

function InlineHarness({
	onChange,
	initial = "alpha",
	opts = options.filter((o) => !o.disabled),
	matchOn,
}: {
	onChange?: (v: string) => void;
	initial?: string;
	opts?: SelectOption[];
	matchOn?: "label" | "labelAndValue";
}) {
	const [value, setValue] = useState(initial);
	return (
		<>
			<label htmlFor="inline-select">Fruit</label>
			<Select
				id="inline-select"
				value={value}
				options={opts}
				inlineSearch
				matchOn={matchOn}
				searchPlaceholder="Search fruit"
				emptyLabel="Nothing matches"
				onChange={(v) => {
					setValue(v);
					onChange?.(v);
				}}
			/>
		</>
	);
}

const inlineField = () => screen.getByRole("combobox", { name: "Fruit" });

describe("Select — inline search field", () => {
	it("filters the list as the user types in the field, and Enter picks the first match", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<InlineHarness onChange={onChange} />);
		await user.clear(inlineField());
		await user.keyboard("del");

		expect(inlineField()).toHaveValue("del");
		expect(screen.getByRole("option", { name: "Delta" })).not.toBeNull();
		expect(screen.queryByRole("option", { name: "Beta" })).toBeNull();

		await user.keyboard("{Enter}");
		expect(onChange).toHaveBeenCalledWith("delta");
		expect(inlineField()).toHaveValue("Delta");
		expect(screen.queryByRole("listbox")).toBeNull();
	});

	it("emptying the field and pressing Enter keeps the selected option, not the first row", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<InlineHarness initial="delta" onChange={onChange} />);
		await user.click(inlineField());
		await user.keyboard("{Backspace}");
		expect(inlineField()).toHaveValue("");

		await user.keyboard("{Enter}");
		expect(onChange).not.toHaveBeenCalledWith("alpha");
		expect(inlineField()).toHaveValue("Delta");
	});
});

describe("Select — preferPrefixMatch", () => {
	const profiles = [
		{ value: "my-prod", label: "my-prod" },
		{ value: "prod", label: "prod" },
		{ value: "prod-admin", label: "prod-admin" },
		{ value: "staging", label: "staging" },
	];
	function renderProfiles(onChange: (v: string) => void, prefer = true) {
		render(
			<Select
				value=""
				options={profiles}
				allowCustom
				preferPrefixMatch={prefer}
				searchLabel="Profile"
				onChange={onChange}
			/>,
		);
	}

	it("prefers an exact name over an earlier row that only contains it", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		renderProfiles(onChange);
		await user.click(screen.getByRole("button"));
		await user.type(screen.getByRole("combobox", { name: "Profile" }), "PROD{Enter}");
		expect(onChange).toHaveBeenCalledWith("prod");
	});
});

it("keeps Enter on the same row when the options change under an open list", async () => {
	const user = userEvent.setup();
	const onChange = vi.fn();
	const list = (values: string[]) => <Select id="moving" value="c" options={values.map((value) => ({ value, label: value }))} onChange={onChange} />;
	const { rerender } = render(list(["a", "b", "c"]));
	await user.click(trigger());
	rerender(list(["c", "d", "e"]));
	await user.keyboard("{ArrowDown}");
	rerender(list(["b", "c", "x", "d"]));
	await user.keyboard("{Enter}");
	expect(onChange).toHaveBeenCalledWith("d");
	const searched = (values: string[]) => <Select id="moving" value="z" searchable options={values.map((value) => ({ value, label: value }))} onChange={onChange} />;
	rerender(searched(["m1", "m2", "z"]));
	await user.click(screen.getByRole("button"));
	await user.keyboard("m{ArrowDown}");
	rerender(searched(["m0", "m1", "m2", "z"]));
	await user.keyboard("{Enter}");
	expect(onChange).toHaveBeenLastCalledWith("m2");
});
