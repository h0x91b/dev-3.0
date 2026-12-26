import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskImageViewer from "../TaskImageViewer";
import { I18nProvider } from "../../i18n";
import type { SharedImage } from "../../../shared/types";
import type { ReviewComment } from "../../../shared/review";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			readImageBase64: vi.fn(),
			getSharedMediaUrl: vi.fn(),
			openImageFile: vi.fn().mockResolvedValue(undefined),
			deleteSharedMedia: vi.fn(),
			previewSharedMediaDelete: vi.fn(),
			setSharedMediaPinned: vi.fn(),
			uploadImageBase64: vi.fn(),
			copyImageToClipboard: vi.fn().mockResolvedValue(undefined),
			revealImageFile: vi.fn().mockResolvedValue(undefined),
		},
	},
}));

const frameStill = vi.hoisted(() => ({
	captureFrameStill: vi.fn(async (_url: string, _time: number, _markers: unknown[]) => "UE5H" as string | null),
	captureImageStill: vi.fn(async (_url: string, _markers: unknown[]) => "SU1H" as string | null),
}));
vi.mock("../../utils/frame-still", () => frameStill);

const confirmMock = vi.hoisted(() => ({ confirm: vi.fn(async (_options: { title: string; message: string; danger?: boolean }) => true) }));
vi.mock("../../confirm", () => confirmMock);

const platform = vi.hoisted(() => ({ remote: false }));
vi.mock("../../utils/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../utils/platform")>()),
	isRemote: () => platform.remote,
}));
const fileOpen = vi.hoisted(() => ({ openFileInBrowser: vi.fn(async (_path: string) => {}) }));
vi.mock("../../file-open-browser", () => fileOpen);

import { api } from "../../rpc";
const mockedApi = vi.mocked(api, true);

function img(id: string, name: string): SharedImage {
	return {
		id,
		storedPath: `/wt/shared-images/${id}.png`,
		originalPath: `/tmp/${name}`,
		name,
		mime: "image/png",
		bytes: 100,
		createdAt: 1,
	};
}

const IMAGES = [img("a", "one.png"), img("b", "two.png"), img("c", "three.png")];

function renderViewer(onClose = vi.fn(), initialIndex = IMAGES.length - 1) {
	render(
		<I18nProvider>
			<TaskImageViewer images={IMAGES} initialIndex={initialIndex} onClose={onClose} />
		</I18nProvider>,
	);
	return onClose;
}

afterEach(() => {
	platform.remote = false;
});

beforeEach(() => {
	// Switching annotating off is remembered; every test starts from the default (on).
	localStorage.removeItem("dev3-media-annotate");
	(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockResolvedValue({
		dataUrl: "data:image/png;base64,AAAA",
	});
});

describe("TaskImageViewer", () => {
	it("survives the image list shrinking under the open index (React #300)", async () => {
		const viewer = (images: SharedImage[]) => (
			<I18nProvider>
				<TaskImageViewer images={images} initialIndex={images.length - 1} onClose={vi.fn()} />
			</I18nProvider>
		);
		const { rerender } = render(viewer(IMAGES));
		await waitFor(() => expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "three.png"));
		rerender(viewer(IMAGES.slice(0, 1)));
		await waitFor(() => expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "one.png"));
		expect(screen.getByText("1 / 1")).toBeInTheDocument();
	});

	describe("download", () => {
		function spyDownload() {
			const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
			const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
			const names: string[] = [];
			const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
				names.push(this.download);
			});
			return { names, click, restore: () => { createObjectURL.mockRestore(); revokeObjectURL.mockRestore(); click.mockRestore(); } };
		}

		it("saves the active image under its own name from the header button", async () => {
			const spy = spyDownload();
			renderViewer();
			await screen.findByTestId("viewer-main-image");
			await userEvent.click(screen.getByTestId("image-viewer-download"));
			expect(spy.names).toEqual(["three.png"]);
			spy.restore();
		});
	});
});

