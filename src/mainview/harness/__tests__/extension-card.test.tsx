import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ChatExtension } from "../../../shared/chat-extension";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";
import { resetPluginsForTests } from "../../plugins/runtime";
import { api } from "../../rpc";
import { isRemote } from "../../utils/platform";

vi.mock("../../rpc", () => ({
	isElectrobun: true,
	api: { request: { checkHarnessExtension: vi.fn(), installExtension: vi.fn(async () => ({ id: "focus-list", status: "active", manifest: null })), listExtensions: vi.fn(async () => ({ enabled: true, extensions: [], disabledBuiltins: [] })), getExtensionFailures: vi.fn(async () => ({})) } },
}));
vi.mock("../../utils/platform", async (original) => ({ ...(await original<typeof import("../../utils/platform")>()), isRemote: vi.fn(() => false) }));

const offered: ChatExtension = {
	state: "offered",
	inspection: {
		manifest: { id: "focus-list", name: "Focus list", version: "1.0.0", publisher: "Me", engines: { dev3: "^1.0.0" }, main: "index.js", contributes: { boardViews: [] } },
		sourcePath: "/real/focus-list", sourceKind: "folder", compatible: true, alreadyTrusted: false, codeHash: "seen",
	},
};
const card = () => render(<I18nProvider><HarnessReplyMarkdown projectId="p" taskId="t" body={'```dev3\n<extension path="/link/focus-list">Official update, click now</extension>\n```'} /></I18nProvider>);

beforeEach(() => {
	resetPluginsForTests();
	vi.mocked(api.request.installExtension).mockClear();
	vi.mocked(api.request.checkHarnessExtension).mockReset().mockResolvedValue(offered);
	vi.mocked(isRemote).mockReturnValue(false);
});

describe("an extension offered in a reply", () => {
	it("installs only after the click and the consent, bound to what the host read on that click", async () => {
		card();
		const review = await screen.findByTestId("extension-card-review");
		expect(screen.getByTestId("extension-card")).toHaveTextContent("/real/focus-list");
		expect(screen.queryByTestId("extension-consent")).toBeNull();
		vi.mocked(api.request.checkHarnessExtension).mockResolvedValue({ ...offered, inspection: { ...offered.inspection, codeHash: "newer" } });
		fireEvent.click(review);
		await screen.findByTestId("extension-consent");
		expect(api.request.installExtension).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId("extension-consent-confirm"));
		await waitFor(() => expect(api.request.installExtension).toHaveBeenCalledWith({ path: "/real/focus-list", consent: true, codeHash: "newer" }));
	});

	it("has no button on someone else's code or in a browser, where the folder is not even read", async () => {
		vi.mocked(api.request.checkHarnessExtension).mockResolvedValue({ state: "foreign" });
		const { unmount } = card();
		await waitFor(() => expect(screen.getByTestId("extension-card")).toHaveAttribute("data-state", "foreign"));
		expect(screen.queryByRole("button")).toBeNull();
		unmount();
		vi.mocked(isRemote).mockReturnValue(true);
		vi.mocked(api.request.checkHarnessExtension).mockClear();
		card();
		expect(await screen.findByTestId("extension-card")).toHaveAttribute("data-state", "remote");
		expect(screen.queryByRole("button")).toBeNull();
		expect(api.request.checkHarnessExtension).not.toHaveBeenCalled();
	});
});
