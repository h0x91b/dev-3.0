import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import SpaceProjectsModal from "../SpaceProjectsModal";
import type { Project, Space } from "../../../shared/types";

const space: Space = { id: "sp_a", name: "Labs", parentId: null, projectIds: ["p9"], createdAt: 1 };
// The dialog re-reads membership per write, so the mock must know p9 is a member
// of Labs and of one other space it must not lose.
const file = {
	version: 1 as const,
	order: ["sp_a", "sp_b"],
	spaces: [
		space,
		{ id: "sp_b", name: "Clients", parentId: null, projectIds: ["p9"], createdAt: 1 },
	],
};

vi.mock("../../toast", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getSpaces: vi.fn(() => Promise.resolve(file)),
			setProjectSpaces: vi.fn(() => Promise.resolve({ file, autoDeleted: [] })),
		},
	},
}));

const proj = (id: string, name: string, path: string): Project => ({
	id,
	name,
	path,
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
});

const projects = [
	proj("p1", "benchmark-waf", "/dev/work/benchmark-waf"),
	proj("p2", "home-infra", "/dev/personal/home-infra"),
	proj("p9", "already-member", "/dev/already"),
];

beforeEach(() => vi.clearAllMocks());

function renderModal(over?: Partial<React.ComponentProps<typeof SpaceProjectsModal>>) {
	const props = { space, projects, onClose: vi.fn(), onCreateProject: vi.fn(), ...over };
	render(
		<I18nProvider>
			<SpaceProjectsModal {...props} />
		</I18nProvider>,
	);
	return props;
}

describe("SpaceProjectsModal", () => {
	it("adds a ticked project", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		const props = renderModal();
		await user.click(screen.getByTestId("space-projects-p1"));
		await user.click(screen.getByTestId("space-projects-save"));
		await waitFor(() => expect(props.onClose).toHaveBeenCalled());
		expect(api.request.setProjectSpaces).toHaveBeenCalledWith({ projectId: "p1", spaceIds: ["sp_a"] });
	});

	it("removes an unticked member and leaves its other spaces alone", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		const props = renderModal();
		await user.click(screen.getByTestId("space-projects-p9"));
		await user.click(screen.getByTestId("space-projects-save"));
		await waitFor(() => expect(props.onClose).toHaveBeenCalled());
		expect(api.request.setProjectSpaces).toHaveBeenCalledWith({ projectId: "p9", spaceIds: ["sp_b"] });
	});

	it("says the space itself is gone when its last member is unticked", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		const { toast } = await import("../../toast");
		(api.request.setProjectSpaces as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			file,
			autoDeleted: [space],
		});
		const props = renderModal();
		await user.click(screen.getByTestId("space-projects-p9"));
		await user.click(screen.getByTestId("space-projects-save"));
		// Wait on the dialog closing, not on the toast: closing is the last step of
		// the same save, so the toast is already in by then and the assertion does
		// not race a second timeout under a loaded machine.
		await waitFor(() => expect(props.onClose).toHaveBeenCalled());
		expect((toast.info as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain("Labs");
	});
});
