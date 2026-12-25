import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskImageViewer from "../TaskImageViewer";
import { I18nProvider } from "../../i18n";
import type { SharedImage } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			readImageBase64: vi.fn(),
			getSharedMediaUrl: vi.fn(),
			openImageFile: vi.fn().mockResolvedValue(undefined),
			revealImageFile: vi.fn().mockResolvedValue(undefined),
			copyImageToClipboard: vi.fn().mockResolvedValue(undefined),
			uploadImageBase64: vi.fn(),
		},
	},
}));

const frameStill = vi.hoisted(() => ({
	captureFrameStill: vi.fn(async (_url: string, _time: number, _markers: unknown[]) => "RkE=" as string | null),
	captureImageStill: vi.fn(async (_url: string, _markers: unknown[]) => "SU1H" as string | null),
	composeCompareStill: vi.fn(async (_a: string | null, _b: string | null) => "QUI=" as string | null),
}));
vi.mock("../../utils/frame-still", () => frameStill);

// happy-dom has no Electrobun bridge, so the default is remote; file actions are checked on the desktop path.
const platform = vi.hoisted(() => ({ remote: true }));
vi.mock("../../utils/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../utils/platform")>()),
	isRemote: () => platform.remote,
}));

import { api } from "../../rpc";
import type { ReviewComment } from "../../../shared/review";
const mockedApi = vi.mocked(api, true);
const reviewApi = () => mockedApi.request as unknown as Record<string, ReturnType<typeof vi.fn>>;

function img(id: string, name: string, extra: Partial<SharedImage> = {}): SharedImage {
	return { id, storedPath: `/wt/shared-images/${id}.png`, originalPath: `/tmp/${name}`, name, mime: "image/png", bytes: 100, createdAt: 1, ...extra };
}
function vid(id: string, name: string, extra: Partial<SharedImage> = {}): SharedImage {
	return img(id, name, { storedPath: `/wt/shared-images/${id}.mp4`, mime: "video/mp4", ...extra });
}

function renderViewer(images: SharedImage[], initialIndex: number, extra: Record<string, unknown> = {}) {
	const onClose = vi.fn();
	render(
		<I18nProvider>
			<TaskImageViewer images={images} initialIndex={initialIndex} onClose={onClose} {...extra} />
		</I18nProvider>,
	);
	return onClose;
}

const key = (k: string, code: string) => fireEvent.keyDown(window, { key: k, code });

