import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LabelFilterBar from "../LabelFilterBar";
import { I18nProvider } from "../../i18n";
import type { Label } from "../../../shared/types";
import type { FilterFunnelGroup } from "../../utils/taskFacets";

const LABELS: Label[] = [
	{ id: "l1", name: "Bug", color: "#ef4444" },
	{ id: "l2", name: "Feature", color: "#22c55e" },
];

const GROUPS: FilterFunnelGroup[] = [
	{ id: "priority", options: [{ facet: "priority", value: "P0", label: "P0 — Highest" }] },
	{ id: "status", options: [{ facet: "status", value: "review-by-user", label: "Your Review" }] },
	{
		id: "labels",
		options: [
			{ facet: "label", value: "Bug", label: "Bug", color: "#ef4444" },
			{ facet: "label", value: "Feature", label: "Feature", color: "#22c55e" },
		],
	},
];

function renderBar(props: Partial<React.ComponentProps<typeof LabelFilterBar>> = {}) {
	const onSearchChange = props.onSearchChange ?? vi.fn();
	render(
		<I18nProvider>
			<LabelFilterBar
				labels={props.labels ?? LABELS}
				searchQuery={props.searchQuery ?? ""}
				onSearchChange={onSearchChange}
				filterGroups={props.filterGroups ?? GROUPS}
				disableGlobalFindShortcut={props.disableGlobalFindShortcut}
			/>
		</I18nProvider>,
	);
	return { onSearchChange };
}

describe("LabelFilterBar — priority quick-filter (view of the string)", () => {
	it("clicking a priority chip inserts its token", async () => {
		const user = userEvent.setup();
		const { onSearchChange } = renderBar({ searchQuery: "" });
		await user.click(screen.getByRole("button", { name: /priority P0/i }));
		expect(onSearchChange).toHaveBeenCalledWith("priority:P0");
	});
});

describe("LabelFilterBar — inline label chips as a view of the string", () => {
	it("toggles the label token on chip click (add)", async () => {
		const user = userEvent.setup();
		const { onSearchChange } = renderBar({ labels: LABELS, searchQuery: "" });
		await user.click(screen.getByRole("button", { name: "Bug" }));
		expect(onSearchChange).toHaveBeenCalledWith("label:Bug");
	});
});

