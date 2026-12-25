/**
 * The import preview. What matters here: the first screen is one ticked
 * checkbox, the list only appears when asked for, and an offer nobody asked for
 * disappears without a word when there is nothing to offer.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import ImportConversationsModal from "../ImportConversationsModal";
import type { Project } from "../../../shared/types";
import type { ImportableConversationView } from "../../../shared/conversation-import-model";

const mocks = vi.hoisted(() => ({
	scan: vi.fn(),
	importConversations: vi.fn(),
	markOffered: vi.fn(),
	success: vi.fn(),
	error: vi.fn(),
}));

vi.mock("../../toast", () => ({ toast: { success: mocks.success, error: mocks.error, info: vi.fn() } }));
vi.mock("../../analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("../../rpc", () => ({
	api: {
		request: {
			scanImportableConversations: mocks.scan,
			importConversations: mocks.importConversations,
			markConversationImportOffered: mocks.markOffered,
		},
	},
}));

const project = { id: "p1", name: "dev-3.0", path: "/code/dev-3.0" } as Project;

function conversation(over: Partial<ImportableConversationView> = {}): ImportableConversationView {
	return {
		source: "claude",
		sessionId: "sess-1",
		title: "Fix the parser",
		titledFromRequest: false,
		workingDir: "/code/dev-3.0",
		lastActivityMs: Date.now() - 2 * 24 * 60 * 60 * 1000,
		turns: 12,
		targetStatus: "user-questions",
		...over,
	};
}

function renderModal(over: Partial<React.ComponentProps<typeof ImportConversationsModal>> = {}) {
	const props = { project, onClose: vi.fn(), ...over };
	render(
		<I18nProvider>
			<ImportConversationsModal {...props} />
		</I18nProvider>,
	);
	return props;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.scan.mockResolvedValue({ conversations: [conversation()] });
	mocks.importConversations.mockResolvedValue({ imported: 1, tasks: [], problems: [] });
	mocks.markOffered.mockResolvedValue({ project });
});

describe("ImportConversationsModal", () => {
	it("imports everything the scan found when the default is left alone", async () => {
		const user = userEvent.setup();
		mocks.scan.mockResolvedValue({ conversations: [conversation(), conversation({ sessionId: "sess-2" })] });
		const props = renderModal();

		await user.click(await screen.findByTestId("import-conversations-submit"));
		await waitFor(() => expect(mocks.importConversations).toHaveBeenCalledWith({
			projectId: "p1",
			sessionIds: ["sess-1", "sess-2"],
		}));
		expect(props.onClose).toHaveBeenCalled();
	});

	it("imports only the rows still ticked after unselecting them all", async () => {
		const user = userEvent.setup();
		mocks.scan.mockResolvedValue({ conversations: [conversation(), conversation({ sessionId: "sess-2" })] });
		renderModal();

		await user.click(await screen.findByTestId("import-conversations-partial"));
		await user.click(screen.getByText("Unselect all"));
		await user.click(screen.getByTestId("import-conversation-sess-2"));
		await user.click(screen.getByTestId("import-conversations-submit"));

		await waitFor(() => expect(mocks.importConversations).toHaveBeenCalledWith({
			projectId: "p1",
			sessionIds: ["sess-2"],
		}));
	});

	it("does not burn the offer when the scan itself failed", async () => {
		mocks.scan.mockRejectedValue(new Error("disk on fire"));
		const props = renderModal({ autoOffer: true });
		await waitFor(() => expect(props.onClose).toHaveBeenCalled());
		expect(mocks.markOffered).not.toHaveBeenCalled();
	});

	describe("declining the offer after Add Project", () => {
		it("never imports from the keyboard without the Import button", async () => {
			const user = userEvent.setup();
			renderModal({ autoOffer: true });
			expect(await screen.findByTestId("import-conversations-all")).toHaveFocus();
			await user.keyboard("{Enter}");
			await user.keyboard(" ");
			expect(mocks.importConversations).not.toHaveBeenCalled();
		});
	});
});
