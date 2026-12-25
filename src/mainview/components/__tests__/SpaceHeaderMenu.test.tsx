import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import SpaceHeaderMenu from "../SpaceHeaderMenu";
import type { Space } from "../../../shared/types";

const space: Space = { id: "sp_a", name: "Labs", parentId: null, projectIds: ["p1"], createdAt: 1 };

function renderMenu(overrides: Partial<Parameters<typeof SpaceHeaderMenu>[0]> = {}) {
	const props = { space, onRename: vi.fn(), onDelete: vi.fn(), ...overrides };
	render(
		<I18nProvider>
			<SpaceHeaderMenu {...props} />
		</I18nProvider>,
	);
	return props;
}

describe("SpaceHeaderMenu", () => {
	it("marks the space hide-on-camera and offers the reverse once it is set", async () => {
		const user = userEvent.setup();
		const props = renderMenu({ onToggleSensitive: vi.fn() });
		await user.click(screen.getByTestId("space-menu-sp_a"));
		const item = screen.getByTestId("space-sensitive-sp_a");
		expect(item).toHaveTextContent("Hide on camera");
		await user.click(item);
		expect(props.onToggleSensitive).toHaveBeenCalledWith(space, true);
	});

	it("commits a rename on Enter", async () => {
		const user = userEvent.setup();
		const props = renderMenu();
		await user.click(screen.getByTestId("space-menu-sp_a"));
		await user.click(screen.getByTestId("space-rename-sp_a"));
		const input = screen.getByTestId("space-rename-input-sp_a");
		await user.clear(input);
		await user.type(input, "Research{Enter}");
		expect(props.onRename).toHaveBeenCalledWith(space, "Research");
	});

	it("ignores an empty or unchanged rename", async () => {
		const user = userEvent.setup();
		const props = renderMenu();
		await user.click(screen.getByTestId("space-menu-sp_a"));
		await user.click(screen.getByTestId("space-rename-sp_a"));
		const input = screen.getByTestId("space-rename-input-sp_a");
		await user.type(input, "{Enter}"); // unchanged
		expect(props.onRename).not.toHaveBeenCalled();

		await user.click(screen.getByTestId("space-menu-sp_a"));
		await user.click(screen.getByTestId("space-rename-sp_a"));
		const again = screen.getByTestId("space-rename-input-sp_a");
		await user.clear(again);
		expect(screen.getByTestId("space-rename-save-sp_a")).toBeDisabled();
	});

	it("asks the host to delete, and closes itself first", async () => {
		const user = userEvent.setup();
		const props = renderMenu();
		await user.click(screen.getByTestId("space-menu-sp_a"));
		await user.click(screen.getByTestId("space-delete-sp_a"));
		expect(props.onDelete).toHaveBeenCalledWith(space);
		expect(screen.queryByTestId("space-delete-sp_a")).not.toBeInTheDocument();
	});
});
