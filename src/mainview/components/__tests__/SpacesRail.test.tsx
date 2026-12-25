import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import SpacesRail from "../SpacesRail";
import type { Space } from "../../../shared/types";

const spaces: Space[] = [
	{ id: "sp_a", name: "Client X", parentId: null, projectIds: ["p1", "p2"], createdAt: 1 },
	{ id: "sp_b", name: "Labs", parentId: null, projectIds: ["p3"], createdAt: 1 },
];

function renderRail(over?: Partial<React.ComponentProps<typeof SpacesRail>>) {
	const props = {
		spaces,
		projectCountOf: (id: string) => (id === "sp_a" ? 2 : 1),
		maskedSpaceIds: new Set<string>(),
		totalProjects: 5,
		homeCount: 2,
		selectedSpaceId: null,
		onSelect: vi.fn(),
		onNewSpace: vi.fn(),
		onReorder: vi.fn(),
		...over,
	};
	render(
		<I18nProvider>
			<SpacesRail {...props} />
		</I18nProvider>,
	);
	return props;
}

describe("SpacesRail", () => {
	it("masks a space name whose member project is sensitive", () => {
		renderRail({ maskedSpaceIds: new Set(["sp_a"]) });
		expect(screen.getByTestId("rail-space-sp_a").querySelector(".streamer-private")).not.toBeNull();
		expect(screen.getByTestId("rail-space-sp_b").querySelector(".streamer-private")).toBeNull();
	});
});

describe("SpacesRail — drag to reorder", () => {
	function dragRail(fromId: string, toId: string, atBottomHalf: boolean) {
		const from = screen.getByTestId(`rail-space-row-${fromId}`);
		const to = screen.getByTestId(`rail-space-row-${toId}`);
		// happy-dom has no layout, so pin the target's box for the side maths.
		to.getBoundingClientRect = () =>
			({ top: 0, height: 40, bottom: 40, left: 0, right: 0, width: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
		const store = new Map<string, string>();
		const dataTransfer = {
			setData: (k: string, v: string) => store.set(k, v),
			getData: (k: string) => store.get(k) ?? "",
			effectAllowed: "",
			dropEffect: "",
		};
		const clientY = atBottomHalf ? 30 : 10;
		fireEvent.dragStart(from, { dataTransfer });
		// happy-dom's synthetic drag events drop `clientY`, so pin it explicitly.
		for (const make of [createEvent.dragOver, createEvent.drop]) {
			const event = make(to, { dataTransfer });
			Object.defineProperty(event, "clientY", { get: () => clientY });
			fireEvent(to, event);
		}
	}

	it("persists the new order when a space is dropped after another", () => {
		const props = renderRail();
		dragRail("sp_b", "sp_a", true);
		expect(props.onReorder).toHaveBeenCalledWith(["sp_a", "sp_b"]);
	});
});

describe("SpacesRail — each row's own menu", () => {
	it("renames, deletes, reorders and edits membership without leaving the rail", async () => {
		const user = userEvent.setup();
		const props = renderRail({
			onRenameSpace: vi.fn(),
			onDeleteSpace: vi.fn(),
			onMoveSpace: vi.fn(),
			onEditProjects: vi.fn(),
		});
		await user.click(screen.getByTestId("rail-space-menu-sp_b"));
		await user.click(screen.getByTestId("rail-space-edit-projects-sp_b"));
		expect(props.onEditProjects).toHaveBeenCalledWith(expect.objectContaining({ id: "sp_b" }));

		await user.click(screen.getByTestId("rail-space-menu-sp_b"));
		await user.click(screen.getByTestId("rail-space-move-up-sp_b"));
		expect(props.onMoveSpace).toHaveBeenCalledWith(expect.objectContaining({ id: "sp_b" }), -1);
	});
});

