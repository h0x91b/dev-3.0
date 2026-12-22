import { act, render, screen } from "@testing-library/react";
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
	it("exposes combobox semantics and toggles aria-expanded", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		expect(trigger()).toHaveAttribute("aria-haspopup", "listbox");
		expect(trigger()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("listbox")).toBeNull();

		await user.click(trigger());
		expect(trigger()).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByRole("listbox")).not.toBeNull();
		// The current value reads as selected; the gated row stays reachable.
		expect(screen.getByRole("option", { name: "Alpha" })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByRole("option", { name: /Gamma/ })).toHaveAttribute("aria-disabled", "true");
		expect(screen.getByRole("option", { name: /Gamma/ })).not.toBeDisabled();
	});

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

	it("Home/End jump and typeahead jumps to the first matching label", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		trigger().focus();
		await user.keyboard("{ArrowDown}{End}");
		expect(activeOptionLabel()).toBe("Delta");
		await user.keyboard("{Home}");
		expect(activeOptionLabel()).toBe("Alpha");
		await user.keyboard("b");
		expect(activeOptionLabel()).toBe("Beta");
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

	it("keeps the trigger as the only combobox when there is no filter field", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		await user.click(trigger());
		expect(screen.getAllByRole("combobox")).toHaveLength(1);
	});

	it("Escape closes the dropdown without closing the surrounding modal", async () => {
		const user = userEvent.setup();
		const onOuterEscape = vi.fn();
		render(<Harness onOuterEscape={onOuterEscape} />);

		await user.click(trigger());
		expect(screen.getByRole("listbox")).not.toBeNull();

		await user.keyboard("{Escape}");
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(onOuterEscape).not.toHaveBeenCalled();

		// Second Escape falls through to the modal.
		await user.keyboard("{Escape}");
		expect(onOuterEscape).toHaveBeenCalledTimes(1);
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
	it("moves the combobox role onto the filter field and focuses it on open", async () => {
		const user = userEvent.setup();
		render(<CreatableHarness />);
		expect(openBtn()).toHaveAttribute("aria-haspopup", "listbox");
		expect(openBtn()).not.toHaveAttribute("role", "combobox");

		await user.click(openBtn());
		expect(filterField()).toHaveFocus();
		expect(screen.getByRole("listbox")).not.toBeNull();
	});

	it("opens from the closed trigger on a typed letter, seeding the filter so typing just continues", async () => {
		const user = userEvent.setup();
		render(<CreatableHarness />);
		openBtn().focus();
		await user.keyboard("xh");
		expect(filterField()).toHaveFocus();
		expect(filterField()).toHaveValue("xh");
		expect(screen.getByRole("option", { name: "X-High" })).not.toBeNull();
		expect(screen.queryByRole("option", { name: "Auto" })).toBeNull();
	});

	it("steps from the typed text to the first match on ArrowDown, and to the last row on ArrowUp", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<CreatableHarness onChange={onChange} />);
		await user.click(openBtn());
		await user.keyboard("x{ArrowDown}{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("xhigh");

		await user.click(openBtn());
		await user.keyboard("x{ArrowUp}{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("x");
	});

	it("keeps every key of a burst that lands before the filter field takes focus", () => {
		render(<CreatableHarness />);
		const trigger = openBtn();
		trigger.focus();
		act(() => {
			for (const key of ["x", "h", "i"]) trigger.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
		});
		expect(filterField()).toHaveValue("xhi");
	});

	it("keeps the filter focused and the list open when Enter finds nothing to pick, so ArrowDown still reaches an alwaysShow row", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		const withAction: SelectOption[] = [
			{ value: "alpha", label: "Alpha" },
			{ value: "__action__", label: "+ Connect", alwaysShow: true },
		];
		render(<Select value="alpha" options={withAction} searchable searchPlaceholder="Filter models" onChange={onChange} />);
		await user.click(openBtn());
		const field = screen.getByRole("combobox", { name: "Filter models" });
		await user.keyboard("zzz{Enter}");
		expect(onChange).not.toHaveBeenCalled();
		expect(field).toHaveFocus();
		expect(screen.getByRole("listbox")).toBeInTheDocument();

		await user.keyboard("{ArrowDown}{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("__action__");
	});

	it("still picks an alwaysShow row on Enter when the query names it", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		const withAction: SelectOption[] = [
			{ value: "alpha", label: "Alpha" },
			{ value: "__action__", label: "+ Connect", alwaysShow: true },
		];
		render(<Select value="alpha" options={withAction} searchable searchPlaceholder="Filter models" onChange={onChange} />);
		await user.click(openBtn());
		await user.keyboard("connect{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("__action__");
	});

	it("highlights no alwaysShow row when a key typed on the closed trigger matches nothing else", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		const withAction: SelectOption[] = [
			{ value: "alpha", label: "Alpha" },
			{ value: "__action__", label: "+ Connect", alwaysShow: true },
		];
		render(<Select value="alpha" options={withAction} searchable searchPlaceholder="Filter models" onChange={onChange} />);
		openBtn().focus();
		await user.keyboard("z{Enter}");
		expect(onChange).not.toHaveBeenCalled();

		await user.keyboard("{Escape}");
		openBtn().focus();
		await user.keyboard("a{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("alpha");
	});

	it("blurs the user's own values in streamer mode: listed, typed and off-list ones, and the filter text", async () => {
		const user = userEvent.setup();
		render(<Select value="off-list" options={modes} allowCustom privateValues onChange={() => {}} />);
		expect(screen.getByText("off-list").closest(".streamer-private")).not.toBeNull();
		await user.click(openBtn());
		await user.type(screen.getByRole("combobox"), "typed");
		expect(screen.getByRole("combobox")).toHaveClass("streamer-private");
		for (const option of screen.getAllByRole("option")) expect(option.querySelector(".streamer-private")).not.toBeNull();
	});

	it("filters options loosely, so “xhigh” finds “X-High”", async () => {
		const user = userEvent.setup();
		render(<CreatableHarness />);
		await user.click(openBtn());
		await user.type(filterField(), "xhigh");
		expect(screen.getByRole("option", { name: "X-High" })).not.toBeNull();
		expect(screen.queryByRole("option", { name: "Auto" })).toBeNull();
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

	it("Enter commits the active row, so typing then Enter is enough", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<CreatableHarness onChange={onChange} />);
		await user.click(openBtn());
		await user.type(filterField(), "bypass{Enter}");
		expect(onChange).toHaveBeenCalledWith("bypassPermissions");
	});

	it("shows an off-list current value as a selected row", async () => {
		const user = userEvent.setup();
		render(<CreatableHarness initial="claude-opus-6" />);
		expect(openBtn()).toHaveTextContent("claude-opus-6");
		await user.click(openBtn());
		expect(screen.getByRole("option", { name: "claude-opus-6" })).toHaveAttribute("aria-selected", "true");
	});

	it("says so when nothing matches and custom values are off", async () => {
		const user = userEvent.setup();
		render(<CreatableHarness allowCustom={false} />);
		await user.click(openBtn());
		await user.type(filterField(), "zzz");
		expect(screen.getByText("Nothing matches")).not.toBeNull();
		expect(screen.queryAllByRole("option")).toHaveLength(0);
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
	it("is one text field showing the selected label, with no second filter field in the list", async () => {
		const user = userEvent.setup();
		render(<InlineHarness />);
		expect(inlineField()).toHaveValue("Alpha");

		await user.click(inlineField());
		expect(screen.getByRole("listbox")).not.toBeNull();
		expect(screen.getAllByRole("combobox")).toHaveLength(1);
		expect(screen.getAllByRole("option")).toHaveLength(3);
	});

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

	it("says so when nothing matches", async () => {
		const user = userEvent.setup();
		render(<InlineHarness />);
		await user.clear(inlineField());
		await user.keyboard("zzz");
		expect(screen.getByText("Nothing matches")).not.toBeNull();
		expect(screen.queryAllByRole("option")).toHaveLength(0);
	});

	it("Escape closes the list and puts the selected label back", async () => {
		const user = userEvent.setup();
		render(<InlineHarness />);
		await user.clear(inlineField());
		await user.keyboard("del");
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(inlineField()).toHaveValue("Alpha");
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

	it("emptying a field typed into keeps the selection too", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<InlineHarness initial="delta" onChange={onChange} />);
		await user.click(inlineField());
		await user.keyboard("be");
		await user.keyboard("{Backspace}{Backspace}{Enter}");
		expect(onChange).not.toHaveBeenCalledWith("alpha");
		expect(onChange).not.toHaveBeenCalledWith("beta");
		expect(inlineField()).toHaveValue("Delta");
	});

	it("with matchOn label, an id-valued option is not listed for text found only in its id", async () => {
		const user = userEvent.setup();
		const idValued: SelectOption[] = [
			{ value: "8f3ade12-0b6e-4c1a-9e2d-5a7b1c3d4e6f", label: "acme-web" },
			{ value: "c0de4b7a-2f91-4e8d-b6a3-1d9e7f5c2a08", label: "mobile-app" },
			{ value: "17b9f2c4-6a0e-4d3b-8c5f-9e2a4b6d8f01", label: "design-system" },
		];
		render(<InlineHarness initial={idValued[0].value} opts={idValued} matchOn="label" />);
		await user.clear(inlineField());
		await user.keyboard("de");

		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["design-system"]);
	});

	it("matches an option's searchText as well as its label, but never its value under matchOn label", async () => {
		const user = userEvent.setup();
		const captioned: SelectOption[] = [
			{ value: "__sentinel-a__", label: "acme-web", searchText: "OpenRouter" },
			{ value: "__sentinel-b__", label: "mobile-app" },
		];
		render(<InlineHarness initial={captioned[0].value} opts={captioned} matchOn="label" />);
		await user.clear(inlineField());
		await user.keyboard("openrouter");
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["acme-web"]);

		await user.clear(inlineField());
		await user.keyboard("sentinel");
		expect(screen.queryAllByRole("option")).toHaveLength(0);
		expect(screen.getByText("Nothing matches")).toBeInTheDocument();
	});

	it("matches label and searchText each on its own, never across the seam between them", async () => {
		const user = userEvent.setup();
		const captioned: SelectOption[] = [{ value: "opus", label: "Opus", searchText: "OpenRouter" }];
		render(<InlineHarness initial="opus" opts={captioned} matchOn="label" />);
		await user.clear(inlineField());
		await user.keyboard("sope");
		expect(screen.queryAllByRole("option")).toHaveLength(0);
	});

	it("does not commit an alwaysShow row on Enter when the query matches nothing else", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		const withAction: SelectOption[] = [
			{ value: "alpha", label: "Alpha" },
			{ value: "__action__", label: "+ Connect", alwaysShow: true },
		];
		render(<InlineHarness opts={withAction} onChange={onChange} />);
		await user.clear(inlineField());
		await user.keyboard("zzz{Enter}");
		expect(onChange).not.toHaveBeenCalledWith("__action__");

		await user.clear(inlineField());
		await user.keyboard("alp{Enter}");
		expect(onChange).toHaveBeenLastCalledWith("alpha");
	});

	it("keeps an alwaysShow option listed under a query nothing matches, with the empty label above it", async () => {
		const user = userEvent.setup();
		const withAction: SelectOption[] = [
			{ value: "alpha", label: "Alpha" },
			{ value: "beta", label: "Beta" },
			{ value: "__action__", label: "+ Connect", alwaysShow: true },
		];
		render(<InlineHarness opts={withAction} />);
		await user.clear(inlineField());
		await user.keyboard("zzz");
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["+ Connect"]);
		expect(screen.getByText("Nothing matches")).toBeInTheDocument();

		await user.clear(inlineField());
		await user.keyboard("alp");
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Alpha", "+ Connect"]);
		expect(screen.queryByText("Nothing matches")).toBeNull();
	});
});

