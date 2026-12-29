import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SharedArtifact } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TaskArtifactViewer from "../TaskArtifactViewer";
import { _resetArtifactThemePrefs } from "../../artifact-theme-prefs";

vi.mock("../../rpc", () => ({
	api: { request: { readArtifactContent: vi.fn(), readArtifactDownload: vi.fn(), openArtifactInBrowser: vi.fn(), createArtifactLink: vi.fn(), sendArtifactMessageToAgent: vi.fn() } },
}));

// Pin the platform so the ⌘F assertions don't depend on the host running them.
const platform = vi.hoisted(() => ({ remote: false }));
vi.mock("../../utils/platform", () => ({ isMac: () => true, isRemote: () => platform.remote }));

// No toast host is mounted in these tests — assert on the service instead.
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
import { api } from "../../rpc";
const mockedApi = vi.mocked(api, true);
import { toast } from "../../toast";

function artifact(id: string, withAssets = false): SharedArtifact {
	return {
		id,
		kind: "html",
		title: `Artifact ${id}`,
		name: `${id}.html`,
		storedPath: `/wt/shared-artifacts/${id}/${id}.html`,
		originalPath: `/tmp/${id}.html`,
		bytes: 10,
		createdAt: 1,
		assets: withAssets
			? [{ name: "chart.png", storedPath: `/wt/shared-artifacts/${id}/chart.png`, originalPath: "/tmp/chart.png", mime: "image/png", bytes: 3 }]
			: [],
	};
}

beforeEach(() => {
	localStorage.removeItem("dev3-artifact-theme");
	_resetArtifactThemePrefs();
	vi.mocked(mockedApi.request.readArtifactContent).mockResolvedValue({
		html: '<!doctype html><html><head></head><body><img src="chart.png"></body></html>',
		assets: [{ name: "chart.png", mime: "image/png", dataUrl: "data:image/png;base64,AAA" }],
		downloadKind: "zip",
	});
	platform.remote = false;
	vi.mocked(mockedApi.request.openArtifactInBrowser).mockResolvedValue(undefined);
	vi.mocked(mockedApi.request.readArtifactDownload).mockResolvedValue({
		fileName: "b.zip",
		mime: "application/zip",
		base64: "UEsDBA==",
	});
});

function versioned(): SharedArtifact {
	return {
		...artifact("v"),
		groupKey: "title:report",
		version: 9,
		name: "newest.html",
		storedPath: "/wt/shared-artifacts/newest/newest.html",
		createdAt: 3_000,
		previousVersions: [
			{ version: 7, name: "seven.html", storedPath: "/wt/shared-artifacts/seven/seven.html", originalPath: "/tmp/seven.html", bytes: 7, createdAt: 1_000, assets: [] },
			{ version: 8, name: "eight.html", storedPath: "/wt/shared-artifacts/eight/eight.html", originalPath: "/tmp/eight.html", bytes: 8, createdAt: 2_000, assets: [] },
		],
	};
}

