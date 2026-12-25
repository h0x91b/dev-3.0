import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import ProjectSpacesField, { applyDeferredSpaces } from "../ProjectSpacesField";
import type { SpacesFile } from "../../../shared/types";

const file: SpacesFile = {
	version: 1,
	spaces: [
		{ id: "sp_a", name: "Alpha", parentId: null, projectIds: ["p1"], createdAt: 1 },
		{ id: "sp_b", name: "Beta", parentId: null, projectIds: ["p2"], createdAt: 1 },
	],
	order: ["sp_a", "sp_b"],
};

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getSpaces: vi.fn(() => Promise.resolve(file)),
			setProjectSpaces: vi.fn(() => Promise.resolve({ file, autoDeleted: [] })),
			createSpace: vi.fn(() =>
				Promise.resolve({ id: "sp_new", name: "New", parentId: null, projectIds: ["p1"], createdAt: 2 }),
			),
		},
	},
}));

const toastMock = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock("../../toast", () => ({ toast: toastMock }));

beforeEach(() => {
	vi.clearAllMocks();
});

describe("ProjectSpacesField — connected mode", () => {
	it("persists a toggle through setProjectSpaces", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		render(
			<I18nProvider>
				<ProjectSpacesField projectId="p1" />
			</I18nProvider>,
		);
		await waitFor(() => expect(screen.getByTestId("space-chip-sp_a")).toBeInTheDocument());
		await user.click(screen.getByTestId("project-spaces-edit"));
		await user.click(screen.getByTestId("space-picker-row-sp_b"));
		expect(api.request.setProjectSpaces).toHaveBeenCalledWith({ projectId: "p1", spaceIds: ["sp_a", "sp_b"] });
	});
});

describe("applyDeferredSpaces", () => {
	it("creates every typed name, then writes the whole membership set once", async () => {
		const { api } = await import("../../rpc");
		await applyDeferredSpaces("p9", { spaceIds: ["sp_a"], newNames: ["AI"] });
		expect(api.request.createSpace).toHaveBeenCalledWith({ name: "AI", projectIds: ["p9"] });
		expect(api.request.setProjectSpaces).toHaveBeenCalledWith({ projectId: "p9", spaceIds: ["sp_a", "sp_new"] });
	});
});
