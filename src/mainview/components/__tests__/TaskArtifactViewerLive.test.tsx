import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { LiveArtifact, SharedArtifact } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TaskArtifactViewer from "../TaskArtifactViewer";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			readArtifactContent: vi.fn(),
			readArtifactDownload: vi.fn(),
			openArtifactInBrowser: vi.fn(),
			createArtifactLink: vi.fn(),
			sendArtifactMessageToAgent: vi.fn(),
			liveArtifactOp: vi.fn(),
			openLiveArtifactInBrowser: vi.fn(),
			adoptLiveArtifact: vi.fn(),
		},
	},
}));
vi.mock("../../utils/platform", () => ({ isMac: () => true, isRemote: () => false }));
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
import { api } from "../../rpc";
import { confirm } from "../../confirm";
const request = vi.mocked(api.request, true);

function artifact(id: string): SharedArtifact {
	return { id, kind: "html", title: `Artifact ${id}`, name: `${id}.html`, storedPath: `/wt/shared-artifacts/${id}/${id}.html`, originalPath: "/tmp/x.html", bytes: 1, createdAt: 1, assets: [] };
}

function live(pageRev = 1, title = "Board"): LiveArtifact {
	return { pageRev, createdAt: 1, updatedAt: 1, page: { ...artifact(`page${pageRev}`), title } };
}

function renderViewer(props: { artifacts?: SharedArtifact[]; live?: LiveArtifact; initialIndex?: number; taskStatus?: "in-progress" | "completed" }) {
	const element = (next: typeof props) => (
		<I18nProvider>
			<TaskArtifactViewer
				taskId="task-9"
				projectId="p1"
				taskStatus={next.taskStatus ?? "in-progress"}
				artifacts={next.artifacts ?? [artifact("a")]}
				live={next.live}
				initialIndex={next.initialIndex ?? 0}
				onClose={vi.fn()}
			/>
		</I18nProvider>
	);
	const view = render(element(props));
	return { ...view, update: (next: typeof props) => view.rerender(element({ ...props, ...next })) };
}

function fromFrame(frame: HTMLIFrameElement, data: Record<string, unknown>) {
	const event = new MessageEvent("message", { data });
	Object.defineProperty(event, "source", { value: frame.contentWindow });
	window.dispatchEvent(event);
}

beforeEach(() => {
	vi.clearAllMocks();
	request.readArtifactContent.mockResolvedValue({ html: "<!doctype html><html><head></head><body>x</body></html>", assets: [], downloadKind: "html" });
	request.liveArtifactOp.mockResolvedValue({ ok: true, result: { rev: 1 } });
	request.adoptLiveArtifact.mockResolvedValue(live(2));
	request.openLiveArtifactInBrowser.mockResolvedValue(undefined);
});

describe("TaskArtifactViewer — live page", () => {
	it("runs the page's dev3.live requests as the task's and answers into the frame", async () => {
		renderViewer({ live: live(), initialIndex: 1 });
		const frame = await screen.findByTitle("Board") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data-dev3-live-client"));
		const post = vi.spyOn(frame.contentWindow!, "postMessage");
		fromFrame(frame, { type: "dev3-live-request", id: 5, op: "patch", args: { collection: "cards", id: "c1", patch: { a: 1 } } });
		await waitFor(() => expect(request.liveArtifactOp).toHaveBeenCalledWith({ taskId: "task-9", projectId: "p1", op: "patch", args: { collection: "cards", id: "c1", patch: { a: 1 } } }));
		await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "dev3-live-result", id: 5, ok: true }), "*"));
	});

	it("forwards store changes for its task into the live page only", async () => {
		renderViewer({ live: live(), initialIndex: 1 });
		const frame = await screen.findByTitle("Board") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data-dev3-live-client"));
		const post = vi.spyOn(frame.contentWindow!, "postMessage");
		window.dispatchEvent(new CustomEvent("rpc:liveArtifactChange", { detail: { taskId: "other", changes: [{ rev: 1 }] } }));
		window.dispatchEvent(new CustomEvent("rpc:liveArtifactChange", { detail: { taskId: "task-9", changes: [{ rev: 2 }] } }));
		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith({ type: "dev3-live-change", changes: [{ rev: 2 }] }, "*");
	});

	it("Make live asks before replacing an existing live page", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		renderViewer({ live: live(), initialIndex: 0 });
		await userEvent.click(screen.getByTestId("artifact-viewer-make-live"));
		expect(confirm).toHaveBeenCalled();
		expect(request.adoptLiveArtifact).not.toHaveBeenCalled();
	});
});