describe("TaskArtifactViewer", () => {
	it("loads the latest artifact into a sandboxed iframe", async () => {
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b", true)]} initialIndex={1} onClose={vi.fn()} /></I18nProvider>);
		expect(screen.getByText("Artifact b")).toBeInTheDocument();
		const frame = await screen.findByTitle("Artifact b");
		expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-popups");
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data:image/png;base64,AAA"));
	});

	it("opens the latest artifact when the list updates while the viewer is open", async () => {
		const { rerender } = render(
			<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b")]} initialIndex={1} onClose={vi.fn()} /></I18nProvider>,
		);

		rerender(
			<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a"), artifact("b"), artifact("c")]} initialIndex={2} onClose={vi.fn()} /></I18nProvider>,
		);

		expect(screen.getByText("Artifact c")).toBeInTheDocument();
		expect(screen.getByText("3 / 3")).toBeInTheDocument();
		const frame = await screen.findByTitle("Artifact c");
		expect(frame).toBeInTheDocument();
	});


	it("saves an artifact image to Downloads when the sandboxed iframe requests it", async () => {
		const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
		vi.mocked(mockedApi.request.readArtifactContent).mockResolvedValueOnce({
			html: '<img src="charts/chart.png">',
			assets: [{ name: "charts/chart.png", mime: "image/png", dataUrl }],
			downloadKind: "html",
		});
		const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
		const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		let savedName = "";
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			savedName = this.download;
		});

		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		const frame = await screen.findByTitle("Artifact a") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain(dataUrl));

		const foreign = new MessageEvent("message", { data: { type: "dev3-artifact-save-image", src: dataUrl, alt: "" } });
		window.dispatchEvent(foreign);
		expect(click).not.toHaveBeenCalled();

		const event = new MessageEvent("message", { data: { type: "dev3-artifact-save-image", src: dataUrl, alt: "" } });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);

		await waitFor(() => expect(click).toHaveBeenCalled());
		expect(createObjectURL).toHaveBeenCalled();
		expect(savedName).toBe("chart.png");

		createObjectURL.mockRestore();
		revokeObjectURL.mockRestore();
		click.mockRestore();
	});

	// A real browser returns null from window.open when `noopener` is passed, so the
	// old blob path reported failure for a tab that had opened. The mock returns a
	// tab only for the no-features call, which is the one the viewer must make.
	it("opens the stored artifact through a sandboxed link in remote mode, without touching the host", async () => {
		platform.remote = true;
		vi.mocked(mockedApi.request.openArtifactInBrowser).mockClear();
		vi.mocked(mockedApi.request.createArtifactLink).mockResolvedValue({ viewUrl: "/file/tok/a.html" });
		const tab = { opener: window as unknown, location: { replace: vi.fn() }, close: vi.fn() };
		const openSpy = vi.fn((_url?: string, _target?: string, features?: string) => (features?.includes("noopener") ? null : tab));
		window.open = openSpy as unknown as typeof window.open;
		vi.mocked(toast.error).mockClear();
		render(<I18nProvider><TaskArtifactViewer taskId="t1" artifacts={[artifact("a")]} initialIndex={0} onClose={vi.fn()} /></I18nProvider>);
		await screen.findByTitle("Artifact a");
		await userEvent.click(screen.getByTestId("artifact-viewer-open-browser"));
		await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(new URL("/file/tok/a.html", window.location.href).href));
		expect(mockedApi.request.createArtifactLink).toHaveBeenCalledWith({ artifact: artifact("a") });
		expect(mockedApi.request.openArtifactInBrowser).not.toHaveBeenCalled();
		expect(tab.opener).toBeNull();
		expect(toast.error).not.toHaveBeenCalled();
	});
});

describe("TaskArtifactViewer agent messages", () => {
	async function openViewer(props: Partial<{ artifacts: SharedArtifact[]; taskStatus: "in-progress" | "completed" }> = {}) {
		render(
			<I18nProvider>
				<TaskArtifactViewer
					taskId="task-7"
					taskStatus={props.taskStatus ?? "in-progress"}
					artifacts={props.artifacts ?? [versioned()]}
					initialIndex={0}
					onClose={vi.fn()}
				/>
			</I18nProvider>,
		);
		const frame = await screen.findByTitle("Artifact v") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data-dev3-artifact-bridge"));
		return { frame, postMessage: vi.spyOn(frame.contentWindow!, "postMessage") };
	}

	function send(frame: HTMLIFrameElement, text = "Option B") {
		const event = new MessageEvent("message", { data: { type: "dev3-artifact-send", id: 4, text } });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);
	}

	beforeEach(() => {
		vi.mocked(toast.success).mockReset();
		vi.mocked(toast.error).mockReset();
		vi.mocked(mockedApi.request.sendArtifactMessageToAgent).mockReset();
		vi.mocked(mockedApi.request.sendArtifactMessageToAgent).mockResolvedValue({ spilledPath: null, status: "delivered" });
	});

	it("delivers a send request to the owning task, names the artifact, and confirms it", async () => {
		const { frame, postMessage } = await openViewer();
		send(frame);

		await waitFor(() => expect(mockedApi.request.sendArtifactMessageToAgent).toHaveBeenCalledWith({
			taskId: "task-7",
			text: "Option B",
			artifactTitle: "Artifact v",
			version: 9,
			versionCount: 9,
		}));
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-send-result", id: 4, ok: true }, "*"));
		await waitFor(() => expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Sent to the agent", { taskId: "task-7" }));
	});

	// Held behind the agent's open prompt: the host's own toast says it waits, so no "Sent".
	it("tells the frame a send is held behind a prompt and claims no success", async () => {
		vi.mocked(mockedApi.request.sendArtifactMessageToAgent).mockResolvedValueOnce({ spilledPath: null, status: "held", reason: "behind-prompt" });
		const { frame, postMessage } = await openViewer();
		send(frame);

		await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-send-result", id: 4, ok: true, held: true }, "*"));
		expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
	});

	it("bakes the capability in on the newest version and out on an older one", async () => {
		const { frame } = await openViewer();
		expect(frame.getAttribute("srcdoc")).toContain('"canSend":true');

		await userEvent.click(screen.getByTestId("artifact-version-picker"));
		await userEvent.click(screen.getAllByTestId("artifact-version-option")[2]);
		await waitFor(() => expect(
			(screen.getByTitle("Artifact v") as HTMLIFrameElement).getAttribute("srcdoc"),
		).toContain('"canSend":false'));
	});
});