describe("section headings", () => {
	const sectioned: SelectOption[] = [
		{ value: "a", label: "Alpha", section: "Yours" },
		{ value: "b", label: "Beta", section: "Yours" },
		{ value: "c", label: "Gamma", section: "Locked", disabled: true },
	];

	function SectionHarness() {
		const [value, setValue] = useState("a");
		return <Select id="sectioned" value={value} options={sectioned} onChange={setValue} />;
	}

	it("renders each heading once, above its first option", async () => {
		const user = userEvent.setup();
		render(<SectionHarness />);
		await user.click(trigger());
		expect(screen.getAllByText("Yours")).toHaveLength(1);
		expect(screen.getAllByText("Locked")).toHaveLength(1);
	});

	it("keeps headings out of the listbox's options, so arrow keys still count right", async () => {
		const user = userEvent.setup();
		render(<SectionHarness />);
		await user.click(trigger());
		// Three options, not five: a heading that became a row would break both
		// keyboard navigation and what a screen reader announces.
		expect(screen.getAllByRole("option")).toHaveLength(3);
	});

	it("moves the active option straight from the last of one section to the first of the next", async () => {
		const user = userEvent.setup();
		render(<SectionHarness />);
		await user.click(trigger());
		await user.keyboard("{ArrowDown}{ArrowDown}");
		expect(activeOptionLabel()).toMatch(/Gamma/);
	});
});

