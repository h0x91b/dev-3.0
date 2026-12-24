import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { SharedArtifact, SharedImage } from "../../shared/types";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";
import TaskImageViewer from "../components/TaskImageViewer";
import TaskArtifactViewer from "../components/TaskArtifactViewer";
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
const ARTIFACT: SharedArtifact = { id: "a1", kind: "html", title: "Report", name: "a1.html", storedPath: "/wt/shared-artifacts/a1/a1.html", originalPath: "/tmp/a1.html", bytes: 1, createdAt: 1, assets: [] };

let dock: HTMLDivElement | null = null;
afterEach(() => {
	dock?.remove();
	dock = null;
	queuedAgentRequests.requests = [];
});

function mountDock(): HTMLDivElement {
	dock = document.createElement("div");
	document.body.appendChild(dock);
	return dock;
}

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

	it("artifact viewer in fullscreen: the request waits, and opens once fullscreen ends", async () => {
		const slot = mountDock();
		render(<Page viewer={<TaskArtifactViewer taskId="t1" artifacts={[ARTIFACT]} initialIndex={0} dock={slot} onClose={vi.fn()} />} />);
		await screen.findByTestId("artifact-viewer");
		await userEvent.click(screen.getByTestId("artifact-viewer-fullscreen"));
		expect(screen.getByTestId("artifact-viewer")).toHaveAttribute("data-fullscreen", "true");

		askToComplete();
		expect(screen.queryByText("Complete seq 7?")).toBeNull();

		await userEvent.click(screen.getByTestId("artifact-viewer-fullscreen"));
		expect(await screen.findByText("Complete seq 7?")).toBeInTheDocument();
	});

	it("artifact viewer as a popup: the request waits until it closes", async () => {
		const { rerender } = render(<Page viewer={<TaskArtifactViewer taskId="t1" artifacts={[ARTIFACT]} initialIndex={0} onClose={vi.fn()} />} />);
		expect(await screen.findByTestId("artifact-viewer")).toHaveAttribute("data-presentation", "popup");
		askToComplete();
		expect(screen.queryByText("Complete seq 7?")).toBeNull();

		rerender(<Page viewer={null} />);
		expect(await screen.findByText("Complete seq 7?")).toBeInTheDocument();
	});

	it("the docked artifact panel holds nothing: the task beside it is live", async () => {
		const slot = mountDock();
		render(<Page viewer={<TaskArtifactViewer taskId="t1" artifacts={[ARTIFACT]} initialIndex={0} dock={slot} onClose={vi.fn()} />} />);
		expect(await screen.findByTestId("artifact-viewer")).toHaveAttribute("data-presentation", "docked");
		askToComplete();
		expect(screen.getByText("Complete seq 7?")).toBeInTheDocument();
	});

	it("keeps a queued launch request's auto-approval held while the media viewer is open", async () => {
		queuedAgentRequests.requests = [{ id: "launch-1" }];
		const { rerender } = render(<Page viewer={<TaskImageViewer images={[IMAGE]} initialIndex={0} onClose={vi.fn()} />} />);
		await screen.findByTestId("image-viewer-close");
		// The user has not typed or clicked: without the viewer this would be an absent user's request.
		expect(agentRequestsHeldForInput()).toEqual(["launch-1"]);
		rerender(<Page viewer={null} />);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});
});