// Republishing swaps the whole document, which used to take the user's half-typed
// answer with it and leave no trace that anything was lost.
describe("TaskArtifactViewer unsent input", () => {
	const DRAFT = [{ key: "answer", value: "a long answer I do not want to retype" }];

	function republished(): SharedArtifact {
		const before = versioned();
		return {
			...before,
			version: 10,
			name: "tenth.html",
			storedPath: "/wt/shared-artifacts/tenth/tenth.html",
			createdAt: 4_000,
			previousVersions: [
				...(before.previousVersions ?? []),
				{ version: 9, name: "newest.html", storedPath: "/wt/shared-artifacts/newest/newest.html", originalPath: "/tmp/newest.html", bytes: 9, createdAt: 3_000, assets: [] },
			],
		};
	}

	function view(artifacts: SharedArtifact[]) {
		return (
			<I18nProvider>
				<TaskArtifactViewer taskId="task-9" taskStatus="in-progress" artifacts={artifacts} initialIndex={0} onClose={vi.fn()} />
			</I18nProvider>
		);
	}

	async function frameOf(): Promise<HTMLIFrameElement> {
		const frame = await screen.findByTitle("Artifact v") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data-dev3-artifact-bridge"));
		return frame;
	}

	function relay(frame: HTMLIFrameElement, data: Record<string, unknown>) {
		const event = new MessageEvent("message", { data });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);
	}

	it("keeps the answer, offers the version it belongs to, and sends from there", async () => {
		const { rerender } = render(view([versioned()]));
		const frame = await frameOf();
		relay(frame, { type: "dev3-artifact-draft", fields: DRAFT });

		// The agent answers by republishing — the document under the user is replaced.
		rerender(view([republished()]));
		await waitFor(() => expect(screen.getByTestId("artifact-version-picker")).toHaveTextContent("v10"));

		const notice = await screen.findByTestId("artifact-draft-notice");
		expect(notice).toHaveTextContent("unsent answer on version 9");

		await userEvent.click(screen.getByTestId("artifact-draft-restore"));
		await waitFor(() => expect(screen.getByTestId("artifact-version-picker")).toHaveTextContent("v9"));

		// Back on version 9 the values go in, and the form is not a dead end: the
		// question on screen is the one being answered, so sending stays allowed.
		const back = await frameOf();
		const postMessage = vi.spyOn(back.contentWindow!, "postMessage");
		fireEvent.load(back);
		expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-draft-restore", draft: { fields: DRAFT, custom: undefined } }, "*");
		expect(back.getAttribute("srcdoc")).toContain('"canSend":true');
	});
});