describe("dividers and the active row", () => {
	const divided: SelectOption[] = [
		{ value: "a", label: "Alpha" },
		{ value: "b", label: "Beta" },
		{ value: "manage", label: "Manage", divider: true },
	];

	function DividerHarness() {
		const [value, setValue] = useState("a");
		return <Select id="divided" value={value} options={divided} onChange={setValue} />;
	}

	it("draws a separator that is not an option, so arrow keys step straight over it", async () => {
		const user = userEvent.setup();
		render(<DividerHarness />);
		await user.click(trigger());
		expect(screen.getAllByRole("separator")).toHaveLength(1);
		expect(screen.getAllByRole("option")).toHaveLength(3);
		await user.keyboard("{ArrowDown}{ArrowDown}");
		expect(activeOptionLabel()).toBe("Manage");
	});

	it("marks the active row with a fill, never a ring, and keeps it apart from the selected row", async () => {
		const user = userEvent.setup();
		render(<DividerHarness />);
		await user.click(trigger());
		await user.keyboard("{ArrowDown}");
		const active = screen.getByRole("option", { name: "Beta" });
		expect(active.className).not.toContain("ring-");
		expect(active.className).toContain("bg-overlay-hover");
		expect(screen.getByRole("option", { name: "Alpha" }).className).toContain("bg-accent/15");
	});
});

