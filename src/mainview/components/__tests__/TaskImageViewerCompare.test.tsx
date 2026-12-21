import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import type { ReviewComment, ReviewMediaCompareAnchor } from "../../../shared/review";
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
		const viewer = (images: SharedImage[], newIds: string[]) => (
			<I18nProvider>
				<TaskImageViewer images={images} initialIndex={0} onClose={vi.fn()} newIds={newIds} taskId="t1" projectId="p1" task={{ id: "t1", review: [] } as never} />
			</I18nProvider>
		);

		it("enters compare when the comments aside is merely open, with nothing drafted", async () => {
			const { rerender } = render(viewer([ONE], []));
			await screen.findByTestId("viewer-main-image");
			await userEvent.click(screen.getByTestId("image-viewer-comment"));
			expect(screen.getByTestId("image-viewer-comment")).toHaveAttribute("aria-pressed", "true");
			rerender(viewer([ONE, TWO], ["two"]));
			expect(await screen.findByTestId("compare-stage")).toBeInTheDocument();
		});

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

		it("keeps the stage while a marker is drafted on the picture", async () => {
			const { rerender } = render(viewer([ONE], []));
			const picture = (await screen.findByTestId("viewer-main-image")) as HTMLImageElement;
			const rect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
			Object.defineProperty(picture, "naturalWidth", { value: 400, configurable: true });
			Object.defineProperty(picture, "naturalHeight", { value: 300, configurable: true });
			picture.getBoundingClientRect = rect;
			(picture.parentElement as HTMLElement).getBoundingClientRect = rect;
			fireEvent.load(picture);
			const layer = screen.getByTestId("review-markers");
			layer.getBoundingClientRect = rect;
			fireEvent.pointerDown(layer, { button: 0, clientX: 100, clientY: 60 });
			expect(screen.getAllByTestId("review-marker")).toHaveLength(1);
			rerender(viewer([ONE, TWO], ["two"]));
			await act(async () => {});
			expect(screen.queryByTestId("compare-stage")).toBeNull();
			expect(screen.getAllByTestId("review-marker")).toHaveLength(1);
		});
	});

	it("wipes with a divider that the keyboard moves, clipping B to its right", async () => {
		renderViewer(IMAGES, 1);
		key("v", "KeyV");
		await screen.findByTestId("compare-stage");
		key("w", "KeyW");
		expect(screen.getByTestId("compare-stage")).toHaveAttribute("data-layout", "wipe");
		const divider = screen.getByRole("slider", { name: "Wipe divider" });
		expect(divider).toHaveAttribute("aria-valuenow", "50");
		fireEvent.keyDown(divider, { key: "ArrowRight" });
		fireEvent.keyDown(divider, { key: "ArrowLeft", shiftKey: true });
		expect(divider).toHaveAttribute("aria-valuenow", "42");
		expect(screen.getByTestId("compare-wipe-b").style.clipPath).toBe("inset(0 0 0 42%)");
		// Key repeat can deliver several presses before React renders: each one counts.
		act(() => {
			for (let i = 0; i < 4; i++) divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		expect(divider).toHaveAttribute("aria-valuenow", "50");
		await userEvent.click(screen.getByRole("radio", { name: "Side by side" }));
		expect(screen.getByTestId("compare-stage")).toHaveAttribute("data-layout", "side");
	});

	it("swaps A and B with X, and Escape leaves compare before the viewer", async () => {
		const onClose = renderViewer(IMAGES, 1);
		key("v", "KeyV");
		await screen.findByTestId("compare-stage");
		key("x", "KeyX");
		expect(screen.getByTestId("compare-a-label")).toHaveTextContent("v2.png");
		expect(document.querySelector<HTMLElement>("[data-compare-side='b']")).toHaveAccessibleName("v1.png");
		key("x", "KeyX");
		expect(screen.getByTestId("compare-a-label")).toHaveTextContent("v1.png");
		key("Escape", "Escape");
		await waitFor(() => expect(screen.queryByTestId("compare-stage")).toBeNull());
		expect(onClose).not.toHaveBeenCalled();
		expect(screen.getByTestId("viewer-main-image")).toBeInTheDocument();
	});

	it("offers no compare for a lone image or an audio track", async () => {
		renderViewer([img("one", "v1.png"), img("voice", "a.mp3", { mime: "audio/mpeg", storedPath: "/wt/a.mp3" })], 0);
		await screen.findByTestId("viewer-main-image");
		expect(screen.queryByTestId("image-viewer-compare")).toBeNull();
		key("v", "KeyV");
		expect(screen.queryByTestId("compare-stage")).toBeNull();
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

	it("acts on the item on stage at once outside compare, with no menu", async () => {
		const spy = spyDownload();
		renderViewer(IMAGES, 1);
		await screen.findByTestId("viewer-main-image");
		const download = screen.getByTestId("image-viewer-download");
		expect(download).not.toHaveAttribute("aria-haspopup");
		await userEvent.click(download);
		expect(screen.queryByRole("menu")).toBeNull();
		expect(spy.names).toEqual(["v2.png"]);
		spy.restore();
	});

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

	it("downloads both versions from one pick", async () => {
		const spy = spyDownload();
		await openCompare();
		await userEvent.click(screen.getByTestId("image-viewer-download"));
		await userEvent.click(screen.getByRole("menuitem", { name: "Both versions" }));
		await waitFor(() => expect(spy.names).toEqual(["v1.png", "v2.png"]));
		spy.restore();
	});

	it("copies, opens and reveals B's own file", async () => {
		const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
		await openCompare();
		const pickB = async (testId: string) => {
			await userEvent.click(screen.getByTestId(testId));
			expect(menuItems().map((item) => item.textContent)).toEqual(["A · v1.png", "B · v2.png"]);
			await userEvent.click(screen.getByRole("menuitem", { name: "B · v2.png" }));
		};
		await pickB("image-viewer-copy-image");
		await waitFor(() => expect(mockedApi.request.copyImageToClipboard).toHaveBeenLastCalledWith({ pngBase64: "VFdP" }));
		await pickB("image-viewer-copy-path");
		await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("/wt/shared-images/two.png"));
		await pickB("image-viewer-open");
		expect(mockedApi.request.openImageFile).toHaveBeenLastCalledWith({ path: "/wt/shared-images/two.png" });
		await pickB("image-viewer-reveal");
		expect(mockedApi.request.revealImageFile).toHaveBeenLastCalledWith({ path: "/wt/shared-images/two.png" });
		writeText.mockRestore();
	});

	it("runs from the keyboard, and Escape closes only the menu, back on its button", async () => {
		const spy = spyDownload();
		const user = userEvent.setup();
		const onClose = renderViewer(IMAGES, 1);
		await user.click(await screen.findByTestId("image-viewer-compare"));
		await screen.findByTestId("compare-stage");
		await waitFor(() => expect(screen.getByTestId("compare-b-image")).toHaveAttribute("src", "data:image/png;base64,VFdP"));
		const download = screen.getByTestId("image-viewer-download");
		download.focus();
		await user.keyboard("{Enter}");
		await waitFor(() => expect(screen.getByRole("menuitem", { name: "A · v1.png" })).toHaveFocus());
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("menu")).toBeNull();
		expect(download).toHaveFocus();
		expect(onClose).not.toHaveBeenCalled();
		expect(screen.getByTestId("compare-stage")).toBeInTheDocument();
		await user.keyboard("{Enter}");
		await waitFor(() => expect(screen.getByRole("menuitem", { name: "A · v1.png" })).toHaveFocus());
		await user.keyboard("{ArrowDown}{Enter}");
		expect(spy.names).toEqual(["v2.png"]);
		expect(download).toHaveFocus();
		spy.restore();
	});
});