describe("TaskImageViewer comment mode", () => {
	const reviewApi = () => mockedApi.request as unknown as Record<string, ReturnType<typeof vi.fn>>;

	beforeEach(() => {
		for (const name of ["addReviewComment", "setReviewCommentStill", "updateReviewComment", "deleteReviewComment", "markReviewCommentsSent", "reopenReviewComment", "sendAgentMessageNow"]) {
			reviewApi()[name] = vi.fn().mockResolvedValue({ spilledPath: null });
		}
	});

	const CHAT = "t1_chat_c2";
	function renderCommentable(task?: { id: string; review?: unknown[] }) {
		render(
			<I18nProvider>
				<TaskImageViewer images={IMAGES} initialIndex={0} onClose={vi.fn()} taskId="t1" projectId="p1" task={task as never} from={{ conversation: CHAT, mediaIds: ["a"] }} />
			</I18nProvider>,
		);
	}

	/** happy-dom lays nothing out, so the picture box is stubbed to a 400×300 square at the origin. */
	function stubLayout() {
		const img = screen.getByTestId("viewer-main-image") as HTMLImageElement;
		Object.defineProperty(img, "naturalWidth", { value: 400, configurable: true });
		Object.defineProperty(img, "naturalHeight", { value: 300, configurable: true });
		img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
		const stage = img.parentElement as HTMLElement;
		stage.getBoundingClientRect = img.getBoundingClientRect;
		fireEvent.load(img);
	}

	const RECT = (width: number, height: number) => () => ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
	function markerLayer() {
		const layer = screen.getByTestId("review-markers");
		layer.getBoundingClientRect = RECT(400, 300);
		layer.setPointerCapture = () => {};
		return layer;
	}
	function drag(layer: HTMLElement, from: [number, number], to: [number, number]) {
		fireEvent.pointerDown(layer, { button: 0, clientX: from[0], clientY: from[1], pointerId: 1 });
		fireEvent.pointerMove(layer, { clientX: to[0], clientY: to[1], pointerId: 1 });
		fireEvent.pointerUp(layer, { clientX: to[0], clientY: to[1], pointerId: 1 });
	}
	const markerNumbers = () => screen.queryAllByTestId("review-marker").map((el) => Number(el.dataset.marker));
	const POINT = { n: 1, x: 0.25, y: 0.2 };
	const BOX = { n: 2, kind: "box", x: 0.625, y: 0.25, w: 0.25, h: 0.3 };
	const ARROW = { n: 3, kind: "arrow", x: 0.3, y: 0.6667, fx: 0.1, fy: 0.8333 };

	async function openMarking() {
		const user = userEvent.setup();
		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		await user.click(screen.getByTestId("image-viewer-comment"));
		return user;
	}

	it("places a point, a box and an arrow numbered 1-3 and stores them with their bounding region", async () => {
		(mockedApi.request.uploadImageBase64 as ReturnType<typeof vi.fn>).mockResolvedValue({ path: "/up/one-markers.png" });
		const user = await openMarking();
		expect(screen.getByTestId("image-review")).toBeInTheDocument();
		expect(screen.getByTestId("marker-tool-point")).toHaveAttribute("aria-pressed", "true");

		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		await user.click(screen.getByTestId("marker-tool-box"));
		drag(markerLayer(), [200, 30], [300, 120]);
		fireEvent.keyDown(window, { key: "a", code: "KeyA" });
		expect(screen.getByTestId("marker-tool-arrow")).toHaveAttribute("aria-pressed", "true");
		drag(markerLayer(), [40, 250], [120, 200]);

		expect(markerNumbers()).toEqual([1, 2, 3]);
		expect(screen.getAllByTestId("review-marker").map((el) => el.dataset.kind)).toEqual(["point", "box", "arrow"]);
		expect(screen.getByTestId("image-review-composer")).toHaveTextContent("one.png · 3 markers");
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#2 overlaps #1, #3 is cut off");
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		await waitFor(() => expect(reviewApi().addReviewComment).toHaveBeenCalled());
		const { comment } = reviewApi().addReviewComment.mock.calls[0][0] as { comment: ReviewComment };
		expect(comment.anchor).toEqual(expect.objectContaining({ kind: "image-region", imageId: "a", x: 0.08, y: 0.08, w: 0.69, h: 0.7733, points: [POINT, BOX, ARROW] }));
		expect(frameStill.captureImageStill).toHaveBeenCalledWith("data:image/png;base64,AAAA", [POINT, BOX, ARROW]);
		await waitFor(() => expect(reviewApi().setReviewCommentStill).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", commentId: comment.id, still: "/up/one-markers.png" }));
		expect(mockedApi.request.uploadImageBase64).toHaveBeenCalledWith(expect.objectContaining({ base64: "SU1H", filename: "one-markers.png" }));
		// The new comment is the active one: its markers are drawn in place of its region box.
		expect(screen.getAllByTestId("review-marker-saved")).toHaveLength(3);
		expect(screen.queryByTestId("image-review-region")).toBeNull();
		expect(screen.getByTestId("image-review-thread")).toHaveTextContent("#2 overlaps #1");

		await waitFor(() => expect(screen.getByTestId("image-review-send-all")).toBeEnabled());
		await user.click(screen.getByTestId("image-review-send-all"));
		await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { text, conversation } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string; conversation?: string };
		// Opened from a second chat of the task: that chat hears of it, not the main agent.
		expect(conversation).toBe(CHAT);
		expect(text).toContain('<image src="/wt/shared-images/a.png" name="one.png" region="x 8%–77%, y 8%–85%" still="/up/one-markers.png">');
		expect(text).toContain('<point n="1" x="25%" y="20%"/>\n<box n="2" left="50%" top="10%" width="25%" height="30%"/>\n<arrow n="3" from="10%,83.3%" to="30%,66.7%"/>\n</image>');
	});

	it("keeps a draft whose last marker is removed as a whole-image comment once it has text", async () => {
		const user = await openMarking();
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		await user.type(await screen.findByPlaceholderText("Leave a comment on this line..."), "Whole layout is off");
		await user.click(screen.getByRole("button", { name: "Point 1" }));
		await user.click(screen.getByRole("button", { name: "Remove marker 1" }));
		expect(markerNumbers()).toEqual([]);
		expect(screen.getByTestId("image-review-composer")).toHaveTextContent("one.png · Whole image");
		expect(screen.getByPlaceholderText("Leave a comment on this line...")).toHaveValue("Whole layout is off");
	});

	it("sends an image comment to the agent on the send shortcut, after its still", async () => {
		const user = await openMarking();
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		await screen.findByTestId("image-review-composer");
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "Toolbar overlaps #1");
		// isMac() is false in the test environment, so the combo is Ctrl+Enter.
		await user.keyboard("{Control>}{Enter}{/Control}");

		await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text).toContain("<comment>Toolbar overlaps #1</comment>");
		expect(text).toContain("is a numbered marker I placed on that picture");
		await waitFor(() => expect(reviewApi().markReviewCommentsSent).toHaveBeenCalledTimes(1));
	});

	const savedMarkers = () => screen.queryAllByTestId("review-marker-saved").map((el) => ({ kind: el.dataset.kind, n: el.textContent }));

	it("keeps a new comment's numbered markers after leaving the image and coming back", async () => {
		const user = await openMarking();
		for (const x of [100, 200, 300]) fireEvent.pointerDown(markerLayer(), { button: 0, clientX: x, clientY: 60 });
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#1 #2 #3");
		await user.click(screen.getByRole("button", { name: "Add comment" }));
		await waitFor(() => expect(savedMarkers()).toHaveLength(3));

		await user.click(screen.getByRole("button", { name: /next image/i }));
		await waitFor(() => expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "two.png"));
		await user.click(screen.getByRole("button", { name: /previous image/i }));
		await waitFor(() => expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "one.png"));
		stubLayout();

		await waitFor(() => expect(savedMarkers()).toEqual([{ kind: "point", n: "1" }, { kind: "point", n: "2" }, { kind: "point", n: "3" }]));
		expect(screen.queryByTestId("image-review-region")).toBeNull();
	});
});