describe("growList", () => {
	function widthOf(): { width: string; minWidth: string } {
		const panel = document.querySelector("[role=listbox]") as HTMLElement;
		return { width: panel.style.width, minWidth: panel.style.minWidth };
	}

	it("keeps the panel pinned to the trigger's width by default", async () => {
		const user = userEvent.setup();
		render(<Select value="a" options={[{ value: "a", label: "Alpha" }]} onChange={() => {}} />);
		await user.click(screen.getByRole("combobox"));
		// The measured trigger width, not a keyword. (jsdom measures 0.)
		expect(widthOf().width).not.toBe("max-content");
		expect(widthOf().minWidth).toBe("");
	});

	it("lets the panel grow past the trigger when asked, with the trigger as the floor", async () => {
		const user = userEvent.setup();
		render(<Select value="a" options={[{ value: "a", label: "Alpha" }]} onChange={() => {}} growList />);
		await user.click(screen.getByRole("combobox"));
		const { width, minWidth } = widthOf();
		expect(width).toBe("max-content");
		// The floor is set from the trigger, so a short list still fills the field.
		expect(minWidth).not.toBe("");
	});

	it("keeps a grown panel inside the window gutter, measuring it before the entry scale", async () => {
		// The panel is measured while its entry transition still scales it to 0.98: its
		// bounding rect then reads 2% narrow, which let it run into the window edge.
		const rect = (r: Partial<DOMRect>) => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, ...r, toJSON() {} }) as DOMRect;
		const restore = [
			vi.spyOn(window, "innerWidth", "get").mockReturnValue(420),
			vi.spyOn(window, "innerHeight", "get").mockReturnValue(800),
			vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
				if (this.getAttribute("role") === "listbox") return rect({ width: 300 * 0.98, height: 100 * 0.98 });
				return rect({ top: 20, bottom: 50, left: 300, right: 400, width: 100, height: 30 });
			}),
			vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
				return this.getAttribute("role") === "listbox" ? 300 : 0;
			}),
			vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
				return this.getAttribute("role") === "listbox" ? 100 : 0;
			}),
		];
		try {
			const user = userEvent.setup();
			render(<Select value="a" options={[{ value: "a", label: "Alpha" }]} onChange={() => {}} growList />);
			await user.click(screen.getByRole("combobox"));
			const panel = document.querySelector("[role=listbox]") as HTMLElement;
			// 420 window − 300 panel − 8 gutter.
			expect(panel.style.left).toBe("112px");
		} finally {
			for (const spy of restore) spy.mockRestore();
		}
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

	it("commits the first row starting with the typed text on Enter", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		renderProfiles(onChange);
		await user.click(screen.getByRole("button"));
		await user.type(screen.getByRole("combobox", { name: "Profile" }), "stag");
		const field = screen.getByRole("combobox", { name: "Profile" });
		expect(field).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "staging" }).id);
		await user.keyboard("{Enter}");
		expect(onChange).toHaveBeenCalledWith("staging");
	});

	it("prefers an exact name over an earlier row that only contains it", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		renderProfiles(onChange);
		await user.click(screen.getByRole("button"));
		await user.type(screen.getByRole("combobox", { name: "Profile" }), "PROD{Enter}");
		expect(onChange).toHaveBeenCalledWith("prod");
	});

	it("still commits the typed text when no row starts with it", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		renderProfiles(onChange);
		await user.click(screen.getByRole("button"));
		await user.type(screen.getByRole("combobox", { name: "Profile" }), "rod-ad{Enter}");
		expect(onChange).toHaveBeenCalledWith("rod-ad");
	});

	it("keeps the typed text without the option", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		renderProfiles(onChange, false);
		await user.click(screen.getByRole("button"));
		await user.type(screen.getByRole("combobox", { name: "Profile" }), "stag{Enter}");
		expect(onChange).toHaveBeenCalledWith("stag");
	});
});