describe("TaskArtifactViewer comment mode", () => {
	const reviewApi = () => mockedApi.request as unknown as Record<string, ReturnType<typeof vi.fn>>;

	beforeEach(() => {
		for (const name of ["addReviewComment", "updateReviewComment", "deleteReviewComment", "markReviewCommentsSent", "reopenReviewComment", "sendAgentMessageNow"]) {
			reviewApi()[name] = vi.fn().mockResolvedValue({ spilledPath: null });
		}
		vi.mocked(toast.success).mockReset();
		vi.mocked(toast.error).mockReset();
	});

	async function openViewer(task?: { id: string; review?: unknown[] }) {
		render(
			<I18nProvider>
				<TaskArtifactViewer
					taskId="task-7"
					projectId="proj-1"
					task={task as never}
					taskStatus="in-progress"
					artifacts={[versioned()]}
					initialIndex={0}
					onClose={vi.fn()}
				/>
			</I18nProvider>,
		);
		const frame = await screen.findByTitle("Artifact v") as HTMLIFrameElement;
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("data-dev3-artifact-comments"));
		return { frame, postMessage: vi.spyOn(frame.contentWindow!, "postMessage") };
	}

	function fromFrame(frame: HTMLIFrameElement, data: Record<string, unknown>) {
		const event = new MessageEvent("message", { data });
		Object.defineProperty(event, "source", { value: frame.contentWindow });
		window.dispatchEvent(event);
	}

	it("turns comment mode on in the frame, takes a pick, and stores the comment with an artifact anchor", async () => {
		const { frame, postMessage } = await openViewer({ id: "task-7" });
		await userEvent.click(screen.getByTestId("artifact-viewer-comment"));
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "dev3-artifact-comment-mode", on: true }, "*"));
		expect(screen.getByTestId("artifact-review")).toBeInTheDocument();

		fromFrame(frame, { type: "dev3-artifact-comment-pick", pick: { selector: ".kpi:nth-of-type(2)", text: "Agent success 94.2%", heading: "Overview" } });
		const composer = await screen.findByTestId("artifact-review-composer");
		expect(composer).toHaveTextContent("Artifact v · Overview › Agent success 94.2%");

		await userEvent.type(screen.getByPlaceholderText("Leave a comment..."), "Wrong number");
		await userEvent.click(screen.getByRole("button", { name: "Add comment" }));

		expect(reviewApi().addReviewComment).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "task-7",
			projectId: "proj-1",
			comment: expect.objectContaining({
				body: "Wrong number",
				anchor: { kind: "artifact-element", artifactId: "v", version: 9, title: "Artifact v", selector: ".kpi:nth-of-type(2)", text: "Agent success 94.2%", heading: "Overview" },
			}),
		}));
		expect(screen.getByTestId("artifact-review-thread")).toHaveTextContent("Wrong number");
		// The frame is told to draw the new pin.
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: "dev3-artifact-comment-pins", pins: [expect.objectContaining({ n: 1, selector: ".kpi:nth-of-type(2)", resolved: false })] }),
			"*",
		));
	});

	it("draws pins from the task record, marks the ones the frame cannot place, and sends unsent comments as one prompt", async () => {
		const review = [
			{ id: "a1", body: "Wrong number", createdAt: "2026-09-15T10:00:00.000Z", anchor: { kind: "artifact-element", artifactId: "v", version: 9, title: "Artifact v", selector: ".kpi", text: "94.2%", heading: "Overview" } },
			{ id: "a2", body: "Legend unreadable", createdAt: "2026-09-15T10:01:00.000Z", sentAt: "2026-09-15T10:02:00.000Z", anchor: { kind: "artifact-element", artifactId: "v", version: 8, title: "Artifact v", selector: ".pie", text: "Pipeline", heading: null } },
			{ id: "other", body: "not mine", createdAt: "2026-09-15T10:03:00.000Z", anchor: { kind: "diff-line", fileId: "f", filePath: "f", side: "newFile", startLine: 1, endLine: 1 } },
		];
		const { frame, postMessage } = await openViewer({ id: "task-7", review });
		// The first pins post raced the spy; the document's load re-sends them.
		fireEvent.load(frame);
		await waitFor(() => expect(postMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: "dev3-artifact-comment-pins", pins: [expect.objectContaining({ id: "a1", n: 1 }), expect.objectContaining({ id: "a2", n: 2 })] }),
			"*",
		));

		await userEvent.click(screen.getByTestId("artifact-viewer-comment"));
		expect(screen.getAllByTestId("artifact-review-thread")).toHaveLength(2);
		fromFrame(frame, { type: "dev3-artifact-comment-placed", unmatched: ["a2"], matched: 1 });
		await waitFor(() => expect(screen.getAllByTestId("artifact-review-thread")[1]).toHaveAttribute("data-outdated", "true"));
		expect(screen.getAllByTestId("artifact-review-thread")[1]).toHaveTextContent("Not found in this version");

		await userEvent.click(screen.getByTestId("artifact-review-send-all"));
		await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text).toContain('<review id="a1">');
		expect(text).toContain('<artifact title="Artifact v" version="9" selector=".kpi" heading="Overview">');
		expect(text).not.toContain("Legend unreadable");
		expect(text).toContain("dev3 review resolve <id>");
		await waitFor(() => expect(reviewApi().markReviewCommentsSent).toHaveBeenCalledWith({ taskId: "task-7", projectId: "proj-1", sent: [{ id: "a1", body: expect.any(String) }] }));
	});
});
