import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { SharedImage } from "../../shared/types";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";
import TaskImageViewer from "../components/TaskImageViewer";
import { agentRequestsHeldForInput, queuedAgentRequests } from "../unsolicited-dialog-turn";

vi.mock("../rpc", () => ({
	api: {
		request: {
			readImageBase64: vi.fn().mockResolvedValue({ dataUrl: "data:image/png;base64,AAAA" }),
			getSharedMediaUrl: vi.fn(),
			readArtifactContent: vi.fn().mockResolvedValue({ html: "<!doctype html><html><head></head><body>hi</body></html>", assets: [], downloadKind: "html" }),
			readArtifactDownload: vi.fn(),
			openArtifactInBrowser: vi.fn(),
			sendArtifactMessageToAgent: vi.fn(),
		},
	},
}));

const IMAGE: SharedImage = { id: "i1", storedPath: "/wt/shared-images/i1.png", originalPath: "/tmp/i1.png", name: "i1.png", mime: "image/png", bytes: 1, createdAt: 1 };

let dock: HTMLDivElement | null = null;
afterEach(() => {
	dock?.remove();
	dock = null;
	queuedAgentRequests.ids = [];
});

function Page({ viewer }: { viewer: ReactNode }) {
	return <I18nProvider><ConfirmHost />{viewer}</I18nProvider>;
}

/** An agent's completion ask, as `dev3 task move --status completed` raises it. */
function askToComplete() {
	act(() => { void confirm({ title: "Complete seq 7?", message: "The agent asks to complete it.", confirmLabel: "Complete", agentInitiated: true }); });
}

describe("a full-screen viewer holds unsolicited dialogs", () => {
	it("media viewer: a completion request stays off screen until the viewer closes", async () => {
		const { rerender } = render(<Page viewer={<TaskImageViewer images={[IMAGE]} initialIndex={0} onClose={vi.fn()} />} />);
		await screen.findByTestId("image-viewer-close");
		askToComplete();
		expect(screen.queryByText("Complete seq 7?")).toBeNull();

		rerender(<Page viewer={null} />);
		expect(await screen.findByText("Complete seq 7?")).toBeInTheDocument();
	});

	it("keeps a queued launch request's auto-approval held while the media viewer is open", async () => {
		queuedAgentRequests.ids = ["launch-1"];
		const { rerender } = render(<Page viewer={<TaskImageViewer images={[IMAGE]} initialIndex={0} onClose={vi.fn()} />} />);
		await screen.findByTestId("image-viewer-close");
		// The user has not typed or clicked: without the viewer this would be an absent user's request.
		expect(agentRequestsHeldForInput()).toEqual(["launch-1"]);
		rerender(<Page viewer={null} />);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});
});