describe("TaskImageViewer with a shared video", () => {
	function vid(id: string, name: string): SharedImage {
		return { ...img(id, name), storedPath: `/wt/shared-images/${id}.mp4`, mime: "video/mp4" };
	}
	const MIXED = [img("a", "one.png"), vid("v", "demo.mp4"), img("c", "three.png")];
	let createObjectURL: ReturnType<typeof vi.spyOn>;
	let revokeObjectURL: ReturnType<typeof vi.spyOn>;

	const STREAM_URL = "http://127.0.0.1:4242/shared-media/tok";

	beforeEach(() => {
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockReset();
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockResolvedValue({ url: STREAM_URL, path: "/shared-media/tok" });
		(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockClear();
		(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockImplementation(async ({ path }: { path: string }) => ({
			dataUrl: path.endsWith(".mp4") ? "data:video/mp4;base64,AAAA" : "data:image/png;base64,AAAA",
		}));
		createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:clip");
		revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
	});
	afterEach(() => {
		createObjectURL.mockRestore();
		revokeObjectURL.mockRestore();
	});

	function renderMixed(initialIndex: number, extra: Record<string, unknown> = {}) {
		return render(
			<I18nProvider>
				<TaskImageViewer images={MIXED} initialIndex={initialIndex} onClose={vi.fn()} {...extra} />
			</I18nProvider>,
		);
	}

	it("deletes the clip's stored file from its right-click menu after a confirmation, then shows the tombstone", async () => {
		const deleteMock = mockedApi.request.deleteSharedMedia as ReturnType<typeof vi.fn>;
		const previewMock = mockedApi.request.previewSharedMediaDelete as ReturnType<typeof vi.fn>;
		deleteMock.mockReset();
		previewMock.mockReset();
		previewMock.mockResolvedValue({ count: 1, bytes: 300 * 1024 * 1024, freeableBytes: 0, failed: [], skipped: [] });
		deleteMock.mockResolvedValue({
			task: { id: "t1", sharedVideos: [{ ...MIXED[1], removedAt: 1_780_000_000_000, removedBytes: 0 }] },
			summary: { count: 1, bytes: 300 * 1024 * 1024, freeableBytes: 0, failed: [], skipped: [] },
		});
		confirmMock.confirm.mockClear();
		renderMixed(1, { taskId: "t1", projectId: "p1" });
		fireEvent.contextMenu(await screen.findByTestId("viewer-main-video"));
		await userEvent.click(screen.getByTestId("image-save-menu-delete"));

		await screen.findByTestId("viewer-media-removed");
		expect(screen.getByText("Removed to free space")).toBeInTheDocument();
		expect(confirmMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true, title: "Delete the stored file of demo.mp4?" }));
		// The dialog states the honest gain: a clone of a live original frees ~0.
		expect(confirmMock.confirm.mock.calls[0][0].message).toContain("frees almost no space");
		expect(previewMock).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", mediaIds: ["v"], skipRefused: false });
		expect(deleteMock).toHaveBeenCalledTimes(1);
		expect(deleteMock).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", mediaIds: ["v"], skipRefused: false });
		expect(screen.queryByTestId("viewer-main-video")).toBeNull();
	});

	it("opens one confirmation for a per-clip delete clicked twice", async () => {
		(mockedApi.request.previewSharedMediaDelete as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, bytes: 10, freeableBytes: 10, failed: [], skipped: [] });
		confirmMock.confirm.mockClear();
		let answer: (ok: boolean) => void = () => {};
		confirmMock.confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
		renderMixed(1, { taskId: "t1", projectId: "p1" });
		for (let i = 0; i < 2; i++) {
			fireEvent.contextMenu(await screen.findByTestId("viewer-main-video"));
			await userEvent.click(screen.getByTestId("image-save-menu-delete"));
		}
		await waitFor(() => expect(confirmMock.confirm).toHaveBeenCalledTimes(1));
		answer(false);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(confirmMock.confirm).toHaveBeenCalledTimes(1);
	});

	it("deletes nothing when the confirmation is declined", async () => {
		const deleteMock = mockedApi.request.deleteSharedMedia as ReturnType<typeof vi.fn>;
		deleteMock.mockReset();
		(mockedApi.request.previewSharedMediaDelete as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1, bytes: 10, freeableBytes: 10, failed: [], skipped: [] });
		confirmMock.confirm.mockResolvedValueOnce(false);
		renderMixed(1, { taskId: "t1", projectId: "p1" });
		fireEvent.contextMenu(await screen.findByTestId("viewer-main-video"));
		await userEvent.click(screen.getByTestId("image-save-menu-delete"));
		await waitFor(() => expect(confirmMock.confirm).toHaveBeenCalled());
		expect(deleteMock).not.toHaveBeenCalled();
		expect(screen.getByTestId("viewer-main-video")).toBeInTheDocument();
	});

	it("asks the host again when the clip's URL fails, and plays the fresh one instead of an error", async () => {
		renderMixed(1);
		const video = await screen.findByTestId("viewer-main-video");
		const FRESH = "http://127.0.0.1:4242/shared-media/fresh";
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockResolvedValue({ url: FRESH, path: "/shared-media/fresh" });
		fireEvent.error(video);
		await waitFor(() => expect(screen.getByTestId("viewer-main-video")).toHaveAttribute("src", FRESH));
		expect(screen.queryByTestId("viewer-media-error")).toBeNull();
		expect(mockedApi.request.getSharedMediaUrl).toHaveBeenLastCalledWith({ path: "/wt/shared-images/v.mp4" });
	});
});