beforeEach(() => {
	localStorage.removeItem("dev3-media-annotate");
	for (const name of ["addReviewComment", "setReviewCommentStill", "updateReviewComment", "deleteReviewComment", "markReviewCommentsSent", "reopenReviewComment", "sendAgentMessageNow"]) {
		reviewApi()[name] = vi.fn().mockResolvedValue({ spilledPath: null });
	}
	(mockedApi.request.uploadImageBase64 as ReturnType<typeof vi.fn>).mockResolvedValue({ path: "/up/compare.png" });
	frameStill.captureFrameStill.mockClear();
	frameStill.captureImageStill.mockClear();
	frameStill.composeCompareStill.mockClear();
	(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockImplementation(async ({ path }: { path: string }) => ({ dataUrl: `data:image/png;base64,${path}` }));
	(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockImplementation(async ({ path }: { path: string }) => ({ url: `http://127.0.0.1:4242${path}`, path }));
});

describe("TaskImageViewer A/B compare — images", () => {
	const IMAGES = [img("one", "v1.png", { caption: "first take" }), img("two", "v2.png", { caption: "second take" })];

	it("compares the shown image with the previous version, older one as A, both captions shown", async () => {
		renderViewer(IMAGES, 1);
		await userEvent.click(await screen.findByTestId("image-viewer-compare"));
		const stage = await screen.findByTestId("compare-stage");
		expect(stage).toHaveAttribute("data-layout", "side");
		expect(screen.getByTestId("compare-a-label")).toHaveTextContent("v1.png");
		expect(screen.getByTestId("compare-b-label")).toHaveTextContent("v2.png");
		await waitFor(() => expect(screen.getByTestId("compare-b-image")).toHaveAttribute("src", "data:image/png;base64,/wt/shared-images/two.png"));
		expect(screen.getByTestId("viewer-compare-captions")).toHaveTextContent("first take");
		expect(screen.getByTestId("viewer-compare-captions")).toHaveTextContent("second take");
		// No task to store comments on, so no comment toggle.
		expect(screen.queryByTestId("image-viewer-comment")).toBeNull();
	});

	describe("a --vs pair arriving while the viewer is open", () => {
		const ONE = img("one", "v1.png");
		const TWO = img("two", "v2.png", { compareWith: "one" });

		it("keeps the aside and its typed reply when a pair lands mid-sentence", async () => {
			const user = userEvent.setup();
			const sent = { id: "r1", body: "tighten the header", createdAt: "2026-12-17T00:00:00.000Z", sentAt: "2026-12-17T00:01:00.000Z", anchor: { kind: "image-region", imageId: "one", name: "v1.png", path: "/wt/shared-images/one.png", caption: null, x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
			const withReview = (images: SharedImage[], newIds: string[]) => (
				<I18nProvider>
					<TaskImageViewer images={images} initialIndex={0} onClose={vi.fn()} newIds={newIds} taskId="t1" projectId="p1" task={{ id: "t1", review: [sent] } as never} />
				</I18nProvider>
			);
			const { rerender } = render(withReview([ONE], []));
			await screen.findByTestId("viewer-main-image");
			await user.click(screen.getByTestId("image-viewer-comment"));
			const reply = await screen.findByPlaceholderText("Add to this comment…");
			await user.type(reply, "and the footer");
			rerender(withReview([ONE, TWO], ["two"]));
			await act(async () => {});
			expect(screen.queryByTestId("compare-stage")).toBeNull();
			expect(screen.getByPlaceholderText("Add to this comment…")).toHaveValue("and the footer");
		});
	});
});

// Every header action on a stored file used to act on A alone; in compare it asks which version.
describe("TaskImageViewer A/B compare — header file actions pick A or B", () => {
	const IMAGES = [img("one", "v1.png"), img("two", "v2.png")];
	// Real base64, because a download decodes it: "ONE" and "TWO".
	const BYTES: Record<string, string> = { "/wt/shared-images/one.png": "T05F", "/wt/shared-images/two.png": "VFdP" };
	beforeEach(() => {
		platform.remote = false;
		(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockImplementation(async ({ path }: { path: string }) => ({ dataUrl: `data:image/png;base64,${BYTES[path]}` }));
	});
	afterEach(() => { platform.remote = true; });

	function spyDownload() {
		const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:img");
		const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const names: string[] = [];
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			names.push(this.download);
		});
		return { names, restore: () => { createObjectURL.mockRestore(); revokeObjectURL.mockRestore(); click.mockRestore(); } };
	}

	async function openCompare() {
		renderViewer(IMAGES, 1);
		await userEvent.click(await screen.findByTestId("image-viewer-compare"));
		await screen.findByTestId("compare-stage");
		await waitFor(() => expect(screen.getByTestId("compare-b-image")).toHaveAttribute("src", "data:image/png;base64,VFdP"));
	}
	const menuItems = () => screen.getAllByRole("menuitem");

	it("downloads B when B is picked from the Download menu", async () => {
		const spy = spyDownload();
		await openCompare();
		const download = screen.getByTestId("image-viewer-download");
		expect(download).toHaveAttribute("aria-haspopup", "menu");
		await userEvent.click(download);
		expect(spy.names).toEqual([]);
		expect(download).toHaveAttribute("aria-expanded", "true");
		expect(menuItems().map((item) => item.textContent)).toEqual(["A · v1.png", "B · v2.png", "Both versions"]);
		await userEvent.click(screen.getByRole("menuitem", { name: "B · v2.png" }));
		expect(spy.names).toEqual(["v2.png"]);
		expect(screen.queryByRole("menu")).toBeNull();
		expect(screen.getByTestId("compare-stage")).toBeInTheDocument();
		spy.restore();
	});
});

/** happy-dom lays nothing out: every box is a 400×300 rectangle at the origin, so a click maps to 0..1 directly. */
function layoutAt400x300() {
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect);
	HTMLElement.prototype.setPointerCapture = () => {};
}
const sideLayerWrapper = (side: "a" | "b") => document.querySelector<HTMLElement>(`[data-compare-markers='${side}']`)!;
const sideLayer = (side: "a" | "b") => sideLayerWrapper(side).querySelector<HTMLElement>("[data-testid='review-markers']")!;
function dragOn(layer: HTMLElement, from: [number, number], to: [number, number]) {
	fireEvent.pointerDown(layer, { button: 0, clientX: from[0], clientY: from[1], pointerId: 1 });
	fireEvent.pointerMove(layer, { clientX: to[0], clientY: to[1], pointerId: 1 });
	fireEvent.pointerUp(layer, { clientX: to[0], clientY: to[1], pointerId: 1 });
}

describe("TaskImageViewer A/B compare — comments on images", () => {
	const IMAGES = [img("one", "v1.png", { caption: "first take" }), img("two", "v2.png")];

	afterEach(() => vi.restoreAllMocks());

	it("puts a click on the left pane on A and one on the right pane on B, and stores both in one compare comment", async () => {
		layoutAt400x300();
		const user = userEvent.setup();
		renderViewer(IMAGES, 1, { taskId: "t1", projectId: "p1", task: { id: "t1", review: [] } });
		key("v", "KeyV");
		await screen.findByTestId("compare-stage");
		await user.click(screen.getByTestId("image-viewer-comment"));
		expect(screen.getByTestId("compare-review")).toHaveTextContent("Mark A and B where they differ");
		expect(screen.getByTestId("marker-tools")).toBeInTheDocument();
		fireEvent.pointerDown(sideLayer("a"), { button: 0, clientX: 100, clientY: 60 });
		key("b", "KeyB");
		dragOn(sideLayer("b"), [200, 30], [300, 120]);
		expect(sideLayer("a").querySelectorAll("[data-testid='review-marker']")).toHaveLength(1);
		expect(sideLayer("b").querySelectorAll("[data-testid='review-marker']")).toHaveLength(1);
		expect(screen.getByTestId("compare-review-composer")).toHaveTextContent("A/B · 2 markers");
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#2 is new on B");
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		await waitFor(() => expect(reviewApi().addReviewComment).toHaveBeenCalled());
		const { comment } = reviewApi().addReviewComment.mock.calls[0][0] as { comment: ReviewComment };
		expect(comment.anchor).toEqual({
			kind: "media-compare",
			media: "image",
			layout: "side",
			a: { imageId: "one", name: "v1.png", path: "/wt/shared-images/one.png", caption: "first take", points: [{ n: 1, x: 0.25, y: 0.2 }] },
			b: { imageId: "two", name: "v2.png", path: "/wt/shared-images/two.png", caption: null, points: [{ n: 2, kind: "box", x: 0.625, y: 0.25, w: 0.25, h: 0.3 }] },
			excerpt: "A/B: v1.png vs v2.png",
		});
		expect(frameStill.captureImageStill).toHaveBeenCalledWith("data:image/png;base64,/wt/shared-images/one.png", [{ n: 1, x: 0.25, y: 0.2 }]);
		expect(frameStill.captureImageStill).toHaveBeenCalledWith("data:image/png;base64,/wt/shared-images/two.png", [{ n: 2, kind: "box", x: 0.625, y: 0.25, w: 0.25, h: 0.3 }]);
		await waitFor(() => expect(reviewApi().setReviewCommentStill).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", commentId: comment.id, still: "/up/compare.png" }));
		expect(screen.getByTestId("compare-review-thread")).toHaveTextContent("#2 is new on B");
	});
});

describe("TaskImageViewer A/B compare — video", () => {
	afterEach(() => vi.restoreAllMocks());

	const PAIR = [vid("a", "v1.mp4", { isUnread: true }), vid("b", "v2.mp4", { isUnread: true, compareWith: "a" })];

	it("opens a fresh --vs pair already compared, A driving the transport", async () => {
		renderViewer(PAIR, 0, { newIds: ["a", "b"] });
		expect(await screen.findByTestId("compare-stage")).toHaveAttribute("data-layout", "side");
		const master = (await screen.findByTestId("compare-a-video")) as HTMLVideoElement;
		const follower = (await screen.findByTestId("compare-b-video")) as HTMLVideoElement;
		expect(master).toHaveAttribute("src", "http://127.0.0.1:4242/wt/shared-images/a.mp4");
		expect(follower).toHaveAttribute("src", "http://127.0.0.1:4242/wt/shared-images/b.mp4");
		expect(screen.getByTestId("video-review-bar")).toBeInTheDocument();
		// Paused: a seek on A puts B on the same moment.
		act(() => {
			master.currentTime = 3.5;
			master.dispatchEvent(new Event("seeking"));
		});
		expect(follower.currentTime).toBeCloseTo(3.5);
	});
});