describe("TaskImageViewer — a --vs pair is one item of the history", () => {
	const HISTORY = [
		img("one", "one.png"),
		img("two", "two.png"),
		img("before", "before.png", { caption: "old header" }),
		img("after", "after.png", { caption: "new header", compareWith: "before" }),
		img("three", "three.png"),
	];
	const cell = (index: number) => document.querySelector<HTMLElement>(`[data-thumb-index='${index}']`)!;
	const aLabel = () => screen.getByTestId("compare-a-label");
	const bLabel = () => screen.getByTestId("compare-b-label");

	it("draws the pair as one split A|B cell and counts it once", async () => {
		renderViewer(HISTORY, 0);
		await screen.findByTestId("viewer-main-image");
		expect(document.querySelectorAll("[data-thumb-index]")).toHaveLength(4);
		expect(cell(2)).toHaveAttribute("data-thumb-pair", "true");
		expect(cell(2)).toHaveAccessibleName("Compare before.png with after.png");
		expect(cell(2).querySelectorAll("[data-testid='viewer-thumb-pair-half']")).toHaveLength(2);
		expect(screen.getByText("1 / 4")).toBeInTheDocument();
	});

	it("opens exactly the pair from its cell, and a single cell leaves compare instead of replacing a side", async () => {
		renderViewer(HISTORY, 0);
		await screen.findByTestId("viewer-main-image");
		await userEvent.click(cell(2));
		expect(await screen.findByTestId("compare-stage")).toBeInTheDocument();
		expect(aLabel()).toHaveTextContent("before.png");
		expect(bLabel()).toHaveTextContent("after.png");
		expect(screen.getByText("3 / 4")).toBeInTheDocument();
		expect(cell(2)).toHaveAttribute("aria-current", "true");

		await userEvent.click(cell(0));
		expect(screen.queryByTestId("compare-stage")).toBeNull();
		expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "one.png");
		expect(screen.getByText("1 / 4")).toBeInTheDocument();
	});

	it("steps over the pair as one item with the arrow keys, compare included", async () => {
		renderViewer(HISTORY, 1);
		await screen.findByTestId("viewer-main-image");
		key("ArrowRight", "ArrowRight");
		expect(await screen.findByTestId("compare-stage")).toBeInTheDocument();
		expect(aLabel()).toHaveTextContent("before.png");
		expect(bLabel()).toHaveTextContent("after.png");
		key("ArrowRight", "ArrowRight");
		await waitFor(() => expect(screen.queryByTestId("compare-stage")).toBeNull());
		expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "three.png");
		expect(screen.getByText("4 / 4")).toBeInTheDocument();
		key("ArrowLeft", "ArrowLeft");
		expect(await screen.findByTestId("compare-stage")).toBeInTheDocument();
		key("Home", "Home");
		await waitFor(() => expect(screen.queryByTestId("compare-stage")).toBeNull());
		expect(screen.getByText("1 / 4")).toBeInTheDocument();
	});

	it("counts a new pair once in the new badge", async () => {
		renderViewer(HISTORY, 2, { newIds: HISTORY.map((item) => item.id) });
		expect(await screen.findByTestId("image-viewer-new-count")).toHaveTextContent("4 new");
	});

	it("changes a side only through the A and B pickers, and the pair's cell brings the published pair back", async () => {
		renderViewer(HISTORY, 2);
		await screen.findByTestId("compare-stage");
		fireEvent.change(screen.getByTestId("compare-pick-b"), { target: { value: "three" } });
		expect(aLabel()).toHaveTextContent("before.png");
		expect(bLabel()).toHaveTextContent("three.png");
		expect(cell(3)).toHaveAttribute("data-compare-side", "b");
		fireEvent.change(screen.getByTestId("compare-pick-a"), { target: { value: "one" } });
		expect(aLabel()).toHaveTextContent("one.png");
		expect(bLabel()).toHaveTextContent("three.png");
		expect(cell(0)).toHaveAttribute("aria-current", "true");

		await userEvent.click(cell(2));
		expect(aLabel()).toHaveTextContent("before.png");
		expect(bLabel()).toHaveTextContent("after.png");
	});

	it("treats an arrow or Home/End past either end as no step: compare and a picked side stay", async () => {
		renderViewer(HISTORY, 0);
		await screen.findByTestId("viewer-main-image");
		key("v", "KeyV");
		expect(await screen.findByTestId("compare-stage")).toBeInTheDocument();
		key("ArrowLeft", "ArrowLeft");
		key("Home", "Home");
		expect(screen.getByTestId("compare-stage")).toBeInTheDocument();
		expect(aLabel()).toHaveTextContent("one.png");

		const tail = [img("one", "one.png"), img("before", "before.png"), img("after", "after.png", { compareWith: "before" })];
		cleanup();
		renderViewer(tail, 2);
		await screen.findByTestId("compare-stage");
		fireEvent.change(screen.getByTestId("compare-pick-b"), { target: { value: "one" } });
		key("ArrowRight", "ArrowRight");
		key("End", "End");
		expect(aLabel()).toHaveTextContent("before.png");
		expect(bLabel()).toHaveTextContent("one.png");
	});

	it("labels rail cells by their role on the stage, so a hand-picked B is the only B", async () => {
		renderViewer(HISTORY, 2);
		await screen.findByTestId("compare-stage");
		fireEvent.change(screen.getByTestId("compare-pick-b"), { target: { value: "three" } });
		const badges = () => Array.from(document.querySelectorAll("[data-testid='viewer-thumb-side']")).map((badge) => badge.textContent);
		expect(badges()).toEqual(["A", "B"]);
		expect(cell(3).querySelector("[data-testid='viewer-thumb-side']")).toHaveTextContent("B");
	});

	it("brings the published order back when the pair's cell is clicked after a swap", async () => {
		renderViewer(HISTORY, 2);
		await screen.findByTestId("compare-stage");
		key("x", "KeyX");
		expect(aLabel()).toHaveTextContent("after.png");
		await userEvent.click(cell(2));
		expect(aLabel()).toHaveTextContent("before.png");
		expect(bLabel()).toHaveTextContent("after.png");
	});

	it("shows the halves of a pair whose one side was deleted as two cells of their own", async () => {
		renderViewer(HISTORY.map((item) => (item.id === "after" ? { ...item, removedAt: 5 } : item)), 0);
		await screen.findByTestId("viewer-main-image");
		expect(document.querySelectorAll("[data-thumb-index]")).toHaveLength(5);
		expect(document.querySelector("[data-thumb-pair]")).toBeNull();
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

	it("cycles free-hand colours across A and B, stores them on each side and hands them to the still", async () => {
		layoutAt400x300();
		const user = userEvent.setup();
		renderViewer(IMAGES, 1, { taskId: "t1", projectId: "p1", task: { id: "t1", review: [] } });
		key("v", "KeyV");
		await screen.findByTestId("compare-stage");
		await user.click(screen.getByTestId("image-viewer-comment"));
		key("d", "KeyD");
		dragOn(sideLayer("a"), [100, 60], [200, 160]);
		dragOn(sideLayer("b"), [150, 60], [250, 160]);
		const colorsOn = (side: "a" | "b") => Array.from(sideLayer(side).querySelectorAll<SVGGElement>('[data-marker-shape="freehand"]')).map((g) => g.dataset.color);
		expect(colorsOn("a")).toEqual(["yellow"]);
		expect(colorsOn("b")).toEqual(["cyan"]);
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#1 vs #2");
		await user.click(screen.getByRole("button", { name: "Add comment" }));
		await waitFor(() => expect(reviewApi().addReviewComment).toHaveBeenCalled());
		const { comment } = reviewApi().addReviewComment.mock.calls[0][0] as { comment: ReviewComment };
		const anchor = comment.anchor as ReviewMediaCompareAnchor;
		expect(anchor.a.points).toMatchObject([{ n: 1, kind: "freehand", color: "yellow" }]);
		expect(anchor.b.points).toMatchObject([{ n: 2, kind: "freehand", color: "cyan" }]);
		expect(frameStill.captureImageStill).toHaveBeenCalledWith("data:image/png;base64,/wt/shared-images/two.png", [expect.objectContaining({ n: 2, color: "cyan" })]);
		// Stored, the strokes keep their colours on their own versions.
		await waitFor(() => expect(colorsOn("b")).toEqual(["cyan"]));
		expect(colorsOn("a")).toEqual(["yellow"]);
	});

	it("draws a stored compare comment's markers on the version they belong to, also after a swap", async () => {
		layoutAt400x300();
		const stored: ReviewComment = {
			id: "c1",
			body: "B moved the logo",
			createdAt: "2026-12-16T00:00:00Z",
			anchor: {
				kind: "media-compare",
				media: "image",
				layout: "side",
				a: { imageId: "one", name: "v1.png", path: "/wt/shared-images/one.png", caption: null },
				b: { imageId: "two", name: "v2.png", path: "/wt/shared-images/two.png", caption: null, points: [{ n: 1, x: 0.5, y: 0.5 }] },
				excerpt: "A/B: v1.png vs v2.png",
			},
		};
		renderViewer(IMAGES, 1, { taskId: "t1", projectId: "p1", task: { id: "t1", review: [stored] } });
		key("v", "KeyV");
		await screen.findByTestId("compare-stage");
		await userEvent.click(screen.getByTestId("image-viewer-comment"));
		expect(screen.getByTestId("compare-review")).toHaveTextContent("B moved the logo");
		expect(sideLayer("b").querySelectorAll("[data-testid='review-marker-saved']")).toHaveLength(1);
		expect(sideLayer("a").querySelectorAll("[data-testid='review-marker-saved']")).toHaveLength(0);
		key("x", "KeyX");
		await waitFor(() => expect(screen.getByTestId("compare-a-label")).toHaveTextContent("v2.png"));
		await waitFor(() => expect(sideLayer("a").querySelectorAll("[data-testid='review-marker-saved']")).toHaveLength(1));
		expect(sideLayer("b").querySelectorAll("[data-testid='review-marker-saved']")).toHaveLength(0);
	});

	it("opening a wipe comment brings back its layout and divider, so B's markers show where they were placed", async () => {
		layoutAt400x300();
		const stored: ReviewComment = {
			id: "c1",
			body: "B's new badge",
			createdAt: "2026-12-16T00:00:00Z",
			anchor: {
				kind: "media-compare",
				media: "image",
				layout: "wipe",
				divider: 0.3,
				a: { imageId: "one", name: "v1.png", path: "/wt/shared-images/one.png", caption: null },
				b: { imageId: "two", name: "v2.png", path: "/wt/shared-images/two.png", caption: null, points: [{ n: 1, x: 0.4, y: 0.5 }] },
				excerpt: "A/B: v1.png vs v2.png",
			},
		};
		renderViewer(IMAGES, 1, { taskId: "t1", projectId: "p1", task: { id: "t1", review: [stored] } });
		key("v", "KeyV");
		await screen.findByTestId("compare-stage");
		expect(screen.getByTestId("compare-stage").dataset.layout).toBe("side");
		await userEvent.click(screen.getByTestId("image-viewer-comment"));
		await userEvent.click(screen.getByTestId("compare-review-thread"));
		await waitFor(() => expect(screen.getByTestId("compare-stage").dataset.layout).toBe("wipe"));
		expect(screen.getByTestId("compare-wipe-b").style.clipPath).toBe("inset(0 0 0 30%)");
		expect(sideLayerWrapper("b").style.clipPath).toBe("inset(0 0 0 30%)");
		expect(sideLayer("b").querySelectorAll("[data-testid='review-marker-saved']")).toHaveLength(1);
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

	it("re-syncs B when its own seek finishes, after a master seek it had to skip", async () => {
		renderViewer(PAIR, 0, { newIds: ["a", "b"] });
		const master = (await screen.findByTestId("compare-a-video")) as HTMLVideoElement;
		const follower = (await screen.findByTestId("compare-b-video")) as HTMLVideoElement;
		let seeking = false;
		Object.defineProperty(follower, "seeking", { configurable: true, get: () => seeking });
		const seekMaster = (time: number) => act(() => {
			master.currentTime = time;
			master.dispatchEvent(new Event("seeking"));
			master.dispatchEvent(new Event("seeked"));
		});
		seekMaster(2);
		expect(follower.currentTime).toBeCloseTo(2);
		// A slow B is still decoding frame 2 when the scrub moves A on: that seek is skipped...
		seeking = true;
		seekMaster(5);
		expect(follower.currentTime).toBeCloseTo(2);
		// ...and caught up the moment B's own seek lands.
		seeking = false;
		act(() => { follower.dispatchEvent(new Event("seeked")); });
		expect(follower.currentTime).toBeCloseTo(5);
	});

	it("keeps the playhead when compare opens and closes", async () => {
		renderViewer([vid("a", "v1.mp4"), vid("b", "v2.mp4")], 0);
		const normal = (await screen.findByTestId("viewer-main-video")) as HTMLVideoElement;
		act(() => { normal.currentTime = 7; });
		key("v", "KeyV");
		const master = (await screen.findByTestId("compare-a-video")) as HTMLVideoElement;
		act(() => { master.dispatchEvent(new Event("loadedmetadata")); });
		expect(master.currentTime).toBeCloseTo(7);
		act(() => { master.currentTime = 9; });
		key("v", "KeyV");
		const back = (await screen.findByTestId("viewer-main-video")) as HTMLVideoElement;
		act(() => { back.dispatchEvent(new Event("loadedmetadata")); });
		expect(back.currentTime).toBeCloseTo(9);
	});

	it("says so when one side cannot be decoded instead of showing a black pane", async () => {
		renderViewer(PAIR, 0, { newIds: ["a", "b"] });
		const follower = await screen.findByTestId("compare-b-video");
		act(() => { follower.dispatchEvent(new Event("error")); });
		expect(await screen.findByText("Video unavailable")).toBeInTheDocument();
		expect(screen.queryByTestId("compare-b-video")).toBeNull();
		expect(screen.getByTestId("compare-a-video")).toBeInTheDocument();
	});

	it("recovers a side whose URL failed once the host hands out a fresh one, on the master's moment", async () => {
		renderViewer(PAIR, 0, { newIds: ["a", "b"] });
		const master = (await screen.findByTestId("compare-a-video")) as HTMLVideoElement;
		const follower = await screen.findByTestId("compare-b-video");
		act(() => { master.currentTime = 6; });
		const FRESH = "http://127.0.0.1:4242/shared-media/fresh-b";
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockImplementation(async ({ path }: { path: string }) => (
			path.endsWith("b.mp4") ? { url: FRESH, path: "/shared-media/fresh-b" } : { url: `http://127.0.0.1:4242${path}`, path }
		));
		act(() => { follower.dispatchEvent(new Event("error")); });
		await waitFor(() => expect(screen.getByTestId("compare-b-video")).toHaveAttribute("src", FRESH));
		expect(screen.queryByText("Video unavailable")).toBeNull();
		act(() => { screen.getByTestId("compare-b-video").dispatchEvent(new Event("loadedmetadata")); });
		expect((screen.getByTestId("compare-b-video") as HTMLVideoElement).currentTime).toBeCloseTo(6);
	});

	it("opens a pair already seen compared as well, A on the left, whichever half it was opened on", async () => {
		renderViewer(PAIR, 1);
		expect(await screen.findByTestId("compare-stage")).toBeInTheDocument();
		expect(await screen.findByTestId("compare-a-video")).toHaveAttribute("src", "http://127.0.0.1:4242/wt/shared-images/a.mp4");
		expect(screen.getByTestId("image-viewer-compare")).toHaveAttribute("aria-pressed", "true");
	});

	it("lets only one side be heard, switched with S", async () => {
		renderViewer(PAIR, 0, { newIds: ["a", "b"] });
		const master = (await screen.findByTestId("compare-a-video")) as HTMLVideoElement;
		const follower = (await screen.findByTestId("compare-b-video")) as HTMLVideoElement;
		expect(master.muted).toBe(false);
		expect(follower.muted).toBe(true);
		key("s", "KeyS");
		await waitFor(() => expect(follower.muted).toBe(false));
		// Silenced with `muted`, not volume: iOS Safari ignores volume.
		expect(master.muted).toBe(true);
		expect(master.volume).toBe(1);
		expect(screen.getByRole("radio", { name: "Hear B" })).toHaveAttribute("aria-checked", "true");
		// The transport's mute is the user's and silences both, whichever side is chosen.
		const muteButton = screen.getByTestId("video-mute");
		expect(muteButton).toHaveAttribute("aria-pressed", "false");
		await userEvent.click(muteButton);
		expect(muteButton).toHaveAttribute("aria-pressed", "true");
		expect(follower.muted).toBe(true);
		expect(master.muted).toBe(true);
		await userEvent.click(muteButton);
		expect(follower.muted).toBe(false);
	});

	it("loops four seconds around the playhead with O and draws the range on the timeline", async () => {
		renderViewer(PAIR, 0, { newIds: ["a", "b"] });
		const master = (await screen.findByTestId("compare-a-video")) as HTMLVideoElement;
		Object.defineProperty(master, "duration", { configurable: true, get: () => 20 });
		act(() => { master.currentTime = 10; });
		key("o", "KeyO");
		expect(await screen.findByTestId("compare-loop")).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByTestId("compare-loop")).toHaveTextContent("Loop 0:08.0–0:12.0");
		expect(screen.getByTestId("video-loop-band")).toBeInTheDocument();
		key("o", "KeyO");
		expect(screen.getByTestId("compare-loop")).toHaveAttribute("aria-pressed", "false");
	});

	it("comments on both versions in wipe: markers left of the divider go to A, right of it to B, all numbered together", async () => {
		layoutAt400x300();
		const user = userEvent.setup();
		renderViewer(PAIR, 0, { newIds: ["a", "b"], taskId: "t1", projectId: "p1", task: { id: "t1", review: [] } });
		await screen.findByTestId("compare-a-video");
		key("w", "KeyW");
		await waitFor(() => expect(screen.getByTestId("compare-stage")).toHaveAttribute("data-layout", "wipe"));
		// The layout switch remounts the players: A is a new element now.
		const master = screen.getByTestId("compare-a-video") as HTMLVideoElement;
		act(() => { master.currentTime = 6; });
		key("c", "KeyC");
		expect(await screen.findByTestId("compare-review-composer")).toHaveTextContent("A/B · 0:06.000");
		// Each version's layer is clipped to its own side of the divider, which also limits where it takes clicks.
		expect(sideLayerWrapper("a")).toHaveStyle({ clipPath: "inset(0 50% 0 0)" });
		expect(sideLayerWrapper("b")).toHaveStyle({ clipPath: "inset(0 0 0 50%)" });
		fireEvent.pointerDown(sideLayer("a"), { button: 0, clientX: 100, clientY: 60 });
		key("a", "KeyA");
		dragOn(sideLayer("b"), [240, 240], [320, 60]);
		expect(screen.getByTestId("compare-review-composer")).toHaveTextContent("A/B · 0:06.000 · 2 markers");
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#1 drifts on A, #2 overlaps on B");
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		await waitFor(() => expect(reviewApi().addReviewComment).toHaveBeenCalled());
		const { comment } = reviewApi().addReviewComment.mock.calls[0][0] as { comment: ReviewComment };
		expect(comment.anchor).toEqual({
			kind: "media-compare",
			media: "video",
			layout: "wipe",
			divider: 0.5,
			time: 6,
			frame: null,
			fps: null,
			a: { imageId: "a", name: "v1.mp4", path: "/wt/shared-images/a.mp4", caption: null, points: [{ n: 1, x: 0.25, y: 0.2 }] },
			b: { imageId: "b", name: "v2.mp4", path: "/wt/shared-images/b.mp4", caption: null, points: [{ n: 2, kind: "arrow", x: 0.8, y: 0.2, fx: 0.6, fy: 0.8 }] },
			excerpt: "A/B: v1.mp4 vs v2.mp4 @ 0:06.000",
		});
		// One still with both versions at that moment, each with only its own markers.
		expect(frameStill.captureFrameStill).toHaveBeenCalledWith("http://127.0.0.1:4242/wt/shared-images/a.mp4", 6, [{ n: 1, x: 0.25, y: 0.2 }]);
		expect(frameStill.captureFrameStill).toHaveBeenCalledWith("http://127.0.0.1:4242/wt/shared-images/b.mp4", 6, [{ n: 2, kind: "arrow", x: 0.8, y: 0.2, fx: 0.6, fy: 0.8 }]);
		await waitFor(() => expect(frameStill.composeCompareStill).toHaveBeenCalledWith("RkE=", "RkE="));
		await waitFor(() => expect(reviewApi().setReviewCommentStill).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", commentId: comment.id, still: "/up/compare.png" }));
		expect(mockedApi.request.uploadImageBase64).toHaveBeenCalledWith(expect.objectContaining({ base64: "QUI=", filename: "v1-vs-v2-6000ms-compare.png" }));
		expect(await screen.findByTestId("video-marker")).toHaveAccessibleName("Comment 1 at 0:06.000: #1 drifts on A, #2 overlaps on B");
	});
});