describe("TaskImageViewer video review", () => {
	const reviewApi = () => mockedApi.request as unknown as Record<string, ReturnType<typeof vi.fn>>;
	const clip: SharedImage = { ...img("v", "demo.mp4"), storedPath: "/wt/shared-media/v.mp4", mime: "video/mp4" };
	const moment = (id: string, time: number, body: string, extra: Record<string, unknown> = {}) => ({
		id, body, createdAt: "2026-11-24T00:00:00.000Z",
		anchor: { kind: "video-time", imageId: "v", name: "demo.mp4", path: "/wt/shared-media/v.mp4", caption: null, time, frame: null, fps: null, excerpt: `demo.mp4 @ ${time}` },
		...extra,
	});

	beforeEach(() => {
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockResolvedValue({ url: "http://127.0.0.1:4242/shared-media/tok", path: "/shared-media/tok" });
		for (const name of ["addReviewComment", "setReviewCommentStill", "updateReviewComment", "deleteReviewComment", "markReviewCommentsSent", "reopenReviewComment", "sendAgentMessageNow"]) {
			reviewApi()[name] = vi.fn().mockResolvedValue({ spilledPath: null });
		}
	});

	async function renderClip(review: unknown[] = [], media: SharedImage = clip) {
		render(
			<I18nProvider>
				<TaskImageViewer images={[media]} initialIndex={0} onClose={vi.fn()} taskId="t1" projectId="p1" task={{ id: "t1", review } as never} />
			</I18nProvider>,
		);
		const video = (await screen.findByTestId("viewer-main-video")) as HTMLVideoElement;
		// Let the frame-step hold, created in an effect for this element, reach the key handler.
		await act(async () => {});
		let time = 0;
		Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; } });
		Object.defineProperty(video, "duration", { configurable: true, get: () => 120 });
		const pause = vi.spyOn(video, "pause").mockImplementation(() => {});
		return { video, pause, at: (v: number) => { time = v; } };
	}

	it("pins a comment to the paused moment and stores it on the task review", async () => {
		const user = userEvent.setup();
		const { pause, at } = await renderClip();
		at(70.25);
		fireEvent.keyDown(window, { key: "c", code: "KeyC" });
		expect(pause).toHaveBeenCalled();
		const composer = await screen.findByTestId("video-review-composer");
		expect(composer).toHaveTextContent("demo.mp4 · 1:10.250");
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "Button flickers");
		await user.click(screen.getByRole("button", { name: "Add comment" }));
		expect(reviewApi().addReviewComment).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "t1",
			projectId: "p1",
			comment: expect.objectContaining({
				body: "Button flickers",
				anchor: { kind: "video-time", imageId: "v", name: "demo.mp4", path: "/wt/shared-media/v.mp4", caption: null, time: 70.25, frame: null, fps: null, excerpt: "demo.mp4 @ 1:10.250" },
			}),
		}));
		expect(await screen.findByTestId("video-marker")).toHaveAccessibleName("Comment 1 at 1:10.250: Button flickers");
	});

	it("sends every unsent moment to the agent as one message with timestamps", async () => {
		await renderClip([moment("m1", 12.5, "Early"), moment("m2", 90, "Late"), moment("m0", 1, "Done", { sentAt: "2026-11-24T01:00:00.000Z" })]);
		await userEvent.click(screen.getByTestId("image-viewer-comment"));
		await userEvent.click(screen.getByTestId("video-review-send-all"));
		await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { taskId, text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { taskId: string; text: string };
		expect(taskId).toBe("t1");
		expect(text).toContain('<video src="/wt/shared-media/v.mp4" name="demo.mp4" time="0:12.500" seconds="12.5"/>');
		expect(text).toContain('<video src="/wt/shared-media/v.mp4" name="demo.mp4" time="1:30.000" seconds="90"/>');
		expect(text).not.toContain("Done");
		await waitFor(() => expect(reviewApi().markReviewCommentsSent).toHaveBeenCalledWith(expect.objectContaining({ commentIds: ["m1", "m2"] })));
	});

	describe("numbered markers on a paused frame", () => {
		function stageVideo(video: HTMLVideoElement) {
			Object.defineProperty(video, "videoWidth", { configurable: true, get: () => 1920 });
			Object.defineProperty(video, "videoHeight", { configurable: true, get: () => 1080 });
			video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 450, right: 800, bottom: 450, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
			fireEvent(video, new Event("loadedmetadata"));
			fireEvent(video, new Event("seeked"));
		}
		function markerLayer() {
			const layer = screen.getByTestId("review-markers");
			layer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 450, right: 800, bottom: 450, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
			return layer;
		}
		const markerNumbers = () => screen.queryAllByTestId("review-marker").map((el) => Number(el.dataset.marker));

		beforeEach(() => {
			(mockedApi.request.uploadImageBase64 as ReturnType<typeof vi.fn>).mockResolvedValue({ path: "/up/demo-70250ms-markers.png" });
			frameStill.captureFrameStill.mockClear();
		});

		it("stores the comment at once with its markers, patches the still in after, and sends both to the agent", async () => {
			let resolveStill: (value: string | null) => void = () => {};
			frameStill.captureFrameStill.mockImplementationOnce(() => new Promise((resolve) => { resolveStill = resolve; }));
			const user = userEvent.setup();
			const { at } = await renderClip();
			at(70.25);
			stageVideo(screen.getByTestId("viewer-main-video") as HTMLVideoElement);
			const layer = markerLayer();
			fireEvent.pointerDown(layer, { button: 0, clientX: 200, clientY: 90 });
			fireEvent.pointerDown(layer, { button: 0, clientX: 400, clientY: 225 });
			fireEvent.pointerDown(layer, { button: 0, clientX: 720, clientY: 405 });
			await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#1 is cut off");
			await user.click(screen.getByRole("button", { name: "Add comment" }));
			const points = [{ n: 1, x: 0.25, y: 0.2 }, { n: 2, x: 0.5, y: 0.5 }, { n: 3, x: 0.9, y: 0.9 }];
			// Stored and drawn before the still exists.
			await waitFor(() => expect(reviewApi().addReviewComment).toHaveBeenCalled());
			const { comment } = reviewApi().addReviewComment.mock.calls[0][0] as { comment: ReviewComment };
			expect(comment.anchor).toEqual(expect.objectContaining({ kind: "video-time", time: 70.25, points }));
			expect(comment.anchor).not.toHaveProperty("still");
			expect(await screen.findByTestId("video-marker")).toBeInTheDocument();
			expect(reviewApi().setReviewCommentStill).not.toHaveBeenCalled();
			expect(frameStill.captureFrameStill).toHaveBeenCalledWith("http://127.0.0.1:4242/shared-media/tok", 70.25, points);
			// Until the still lands nothing can send the comment without it.
			expect(screen.getByTestId("video-stage-status")).toHaveTextContent("Saving the frame with its markers…");
			const sendAll = screen.getByTestId("video-review-send-all");
			expect(sendAll).toBeDisabled();
			expect(sendAll).toHaveTextContent("Saving the frame with its markers…");
			fireEvent.click(sendAll);
			expect(reviewApi().sendAgentMessageNow).not.toHaveBeenCalled();
			resolveStill("UE5H");
			await waitFor(() => expect(reviewApi().setReviewCommentStill).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", commentId: comment.id, still: "/up/demo-70250ms-markers.png" }));
			expect(mockedApi.request.uploadImageBase64).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", base64: "UE5H", mimeType: "image/png" }));
			// The draft is gone; annotating stays on for the next frame.
			expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
			expect(screen.queryAllByTestId("review-marker")).toHaveLength(0);
			await waitFor(() => expect(screen.getByTestId("video-review-send-all")).toBeEnabled());
			expect(screen.queryByTestId("video-stage-status")).toBeNull();

			await user.click(screen.getByTestId("video-review-send-all"));
			await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
			const { text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string };
			expect(text).toContain('<video src="/wt/shared-media/v.mp4" name="demo.mp4" time="1:10.250" seconds="70.25" still="/up/demo-70250ms-markers.png">');
			expect(text).toContain('<point n="1" x="25%" y="20%"/>\n<point n="2" x="50%" y="50%"/>\n<point n="3" x="90%" y="90%"/>');
			expect(text).toContain("<comment>#1 is cut off</comment>");
		});

		it("keeps a draft with text when its only marker is deleted", async () => {
			const user = userEvent.setup();
			const { video, at } = await renderClip();
			at(70.25);
			stageVideo(video);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			await user.type(await screen.findByPlaceholderText("Leave a comment on this line..."), "Jank here");
			await user.click(screen.getByRole("button", { name: "Point 1" }));
			await user.click(screen.getByRole("button", { name: "Remove marker 1" }));
			expect(markerNumbers()).toEqual([]);
			expect(screen.getByTestId("video-review-composer")).toHaveTextContent("demo.mp4 · 1:10.250");
			expect(screen.getByPlaceholderText("Leave a comment on this line...")).toHaveValue("Jank here");
		});

		it("still stores the comment and its markers when no still can be made", async () => {
			frameStill.captureFrameStill.mockResolvedValueOnce(null);
			const user = userEvent.setup();
			const { at } = await renderClip();
			at(5);
			stageVideo(screen.getByTestId("viewer-main-video") as HTMLVideoElement);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 400, clientY: 225 });
			await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "here");
			await user.click(screen.getByRole("button", { name: "Add comment" }));
			await waitFor(() => expect(reviewApi().addReviewComment).toHaveBeenCalled());
			const { comment } = reviewApi().addReviewComment.mock.calls[0][0] as { comment: ReviewComment };
			expect(comment.anchor).toEqual(expect.objectContaining({ points: [{ n: 1, x: 0.5, y: 0.5 }] }));
			expect(comment.anchor).not.toHaveProperty("still");
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(reviewApi().setReviewCommentStill).not.toHaveBeenCalled();
		});
	});
});

