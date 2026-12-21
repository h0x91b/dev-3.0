import { act, cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskImageViewer from "../TaskImageViewer";
import { I18nProvider } from "../../i18n";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import type { SharedImage } from "../../../shared/types";
import type { ReviewComment, ReviewMarker } from "../../../shared/review";
import { FIRST_FRAME_TIME } from "../../utils/video-first-frame";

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
	it("opens the file on the host from the desktop, and in this browser from remote mode", async () => {
		platform.remote = false;
		renderViewer();
		await userEvent.click(await screen.findByRole("button", { name: "Open in default app" }));
		expect(mockedApi.request.openImageFile).toHaveBeenCalledWith({ path: "/wt/shared-images/c.png" });
		expect(fileOpen.openFileInBrowser).not.toHaveBeenCalled();
	});

	it("labels the remote open action for what it does and hands the file to the browser", async () => {
		platform.remote = true;
		vi.mocked(mockedApi.request.openImageFile).mockClear();
		renderViewer();
		await userEvent.click(await screen.findByRole("button", { name: "Open in new tab" }));
		expect(fileOpen.openFileInBrowser).toHaveBeenCalledWith("/wt/shared-images/c.png");
		expect(mockedApi.request.openImageFile).not.toHaveBeenCalled();
	});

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

	it("opens on the newest image (initialIndex) and shows the counter", async () => {
		renderViewer();
		expect(screen.getByText("3 / 3")).toBeInTheDocument();
		await waitFor(() => {
			expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "three.png");
		});
	});

	it("navigates to the previous image with the prev button", async () => {
		renderViewer();
		await waitFor(() => expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "three.png"));
		await userEvent.click(screen.getByRole("button", { name: /previous image/i }));
		expect(screen.getByText("2 / 3")).toBeInTheDocument();
		await waitFor(() => {
			expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "two.png");
		});
	});

	it("jumps to an image when its thumbnail is clicked", async () => {
		renderViewer();
		// Thumbnail buttons carry the image name as their aria-label.
		await userEvent.click(screen.getByRole("button", { name: "one.png" }));
		expect(screen.getByText("1 / 3")).toBeInTheDocument();
	});

	it("eagerly loads every image, not just the active neighbour window", async () => {
		// Open on the last image → the first image ("a") sits outside [i-1, i, i+1].
		// It must still be fetched so its thumbnail renders a picture, not a placeholder.
		(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockClear();
		renderViewer(vi.fn(), 2);
		await waitFor(() => {
			expect(mockedApi.request.readImageBase64).toHaveBeenCalledWith({ path: "/wt/shared-images/a.png" });
			expect(mockedApi.request.readImageBase64).toHaveBeenCalledWith({ path: "/wt/shared-images/b.png" });
			expect(mockedApi.request.readImageBase64).toHaveBeenCalledWith({ path: "/wt/shared-images/c.png" });
		});
		// Each image is read at most once (priority + background loaders dedupe).
		const calls = (mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mock.calls.map(
			(c) => (c[0] as { path: string }).path,
		);
		expect(new Set(calls).size).toBe(calls.length);
	});

	it("renders a picture in every thumbnail once loaded", async () => {
		renderViewer(vi.fn(), 2);
		await waitFor(() => {
			for (const name of ["one.png", "two.png", "three.png"]) {
				expect(screen.getByRole("button", { name }).querySelector("img")).not.toBeNull();
			}
		});
	});

	it("closes on Escape", async () => {
		const onClose = renderViewer();
		fireEvent.keyDown(window, { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("closes when the close button is clicked", async () => {
		const onClose = renderViewer();
		await userEvent.click(screen.getByTestId("image-viewer-close"));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("shows an error placeholder when the image can't be read", async () => {
		(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockResolvedValue(null);
		renderViewer();
		await waitFor(() => {
			expect(screen.getByText(/image unavailable/i)).toBeInTheDocument();
		});
	});

	it("toggles fullscreen and flips the button label", async () => {
		renderViewer();
		const btn = screen.getByTestId("image-viewer-fullscreen");
		expect(btn).toHaveAttribute("aria-label", "Fullscreen");
		await userEvent.click(btn);
		expect(screen.getByTestId("image-viewer-fullscreen")).toHaveAttribute("aria-label", "Exit fullscreen");
	});

	it("renders the agent's caption for the active image", async () => {
		const withCaption: SharedImage[] = [
			img("a", "one.png"),
			{ ...img("b", "two.png"), caption: "look at the header" },
		];
		render(
			<I18nProvider>
				<TaskImageViewer images={withCaption} initialIndex={1} onClose={vi.fn()} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("viewer-caption")).toHaveTextContent("look at the header");
	});

	it("zooms the image in on ctrl-wheel (trackpad pinch) in fit mode", async () => {
		renderViewer();
		const image = await screen.findByTestId("viewer-main-image");
		expect(image.style.transform).toContain("scale(1)");
		const stage = image.parentElement as HTMLElement;
		stage.getBoundingClientRect = () =>
			({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
		const wheel = new Event("wheel", { bubbles: true, cancelable: true });
		Object.assign(wheel, { deltaY: -200, ctrlKey: true, clientX: 100, clientY: 50 });
		fireEvent(stage, wheel);
		await waitFor(() => {
			const scale = Number(image.style.transform.match(/scale\(([\d.]+)\)/)?.[1] ?? "1");
			expect(scale).toBeGreaterThan(1);
		});
	});

	it("marks <html> while open so the terminal is hidden behind it", async () => {
		const { unmount } = render(
			<I18nProvider>
				<TaskImageViewer images={IMAGES} initialIndex={0} onClose={vi.fn()} />
			</I18nProvider>,
		);
		expect(document.documentElement.getAttribute("data-image-viewer")).toBe("open");
		unmount();
		expect(document.documentElement.getAttribute("data-image-viewer")).toBeNull();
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

		// The native WKWebView "Save Image As…" is dead here, so right-click must open
		// our own menu — otherwise there is no way to save from a pointer.
		it("offers Save/Copy from a right-click menu over the image", async () => {
			const spy = spyDownload();
			renderViewer();
			const image = await screen.findByTestId("viewer-main-image");
			expect(screen.queryByTestId("image-save-menu")).toBeNull();
			fireEvent.contextMenu(image);
			expect(screen.getByTestId("image-save-menu")).toBeInTheDocument();
			await userEvent.click(screen.getByTestId("image-save-menu-download"));
			expect(spy.names).toEqual(["three.png"]);
			expect(screen.queryByTestId("image-save-menu")).toBeNull();
			spy.restore();
		});

		it("closes the right-click menu on Escape without closing the viewer", async () => {
			const onClose = renderViewer();
			const image = await screen.findByTestId("viewer-main-image");
			fireEvent.contextMenu(image);
			fireEvent.keyDown(window, { key: "Escape" });
			expect(screen.queryByTestId("image-save-menu")).toBeNull();
			expect(onClose).not.toHaveBeenCalled();
		});

		it("copies the picture itself as PNG from the right-click menu", async () => {
			renderViewer();
			fireEvent.contextMenu(await screen.findByTestId("viewer-main-image"));
			await userEvent.click(screen.getByTestId("image-save-menu-copy-image"));
			await waitFor(() => expect(mockedApi.request.copyImageToClipboard).toHaveBeenCalledWith({ pngBase64: "AAAA" }));
			expect(screen.queryByTestId("image-save-menu")).toBeNull();
		});

		it("reveals the stored file from the right-click menu", async () => {
			renderViewer();
			fireEvent.contextMenu(await screen.findByTestId("viewer-main-image"));
			await userEvent.click(screen.getByTestId("image-save-menu-reveal"));
			expect(mockedApi.request.revealImageFile).toHaveBeenCalledWith({ path: "/wt/shared-images/c.png" });
		});

		it("copies the image and reveals its file from the header buttons", async () => {
			renderViewer();
			await screen.findByTestId("viewer-main-image");
			await userEvent.click(screen.getByTestId("image-viewer-copy-image"));
			await waitFor(() => expect(mockedApi.request.copyImageToClipboard).toHaveBeenCalledWith({ pngBase64: "AAAA" }));
			await userEvent.click(screen.getByTestId("image-viewer-reveal"));
			expect(mockedApi.request.revealImageFile).toHaveBeenCalledWith({ path: "/wt/shared-images/c.png" });
		});

		// The host's file manager is useless to a remote browser.
		it("offers no reveal item in remote mode", async () => {
			platform.remote = true;
			try {
				renderViewer();
				fireEvent.contextMenu(await screen.findByTestId("viewer-main-image"));
				expect(screen.getByTestId("image-save-menu-copy-image")).toBeInTheDocument();
				expect(screen.queryByTestId("image-save-menu-reveal")).toBeNull();
				expect(screen.queryByTestId("image-viewer-reveal")).toBeNull();
			} finally {
				platform.remote = false;
			}
		});

		it("disables the header download while the bytes are unavailable", async () => {
			(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("nope"));
			renderViewer();
			await waitFor(() => expect(screen.getByTestId("image-viewer-download")).toBeDisabled());
		});
	});

	// A batch of new images must be countable at a glance: the strip rings each
	// one and the header states how many there are. Opening the viewer already
	// marked them read server-side, so the ids are frozen by the caller.
	describe("new-image highlight", () => {
		function renderWithNew(newIds: string[], initialIndex = 0) {
			render(
				<I18nProvider>
					<TaskImageViewer images={IMAGES} initialIndex={initialIndex} onClose={vi.fn()} newIds={newIds} />
				</I18nProvider>,
			);
		}

		it("rings every new thumbnail and leaves the older ones alone", () => {
			renderWithNew(["b", "c"]);
			expect(screen.getByRole("button", { name: "one.png" })).not.toHaveAttribute("data-thumb-new");
			expect(screen.getByRole("button", { name: /two\.png/ })).toHaveAttribute("data-thumb-new", "true");
			expect(screen.getByRole("button", { name: /three\.png/ })).toHaveAttribute("data-thumb-new", "true");
		});

		it("keeps the ring on the active image too, so the count stays readable", () => {
			renderWithNew(["b", "c"], 2);
			const active = screen.getByRole("button", { name: /three\.png/ });
			expect(active).toHaveAttribute("aria-current", "true");
			expect(active).toHaveAttribute("data-thumb-new", "true");
			expect(active.className).toContain("ring-success");
		});

		it("states how many images are new, and says nothing when none are", () => {
			renderWithNew(["b", "c"]);
			expect(screen.getByTestId("image-viewer-new-count")).toHaveTextContent("2 new");
		});

		it("hides the new-count badge when nothing is new", () => {
			renderWithNew([]);
			expect(screen.queryByTestId("image-viewer-new-count")).toBeNull();
			expect(screen.getByRole("button", { name: "one.png" })).not.toHaveAttribute("data-thumb-new");
		});
	});

	it("wins Escape against the modal that opened it", async () => {
		const onCloseModal = vi.fn();
		const onCloseViewer = vi.fn();
		function ModalWithViewer() {
			// Registers its capture-phase Escape FIRST, exactly like the archived
			// task modal that hosts the shared-images list.
			useEscapeKey(onCloseModal);
			return <TaskImageViewer images={IMAGES} initialIndex={0} onClose={onCloseViewer} />;
		}
		render(<I18nProvider><ModalWithViewer /></I18nProvider>);
		fireEvent.keyDown(window, { key: "Escape" });
		expect(onCloseViewer).toHaveBeenCalled();
		expect(onCloseModal).not.toHaveBeenCalled();
	});
});

describe("TaskImageViewer comment mode", () => {
	const reviewApi = () => mockedApi.request as unknown as Record<string, ReturnType<typeof vi.fn>>;

	beforeEach(() => {
		for (const name of ["addReviewComment", "setReviewCommentStill", "updateReviewComment", "deleteReviewComment", "markReviewCommentsSent", "reopenReviewComment", "sendAgentMessageNow"]) {
			reviewApi()[name] = vi.fn().mockResolvedValue({ spilledPath: null });
		}
	});

	function renderCommentable(task?: { id: string; review?: unknown[] }) {
		render(
			<I18nProvider>
				<TaskImageViewer images={IMAGES} initialIndex={0} onClose={vi.fn()} taskId="t1" projectId="p1" task={task as never} />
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

	it("hides the toggle without a project", async () => {
		renderViewer();
		await screen.findByTestId("viewer-main-image");
		expect(screen.queryByTestId("image-viewer-comment")).not.toBeInTheDocument();
	});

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

	it("annotates out of the box: the tools sit in a strip above the stage, and the picture takes a marker at once", async () => {
		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		const bar = screen.getByTestId("annotate-bar");
		expect(bar).toHaveAttribute("data-annotate", "on");
		expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
		// The tools and the comments toggle live in the strip, never over the picture.
		expect(bar).toContainElement(screen.getByTestId("marker-tools"));
		expect(bar).toContainElement(screen.getByTestId("image-viewer-comment"));
		expect(screen.getByTestId("review-markers").parentElement).not.toContainElement(screen.getByTestId("marker-tools"));
		expect(screen.getByTestId("annotate-stage-ring")).toBeInTheDocument();
		expect(screen.getByTestId("annotate-hint")).toHaveTextContent("Click the picture to drop a numbered point");
		expect(screen.getByTestId("image-viewer-comment")).toHaveAttribute("aria-pressed", "false");
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		expect(markerNumbers()).toEqual([1]);
		expect(screen.getByTestId("image-review-composer")).toHaveTextContent("one.png · 1 marker");
	});

	it("leaves a one-finger swipe to scrolling and drops a point on a tap, so a tall picture still scrolls on touch", async () => {
		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		const layer = markerLayer();
		expect(layer.style.touchAction).toBe("pan-x pan-y");
		// A swipe the browser took for a scroll: no marker, whether it ends in a cancel or a far pointerup.
		fireEvent.pointerDown(layer, { button: 0, clientX: 100, clientY: 200, pointerId: 7, pointerType: "touch" });
		fireEvent.pointerCancel(layer, { pointerId: 7, pointerType: "touch" });
		fireEvent.pointerDown(layer, { button: 0, clientX: 100, clientY: 200, pointerId: 8, pointerType: "touch" });
		fireEvent.pointerUp(layer, { clientX: 100, clientY: 80, pointerId: 8, pointerType: "touch" });
		expect(markerNumbers()).toEqual([]);
		// A tap marks where the finger first landed.
		fireEvent.pointerDown(layer, { button: 0, clientX: 100, clientY: 60, pointerId: 9, pointerType: "touch" });
		expect(markerNumbers()).toEqual([]);
		fireEvent.pointerUp(layer, { clientX: 102, clientY: 61, pointerId: 9, pointerType: "touch" });
		expect(markerNumbers()).toEqual([1]);
		// A drag tool is picked on purpose and takes the finger for drawing.
		fireEvent.keyDown(window, { key: "b", code: "KeyB" });
		expect(markerLayer().style.touchAction).toBe("none");
	});

	it("remembers switching annotating off, which frees the picture, and M switches it back on", async () => {
		const user = userEvent.setup();
		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		await user.click(screen.getByTestId("annotate-toggle"));
		expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "false");
		expect(screen.getByTestId("annotate-bar")).toHaveAttribute("data-annotate", "off");
		expect(screen.queryByTestId("review-markers")).toBeNull();
		expect(screen.queryByTestId("annotate-stage-ring")).toBeNull();
		expect(screen.getByTestId("marker-tool-point")).toHaveAttribute("aria-pressed", "false");
		expect(screen.getByTestId("annotate-hint")).toHaveTextContent("Switch on to mark the picture");
		expect(localStorage.getItem("dev3-media-annotate")).toBe("off");
		cleanup();

		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "false");
		fireEvent.keyDown(window, { key: "m", code: "KeyM" });
		expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
		expect(screen.getByTestId("review-markers")).toHaveAttribute("data-placing", "true");
		expect(localStorage.getItem("dev3-media-annotate")).toBeNull();
		// A tool key while off switches annotating on with that tool.
		fireEvent.keyDown(window, { key: "m", code: "KeyM" });
		fireEvent.keyDown(window, { key: "e", code: "KeyE" });
		expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
		expect(screen.getByTestId("marker-tool-ellipse")).toHaveAttribute("aria-pressed", "true");
	});

	it("draws an ellipse with E, a circle with Shift, and stores both with the comment", async () => {
		(mockedApi.request.uploadImageBase64 as ReturnType<typeof vi.fn>).mockResolvedValue({ path: "/up/one-markers.png" });
		const user = userEvent.setup();
		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		fireEvent.keyDown(window, { key: "e", code: "KeyE" });
		expect(screen.getByTestId("annotate-hint")).toHaveTextContent("Drag on the picture to circle something");
		drag(markerLayer(), [100, 60], [300, 120]);
		const layer = markerLayer();
		fireEvent.pointerDown(layer, { button: 0, clientX: 40, clientY: 150, pointerId: 1, shiftKey: true });
		fireEvent.pointerMove(layer, { clientX: 100, clientY: 270, pointerId: 1, shiftKey: true });
		fireEvent.pointerUp(layer, { clientX: 100, clientY: 270, pointerId: 1, shiftKey: true });
		expect(screen.getAllByTestId("review-marker").map((el) => el.dataset.kind)).toEqual(["ellipse", "ellipse"]);
		expect(screen.getByRole("button", { name: "Ellipse 1" })).toBeInTheDocument();
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#1 and #2 are off");
		await user.click(screen.getByRole("button", { name: "Add comment" }));
		await waitFor(() => expect(reviewApi().addReviewComment).toHaveBeenCalled());
		const { comment } = reviewApi().addReviewComment.mock.calls[0][0] as { comment: ReviewComment };
		expect((comment.anchor as { points: unknown[] }).points).toEqual([
			{ n: 1, kind: "ellipse", x: 0.5, y: 0.3, w: 0.5, h: 0.2 },
			// 60 × 120 px of travel, Shift held: a 120 px circle.
			{ n: 2, kind: "ellipse", x: 0.25, y: 0.7, w: 0.3, h: 0.4 },
		]);
	});

	it("draws a free-hand outline with D at the chosen width, undoes the last marker, and stores the stroke", async () => {
		(mockedApi.request.uploadImageBase64 as ReturnType<typeof vi.fn>).mockResolvedValue({ path: "/up/one-markers.png" });
		const user = userEvent.setup();
		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		// The width picker belongs to the free-hand tool only.
		expect(screen.queryByTestId("stroke-widths")).toBeNull();
		expect(screen.queryByTestId("marker-undo")).toBeNull();
		fireEvent.keyDown(window, { key: "d", code: "KeyD" });
		expect(screen.getByTestId("marker-tool-freehand")).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByTestId("annotate-hint")).toHaveTextContent("Draw around it by hand");
		expect(screen.getByTestId("stroke-width-medium")).toHaveAttribute("aria-checked", "true");
		expect(markerLayer().style.touchAction).toBe("none");
		// ] picks a thicker line and is remembered.
		fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
		expect(screen.getByTestId("stroke-width-thick")).toHaveAttribute("aria-checked", "true");
		expect(localStorage.getItem("dev3-media-stroke-width")).toBe("thick");
		const layer = markerLayer();
		fireEvent.pointerDown(layer, { button: 0, clientX: 100, clientY: 60, pointerId: 1, pointerType: "pen" });
		for (const [x, y] of [[140, 40], [200, 40], [240, 80], [200, 120], [120, 120], [100, 70]]) fireEvent.pointerMove(layer, { clientX: x, clientY: y, pointerId: 1, pointerType: "pen" });
		// A second finger landing mid-stroke does not bend it.
		fireEvent.pointerMove(layer, { clientX: 390, clientY: 290, pointerId: 2, pointerType: "touch" });
		expect(screen.getByTestId("freehand-live")).toBeInTheDocument();
		expect(screen.getByTestId("freehand-live").querySelectorAll("path")[1]).toHaveAttribute("stroke", "#facc15");
		fireEvent.pointerUp(layer, { clientX: 100, clientY: 70, pointerId: 1, pointerType: "pen" });
		expect(screen.queryByTestId("freehand-live")).toBeNull();
		expect(screen.getAllByTestId("review-marker").map((el) => el.dataset.kind)).toEqual(["freehand"]);
		expect(screen.getByRole("button", { name: "Outline 1" })).toBeInTheDocument();
		// Its number sits inside the loop (x 100–240, y 40–120), not on the stroke's start at (100, 60).
		const badge = screen.getByTestId("review-marker-badge");
		expect(parseFloat(badge.style.left)).toBeGreaterThan(150);
		expect(parseFloat(badge.style.left)).toBeLessThan(190);
		expect(parseFloat(badge.style.top)).toBeGreaterThan(65);
		expect(parseFloat(badge.style.top)).toBeLessThan(95);
		// A second stroke is drawn, live and kept, in the next colour; undo (button or Ctrl+Z) takes back the newest one.
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 300, clientY: 200, pointerId: 1 });
		fireEvent.pointerMove(markerLayer(), { clientX: 360, clientY: 260, pointerId: 1 });
		expect(screen.getByTestId("freehand-live").querySelectorAll("path")[1]).toHaveAttribute("stroke", "#1cd5ed");
		fireEvent.pointerUp(markerLayer(), { clientX: 360, clientY: 260, pointerId: 1 });
		expect(markerNumbers()).toEqual([1, 2]);
		const shapeColors = () => Array.from(document.querySelectorAll<SVGGElement>('[data-marker-shape="freehand"]')).map((g) => g.dataset.color);
		expect(shapeColors()).toEqual(["yellow", "cyan"]);
		fireEvent.keyDown(window, { key: "z", code: "KeyZ", ctrlKey: true });
		expect(markerNumbers()).toEqual([1]);
		expect(shapeColors()).toEqual(["yellow"]);
		await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#1 is clipped");
		await user.click(screen.getByRole("button", { name: "Add comment" }));
		await waitFor(() => expect(reviewApi().addReviewComment).toHaveBeenCalled());
		const { comment } = reviewApi().addReviewComment.mock.calls[0][0] as { comment: ReviewComment };
		const [stroke] = (comment.anchor as { points: ReviewMarker[] }).points;
		expect(stroke).toMatchObject({ n: 1, kind: "freehand", x: 0.425, y: 0.2667, w: 0.35, h: 0.2667, sw: 0.008, color: "yellow" });
		expect(stroke.path?.slice(0, 2)).toEqual([0.25, 0.2]);
		expect((comment.anchor as { x: number; w: number }).x).toBeCloseTo(0.23, 4);
	});

	it("offers undo in the strip while the draft has markers", async () => {
		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 60 });
		expect(markerNumbers()).toEqual([1, 2]);
		fireEvent.click(screen.getByTestId("marker-undo"));
		expect(markerNumbers()).toEqual([1]);
		fireEvent.click(screen.getByTestId("marker-undo"));
		expect(markerNumbers()).toEqual([]);
		expect(screen.queryByTestId("marker-undo")).toBeNull();
		// Picking a width from the strip also picks the free-hand tool.
		fireEvent.keyDown(window, { key: "d", code: "KeyD" });
		fireEvent.click(screen.getByTestId("stroke-width-thin"));
		expect(screen.getByTestId("stroke-width-thin")).toHaveAttribute("aria-checked", "true");
		fireEvent.keyDown(window, { key: "[", code: "BracketLeft" });
		expect(screen.getByTestId("stroke-width-thin")).toHaveAttribute("aria-checked", "true");
	});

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
		const { text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text).toContain('<image src="/wt/shared-images/a.png" region="x 8%–77%, y 8%–85%" still="/up/one-markers.png">');
		expect(text).toContain('<point n="1" x="25%" y="20%"/>\n<box n="2" left="50%" top="10%" width="25%" height="30%"/>\n<arrow n="3" from="10%,83.3%" to="30%,66.7%"/>\n</image>');
	});

	it("removes a marker with Delete or its ×, keeps the other numbers, and Escape only deselects", async () => {
		const user = await openMarking();
		for (const x of [40, 120, 200, 280]) fireEvent.pointerDown(markerLayer(), { button: 0, clientX: x, clientY: 60 });
		expect(markerNumbers()).toEqual([1, 2, 3, 4]);
		await user.click(screen.getByRole("button", { name: "Point 2" }));
		fireEvent.keyDown(screen.getByRole("button", { name: "Point 2" }), { key: "Delete" });
		await user.click(screen.getByRole("button", { name: "Point 4" }));
		await user.click(screen.getByRole("button", { name: "Remove marker 4" }));
		expect(markerNumbers()).toEqual([1, 3]);
		// "#3" in the text keeps meaning the same marker; the gap is refilled first.
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 300, clientY: 200 });
		expect(markerNumbers()).toEqual([1, 3, 2]);
		await user.click(screen.getByRole("button", { name: "Point 3" }));
		expect(screen.getByTestId("review-marker-remove")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByTestId("review-marker-remove")).toBeNull();
		expect(screen.getByTestId("image-review")).toBeInTheDocument();
		expect(markerNumbers()).toEqual([1, 3, 2]);
	});

	it("picks a tool with its key, treats a click with the box tool as a point, and opens the comment on the first marker", async () => {
		renderCommentable({ id: "t1" });
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		fireEvent.keyDown(window, { key: "b", code: "KeyB" });
		expect(screen.getByTestId("image-viewer-comment")).toHaveAttribute("aria-pressed", "false");
		expect(screen.getByTestId("marker-tool-box")).toHaveAttribute("aria-pressed", "true");
		drag(markerLayer(), [200, 150], [202, 151]);
		expect(screen.getAllByTestId("review-marker").map((el) => el.dataset.kind)).toEqual(["point"]);
		expect(screen.getByTestId("image-viewer-comment")).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByTestId("image-review-composer")).toHaveTextContent("one.png · 1 marker");
	});

	it("keeps the spot just marked on a scrolled tall picture under the pointer when the first marker opens the aside", async () => {
		renderCommentable({ id: "t1" });
		const img = (await screen.findByTestId("viewer-main-image")) as HTMLImageElement;
		Object.defineProperty(img, "naturalWidth", { value: 400, configurable: true });
		Object.defineProperty(img, "naturalHeight", { value: 1600, configurable: true });
		const stage = img.parentElement as HTMLElement;
		stage.getBoundingClientRect = RECT(800, 600);
		// Fit-width: the picture fills the stage's width, so the aside narrows it from 800 to 600 px.
		const pictureRect = () => {
			const width = document.querySelector('[data-testid="image-review"]') ? 600 : 800;
			const top = 10 - stage.scrollTop;
			return { left: 0, top, width, height: width * 4, right: width, bottom: top + width * 4, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
		};
		img.getBoundingClientRect = pictureRect;
		fireEvent.load(img);
		stage.scrollTop = 1000;
		const layer = screen.getByTestId("review-markers");
		layer.getBoundingClientRect = pictureRect;
		layer.setPointerCapture = () => {};
		drag(layer, [300, 450], [300, 450]);
		expect(screen.getByTestId("image-review")).toBeInTheDocument();
		// Marked at (450 + 990) / 3200 = 45% down the picture; after the rescale that spot sits at 10 - scrollTop + 0.45 × 2400.
		expect(stage.scrollTop).toBeCloseTo(640, 0);
		expect(10 - stage.scrollTop + 0.45 * 2400).toBeCloseTo(450, 0);
	});

	it("hands focus back to the stage after a marker, so the next tool key switches tools instead of typing", async () => {
		const user = await openMarking();
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		const box = await screen.findByPlaceholderText("Leave a comment on this line...");
		await user.keyboard("b");
		expect(screen.getByTestId("marker-tool-box")).toHaveAttribute("aria-pressed", "true");
		drag(markerLayer(), [200, 30], [300, 120]);
		await user.keyboard("a");
		expect(screen.getByTestId("marker-tool-arrow")).toHaveAttribute("aria-pressed", "true");
		drag(markerLayer(), [40, 250], [120, 200]);
		expect(screen.getAllByTestId("review-marker").map((el) => el.dataset.kind)).toEqual(["point", "box", "arrow"]);
		expect(box).toHaveValue("");
		// Clicking into the text field still types every letter, tool keys included.
		await user.click(box);
		await user.keyboard("#2 bad");
		expect(box).toHaveValue("#2 bad");
		expect(screen.getByTestId("marker-tool-arrow")).toHaveAttribute("aria-pressed", "true");
	});

	it("cancels an empty draft when its last marker is removed, with focus on the stage", async () => {
		const user = await openMarking();
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		await user.click(screen.getByRole("button", { name: "Point 1" }));
		await user.keyboard("{Delete}");
		expect(markerNumbers()).toEqual([]);
		expect(screen.queryByTestId("image-review-composer")).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole("dialog"));
		await user.keyboard("b");
		expect(screen.getByTestId("marker-tool-box")).toHaveAttribute("aria-pressed", "true");
		// The next marker opens a fresh draft numbered from 1.
		drag(markerLayer(), [200, 30], [300, 120]);
		expect(markerNumbers()).toEqual([1]);
		expect(screen.getByTestId("image-review-composer")).toHaveTextContent("one.png · 1 marker");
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

	it("treats a whitespace-only text as empty when the last marker goes", async () => {
		const user = await openMarking();
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		await user.type(await screen.findByPlaceholderText("Leave a comment on this line..."), "   ");
		await user.click(screen.getByRole("button", { name: "Point 1" }));
		await user.click(screen.getByRole("button", { name: "Remove marker 1" }));
		expect(screen.queryByTestId("image-review-composer")).toBeNull();
	});

	it("keeps an empty draft while another marker remains", async () => {
		const user = await openMarking();
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
		drag(markerLayer(), [200, 30], [300, 120]);
		await user.keyboard("b");
		await user.click(screen.getByRole("button", { name: "Point 1" }));
		await user.click(screen.getByRole("button", { name: "Remove marker 1" }));
		expect(markerNumbers()).toEqual([2]);
		expect(screen.getByTestId("image-review-composer")).toHaveTextContent("one.png · 1 marker");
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

	it("still draws a plain region comment from an older build, and its number is the only click target in comment mode", async () => {
		const user = userEvent.setup();
		renderCommentable({
			id: "t1",
			review: [{ id: "r1", body: "old", createdAt: "2026-09-16T00:00:00.000Z", resolvedAt: "2026-09-16T01:00:00.000Z", anchor: { kind: "image-region", imageId: "a", name: "one.png", path: "/wt/shared-images/a.png", caption: null, x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }],
		});
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		await waitFor(() => expect(screen.getByTestId("image-review-region")).toHaveAttribute("data-resolved", "true"));
		expect(screen.getByTestId("image-review-region")).toHaveStyle({ left: "10%", top: "10%", width: "20%", height: "20%" });

		await user.click(screen.getByTestId("image-viewer-comment"));
		expect(screen.getByTestId("image-review-thread")).toHaveTextContent("x 10%–30%, y 10%–30%");
		// Only its number reopens it: a click inside the old region places a marker instead.
		await user.click(screen.getByRole("button", { name: "Comment 1/1" }));
		fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 80, clientY: 60 });
		expect(markerNumbers()).toEqual([1]);
		// While the new comment is marked, the old region steps aside so numbers never mix.
		expect(screen.queryByTestId("image-review-region")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.getByTestId("image-review-region")).toBeInTheDocument();
	});

	const savedMarkers = () => screen.queryAllByTestId("review-marker-saved").map((el) => ({ kind: el.dataset.kind, n: el.textContent }));

	it("opens a stored marker comment as its numbered markers, not their bounding box, and its numbers open it", async () => {
		const user = userEvent.setup();
		const points = [{ n: 1, x: 0.27, y: 0.27 }, { n: 2, x: 0.52, y: 0.56 }, { n: 3, x: 0.76, y: 0.38 }];
		renderCommentable({
			id: "t1",
			review: [{ id: "m1", body: "#1 #2 #3", createdAt: "2026-12-07T00:00:00.000Z", anchor: { kind: "image-region", imageId: "a", name: "one.png", path: "/wt/shared-images/a.png", caption: null, x: 0.27, y: 0.27, w: 0.49, h: 0.29, points } }],
		});
		await screen.findByTestId("viewer-main-image");
		stubLayout();
		await waitFor(() => expect(savedMarkers()).toEqual([{ kind: "point", n: "1" }, { kind: "point", n: "2" }, { kind: "point", n: "3" }]));
		expect(screen.queryByTestId("image-review-region")).toBeNull();

		await user.click(screen.getAllByRole("button", { name: "Comment 1/1" })[1]);
		expect(screen.getByTestId("image-viewer-comment")).toHaveAttribute("aria-pressed", "true");
		expect(screen.getAllByRole("button", { name: "Comment 1/1" }).map((el) => el.getAttribute("aria-pressed"))).toEqual(["true", "true", "true"]);
		expect(screen.getByTestId("image-review-thread")).toHaveTextContent("#1 #2 #3");
	});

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

	it("plays the clip in the same stage with its own transport and no autoplay", async () => {
		renderMixed(1, { taskId: "t1", projectId: "p1" });
		const video = (await screen.findByTestId("viewer-main-video")) as HTMLVideoElement;
		// Streamed by URL: no base64 read and no blob copy of the clip.
		expect(video).toHaveAttribute("src", STREAM_URL);
		expect(mockedApi.request.getSharedMediaUrl).toHaveBeenCalledWith({ path: "/wt/shared-images/v.mp4" });
		expect(mockedApi.request.readImageBase64).not.toHaveBeenCalledWith({ path: "/wt/shared-images/v.mp4" });
		expect(createObjectURL).not.toHaveBeenCalled();
		// The viewer's own transport replaces the native controls: only it can draw comment markers.
		expect(video.controls).toBe(false);
		expect(screen.getByTestId("video-review-bar")).toBeInTheDocument();
		expect(video.autoplay).toBe(false);
		expect(video).toHaveAttribute("preload", "metadata");
		expect(screen.queryByTestId("viewer-main-image")).toBeNull();
		// A video takes comments pinned to a moment instead of a region.
		expect(screen.getByTestId("image-viewer-comment")).toHaveAccessibleName("Comments");
		expect(screen.getByRole("dialog", { name: "Shared media" })).toBeInTheDocument();
		expect(screen.getByText("2 / 3")).toBeInTheDocument();
	});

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

	it("shows a removed clip as a tombstone with no delete or download", async () => {
		const removed = [MIXED[0], { ...MIXED[1], removedAt: 1_780_000_000_000 }, MIXED[2]];
		render(
			<I18nProvider>
				<TaskImageViewer images={removed} initialIndex={1} onClose={vi.fn()} taskId="t1" projectId="p1" />
			</I18nProvider>,
		);
		expect(await screen.findByTestId("viewer-media-removed")).toHaveTextContent("Removed to free space");
		expect(screen.getByTestId("image-viewer-download")).toBeDisabled();
		expect(screen.getByTestId("image-viewer-copy-path")).toBeDisabled();
		expect(screen.getByTestId("image-viewer-open")).toBeDisabled();
		expect(screen.getAllByTestId("viewer-thumb-removed")).toHaveLength(1);
		fireEvent.contextMenu(screen.getByTestId("viewer-media-removed"));
		expect(screen.queryByTestId("image-save-menu-delete")).toBeNull();
	});

	it("offers the older-clips sweep in the menu of an open task's viewer and tombstones what it deleted", async () => {
		const MB = 1024 * 1024;
		const big = [vid("old", "old.mp4"), vid("mid", "mid.mp4"), vid("new", "new.mp4")].map((item, i) => ({ ...item, bytes: 20 * MB, createdAt: i + 1 }));
		const previewMock = mockedApi.request.previewSharedMediaDelete as ReturnType<typeof vi.fn>;
		const deleteMock = mockedApi.request.deleteSharedMedia as ReturnType<typeof vi.fn>;
		previewMock.mockReset();
		deleteMock.mockReset();
		confirmMock.confirm.mockClear();
		previewMock.mockResolvedValue({ count: 2, bytes: 40 * MB, freeableBytes: 20 * MB, failed: [], skipped: [] });
		deleteMock.mockResolvedValue({
			task: { id: "t1", sharedVideos: big.map((item) => (item.id === "new" ? item : { ...item, removedAt: 9 })) },
			summary: { count: 2, bytes: 40 * MB, freeableBytes: 20 * MB, failed: [], skipped: [] },
		});
		render(
			<I18nProvider>
				<TaskImageViewer images={big} initialIndex={2} onClose={vi.fn()} taskId="t1" projectId="p1" />
			</I18nProvider>,
		);
		await waitFor(() => expect(previewMock).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", mediaIds: ["old", "mid"], skipRefused: true }));
		fireEvent.contextMenu(await screen.findByTestId("viewer-main-video"));
		const sweep = await screen.findByTestId("image-save-menu-delete-older");
		expect(sweep).toHaveTextContent("Free 20 MB · delete older clips");
		await userEvent.click(sweep);
		await waitFor(() => expect(screen.getAllByTestId("viewer-thumb-removed")).toHaveLength(2));
		expect(deleteMock).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", mediaIds: ["old", "mid"], skipRefused: true });
		fireEvent.contextMenu(screen.getByTestId("viewer-main-video"));
		expect(screen.queryByTestId("image-save-menu-delete-older")).toBeNull();
	});

	it("shows the older-clips sweep as a rail button that confirms, deletes and then disappears", async () => {
		const MB = 1024 * 1024;
		const big = [vid("old", "old.mp4"), vid("mid", "mid.mp4"), vid("new", "new.mp4")].map((item, i) => ({ ...item, bytes: 20 * MB, createdAt: i + 1 }));
		const previewMock = mockedApi.request.previewSharedMediaDelete as ReturnType<typeof vi.fn>;
		const deleteMock = mockedApi.request.deleteSharedMedia as ReturnType<typeof vi.fn>;
		previewMock.mockReset();
		deleteMock.mockReset();
		confirmMock.confirm.mockClear();
		previewMock.mockResolvedValue({ count: 2, bytes: 40 * MB, freeableBytes: 20 * MB, failed: [], skipped: [] });
		deleteMock.mockResolvedValue({
			task: { id: "t1", sharedVideos: big.map((item) => (item.id === "new" ? item : { ...item, removedAt: 9 })) },
			summary: { count: 2, bytes: 40 * MB, freeableBytes: 20 * MB, failed: [], skipped: [] },
		});
		render(
			<I18nProvider>
				<TaskImageViewer images={big} initialIndex={2} onClose={vi.fn()} taskId="t1" projectId="p1" />
			</I18nProvider>,
		);
		const button = await screen.findByTestId("image-viewer-delete-older");
		await waitFor(() => expect(button).toHaveTextContent("Free 20 MB · delete older clips"));
		await userEvent.click(button);
		expect(confirmMock.confirm).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(screen.getAllByTestId("viewer-thumb-removed")).toHaveLength(2));
		expect(deleteMock).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", mediaIds: ["old", "mid"], skipRefused: true });
		expect(screen.queryByTestId("image-viewer-delete-older")).toBeNull();
	});

	it("shows no rail sweep when there are no older large clips", async () => {
		renderMixed(1, { taskId: "t1", projectId: "p1" });
		await screen.findByTestId("viewer-main-video");
		expect(screen.queryByTestId("image-viewer-delete-older")).toBeNull();
	});

	it("pins the clip from its right-click menu and shows it as kept, then unpins it", async () => {
		const pinMock = mockedApi.request.setSharedMediaPinned as ReturnType<typeof vi.fn>;
		pinMock.mockReset();
		pinMock.mockImplementation(async ({ pinned }: { pinned: boolean }) => ({
			id: "t1",
			sharedVideos: [{ ...MIXED[1], ...(pinned ? { pinnedAt: 1_780_000_000_000 } : {}) }],
		}));
		renderMixed(1, { taskId: "t1", projectId: "p1" });
		expect(screen.queryByTestId("image-viewer-kept")).toBeNull();
		fireEvent.contextMenu(await screen.findByTestId("viewer-main-video"));
		const pin = screen.getByTestId("image-save-menu-pin");
		expect(pin).toHaveAttribute("aria-checked", "false");
		expect(screen.queryByTestId("image-save-menu-pin-check")).toBeNull();
		await userEvent.click(pin);
		expect(pinMock).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", mediaId: "v", pinned: true });
		expect(await screen.findByTestId("image-viewer-kept")).toBeInTheDocument();

		fireEvent.contextMenu(screen.getByTestId("viewer-main-video"));
		expect(screen.getByTestId("image-save-menu-pin")).toHaveAttribute("aria-checked", "true");
		expect(screen.getByTestId("image-save-menu-pin-check")).toBeInTheDocument();
		await userEvent.click(screen.getByTestId("image-save-menu-pin"));
		expect(pinMock).toHaveBeenLastCalledWith({ projectId: "p1", taskId: "t1", mediaId: "v", pinned: false });
		await waitFor(() => expect(screen.queryByTestId("image-viewer-kept")).toBeNull());
	});

	it("offers no pin on a removed clip", async () => {
		const removed = [MIXED[0], { ...MIXED[1], removedAt: 1, pinnedAt: 1 }, MIXED[2]];
		render(
			<I18nProvider>
				<TaskImageViewer images={removed} initialIndex={1} onClose={vi.fn()} taskId="t1" projectId="p1" />
			</I18nProvider>,
		);
		fireEvent.contextMenu(await screen.findByTestId("viewer-media-removed"));
		expect(screen.queryByTestId("image-save-menu-pin")).toBeNull();
		expect(screen.queryByTestId("image-viewer-kept")).toBeNull();
	});

	it("offers no delete item without a task to delete it from", async () => {
		renderMixed(1);
		fireEvent.contextMenu(await screen.findByTestId("viewer-main-video"));
		expect(screen.getByTestId("image-save-menu")).toBeInTheDocument();
		expect(screen.queryByTestId("image-save-menu-delete")).toBeNull();
	});

	it("asks for a clip's stream URL only when it is on stage, never reading its bytes", async () => {
		renderMixed(2);
		await waitFor(() => {
			expect(mockedApi.request.readImageBase64).toHaveBeenCalledWith({ path: "/wt/shared-images/a.png" });
			expect(mockedApi.request.readImageBase64).toHaveBeenCalledWith({ path: "/wt/shared-images/c.png" });
		});
		expect(mockedApi.request.getSharedMediaUrl).not.toHaveBeenCalled();
		expect(screen.getByTestId("viewer-thumb-video")).toBeInTheDocument();

		await userEvent.click(screen.getByRole("button", { name: "demo.mp4" }));
		await screen.findByTestId("viewer-main-video");
		expect(mockedApi.request.getSharedMediaUrl).toHaveBeenCalledWith({ path: "/wt/shared-images/v.mp4" });
		expect(mockedApi.request.readImageBase64).not.toHaveBeenCalledWith({ path: "/wt/shared-images/v.mp4" });
	});

	it("seeks a paused clip off zero on metadata so WebKit paints its first frame instead of black", async () => {
		renderMixed(1);
		const video = (await screen.findByTestId("viewer-main-video")) as HTMLVideoElement;
		let time = 0;
		Object.defineProperty(video, "videoWidth", { configurable: true, get: () => 1280 });
		Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; } });
		fireEvent.loadedMetadata(video);
		expect(video.currentTime).toBe(FIRST_FRAME_TIME);
	});

	it("switches back to a picture when stepping off the clip", async () => {
		renderMixed(1);
		await screen.findByTestId("viewer-main-video");
		await userEvent.click(screen.getByRole("button", { name: "Next image" }));
		await waitFor(() => expect(screen.getByTestId("viewer-main-image")).toHaveAttribute("alt", "three.png"));
		expect(screen.queryByTestId("viewer-main-video")).toBeNull();
	});

	it("leaves arrow keys to a focused player instead of changing the item", async () => {
		renderMixed(1);
		const video = await screen.findByTestId("viewer-main-video");
		fireEvent.keyDown(video, { key: "ArrowRight" });
		expect(screen.getByText("2 / 3")).toBeInTheDocument();
	});

	it("toggles play and pause with Space", async () => {
		renderMixed(1);
		const video = (await screen.findByTestId("viewer-main-video")) as HTMLVideoElement;
		const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
		fireEvent.keyDown(window, { key: " " });
		expect(play).toHaveBeenCalledTimes(1);
	});

	it("shows the load error when the host refuses to stream the clip", async () => {
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockResolvedValue(null);
		renderMixed(1);
		expect(await screen.findByTestId("viewer-media-error")).toBeInTheDocument();
		expect(screen.queryByTestId("viewer-main-video")).toBeNull();
	});

	it("explains an undecodable clip instead of showing a blank player", async () => {
		renderMixed(1);
		const video = await screen.findByTestId("viewer-main-video");
		fireEvent.error(video);
		expect(await screen.findByTestId("viewer-media-error")).toHaveTextContent(/doesn't support its format or codec/);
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

	it("re-mints a URL that died under a paused seek and resumes on the frame it was seeking to", async () => {
		renderMixed(1);
		const video = (await screen.findByTestId("viewer-main-video")) as HTMLVideoElement;
		let time = 0;
		Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; } });
		Object.defineProperty(video, "duration", { configurable: true, get: () => 10 });
		// A dead URL: WebKit finishes the seek but never presents its frame.
		Object.assign(video, { requestVideoFrameCallback: vi.fn(() => 1), cancelVideoFrameCallback: vi.fn() });
		const FRESH = "http://127.0.0.1:4242/shared-media/fresh";
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockResolvedValue({ url: FRESH, path: "/shared-media/fresh" });
		vi.useFakeTimers();
		try {
			time = 4.25;
			fireEvent(video, new Event("seeking"));
			fireEvent(video, new Event("seeked"));
			await act(async () => { vi.advanceTimersByTime(2000); });
		} finally {
			vi.useRealTimers();
		}
		await waitFor(() => expect(video).toHaveAttribute("src", FRESH));
		time = 0;
		fireEvent.loadedMetadata(video);
		expect(video.currentTime).toBe(4.25);
	});

	it("keeps a live URL when a seek merely looks slow", async () => {
		renderMixed(1);
		const video = (await screen.findByTestId("viewer-main-video")) as HTMLVideoElement;
		Object.assign(video, { requestVideoFrameCallback: vi.fn(() => 1), cancelVideoFrameCallback: vi.fn() });
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockClear();
		vi.useFakeTimers();
		try {
			fireEvent(video, new Event("seeking"));
			fireEvent(video, new Event("seeked"));
			await act(async () => { vi.advanceTimersByTime(2000); });
		} finally {
			vi.useRealTimers();
		}
		await waitFor(() => expect(mockedApi.request.getSharedMediaUrl).toHaveBeenCalledTimes(1));
		expect(video).toHaveAttribute("src", STREAM_URL);
	});

	it("fetches the clip only on Download, saves it under its own name and frees the blob", async () => {
		const names: string[] = [];
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			names.push(this.download);
		});
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Blob([new Uint8Array(4)])));
		renderMixed(1);
		await screen.findByTestId("viewer-main-video");
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(screen.getByTestId("image-viewer-download")).toHaveAccessibleName("Download video");
		await userEvent.click(screen.getByTestId("image-viewer-download"));
		await waitFor(() => expect(names).toEqual(["demo.mp4"]));
		expect(fetchSpy).toHaveBeenCalledWith(STREAM_URL, { credentials: "same-origin" });
		await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:clip"));
		fetchSpy.mockRestore();
		click.mockRestore();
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

	it("changes speed from the menu and the shortcuts", async () => {
		const { video } = await renderClip();
		await userEvent.selectOptions(screen.getByTestId("video-speed"), "0.5");
		expect(video.playbackRate).toBe(0.5);
		fireEvent.keyDown(window, { key: ">", code: "Period", shiftKey: true });
		expect(video.playbackRate).toBe(0.75);
		fireEvent.keyDown(window, { key: "<", code: "Comma", shiftKey: true });
		fireEvent.keyDown(window, { key: "<", code: "Comma", shiftKey: true });
		expect(video.playbackRate).toBe(0.25);
		fireEvent.keyDown(window, { key: "<", code: "Comma", shiftKey: true });
		expect(video.playbackRate).toBe(0.25);
	});

	it("steps one frame at a time, paused, with the buttons and , .", async () => {
		const { video, pause, at } = await renderClip();
		at(1);
		fireEvent.keyDown(window, { key: ".", code: "Period" });
		expect(pause).toHaveBeenCalled();
		// No measured frame rate in happy-dom, so the 30 fps fallback: frame 31's middle.
		expect(video.currentTime).toBeCloseTo(31.5 / 30);
		fireEvent.keyDown(window, { key: ",", code: "Comma" });
		fireEvent.keyDown(window, { key: ",", code: "Comma" });
		expect(video.currentTime).toBeCloseTo(29.5 / 30);
		await userEvent.click(screen.getByTestId("video-frame-forward"));
		expect(video.currentTime).toBeCloseTo(30.5 / 30);
		// Still the same item: , and . never fall through to the rail.
		expect(screen.getByText("1 / 1")).toBeInTheDocument();
	});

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

	it("draws stored comments as markers in time order and seeks to one on click", async () => {
		const { video } = await renderClip([moment("m2", 90, "Late"), moment("m1", 12.5, "Early", { sentAt: "2026-11-24T01:00:00.000Z" })]);
		const markers = await screen.findAllByTestId("video-marker");
		expect(markers.map((m) => m.getAttribute("aria-label"))).toEqual(["Comment 1 at 0:12.500: Early", "Comment 2 at 1:30.000: Late"]);
		await userEvent.click(markers[1]);
		expect(video.currentTime).toBe(90);
		expect(markers[1]).toHaveAttribute("data-active", "true");
		expect(screen.getByTestId("video-review")).toBeInTheDocument();
	});

	it("sends every unsent moment to the agent as one message with timestamps", async () => {
		await renderClip([moment("m1", 12.5, "Early"), moment("m2", 90, "Late"), moment("m0", 1, "Done", { sentAt: "2026-11-24T01:00:00.000Z" })]);
		await userEvent.click(screen.getByTestId("image-viewer-comment"));
		await userEvent.click(screen.getByTestId("video-review-send-all"));
		await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { taskId, text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { taskId: string; text: string };
		expect(taskId).toBe("t1");
		expect(text).toContain('<video src="/wt/shared-media/v.mp4" time="0:12.500" seconds="12.5"/>');
		expect(text).toContain('<video src="/wt/shared-media/v.mp4" time="1:30.000" seconds="90"/>');
		expect(text).not.toContain("Done");
		await waitFor(() => expect(reviewApi().markReviewCommentsSent).toHaveBeenCalledWith(expect.objectContaining({ commentIds: ["m1", "m2"] })));
	});

	it("seeks with the arrows instead of leaving the clip and losing the position", async () => {
		const { video, at } = await renderClip();
		at(100);
		fireEvent.keyDown(window, { key: "ArrowRight" });
		expect(video.currentTime).toBe(105);
		fireEvent.keyDown(window, { key: "ArrowLeft" });
		fireEvent.keyDown(window, { key: "ArrowLeft" });
		expect(video.currentTime).toBe(95);
		expect(screen.getByTestId("viewer-main-video")).toBe(video);
	});

	it("keeps markers out of the slider so screen readers can reach them", async () => {
		await renderClip([moment("m1", 12.5, "Early")]);
		const marker = await screen.findByTestId("video-marker");
		expect(screen.getByTestId("video-scrubber").contains(marker)).toBe(false);
		expect(screen.getByRole("button", { name: "Comment 1 at 0:12.500: Early" })).toBe(marker);
	});

	function scrubberOf() {
		const scrubber = screen.getByTestId("video-scrubber");
		scrubber.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 28, right: 400, bottom: 28, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
		scrubber.setPointerCapture = () => {};
		return scrubber;
	}

	it("moves a paused picture with every drag step by precise seeks, never fastSeek's keyframe snap", async () => {
		const { video } = await renderClip();
		const fastSeek = vi.fn();
		Object.defineProperty(video, "fastSeek", { configurable: true, value: fastSeek });
		const scrubber = scrubberOf();
		expect(video.paused).toBe(true);
		fireEvent.pointerDown(scrubber, { clientX: 100, pointerId: 1 });
		expect(video.currentTime).toBe(30);
		fireEvent.pointerMove(scrubber, { clientX: 200, pointerId: 1 });
		expect(video.currentTime).toBe(60);
		fireEvent.pointerMove(scrubber, { clientX: 220, pointerId: 1 });
		expect(video.currentTime).toBe(66);
		fireEvent.pointerUp(scrubber, { clientX: 300, pointerId: 1 });
		expect(video.currentTime).toBe(90);
		expect(fastSeek).not.toHaveBeenCalled();
		fireEvent.keyDown(scrubber, { key: "PageDown" });
		expect(video.currentTime).toBe(30);
	});

	it("keeps one seek in flight while dragging and lands on the newest target", async () => {
		const { video } = await renderClip();
		let seeking = false;
		Object.defineProperty(video, "seeking", { configurable: true, get: () => seeking });
		const writes: number[] = [];
		let time = 0;
		Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; writes.push(v); seeking = true; } });
		const scrubber = scrubberOf();
		fireEvent.pointerDown(scrubber, { clientX: 40, pointerId: 1 });
		for (const x of [80, 120, 160, 200]) fireEvent.pointerMove(scrubber, { clientX: x, pointerId: 1 });
		expect(writes).toEqual([12]);
		seeking = false;
		fireEvent(video, new Event("seeked"));
		expect(writes).toEqual([12, 60]);
		fireEvent.pointerUp(scrubber, { clientX: 300, pointerId: 1 });
		seeking = false;
		fireEvent(video, new Event("seeked"));
		expect(writes).toEqual([12, 60, 90]);
		fireEvent(video, new Event("seeked"));
		expect(writes).toEqual([12, 60, 90]);
	});

	function seekingClip(video: HTMLVideoElement) {
		let seeking = false;
		let time = 0;
		const writes: number[] = [];
		Object.defineProperty(video, "seeking", { configurable: true, get: () => seeking });
		Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; writes.push(v); seeking = true; } });
		const land = () => { seeking = false; fireEvent(video, new Event("seeked")); };
		return { writes, land, started: () => fireEvent(video, new Event("seeking")) };
	}

	it("lets a jump right after release win over a drag target still waiting for its seek", async () => {
		const { video } = await renderClip();
		const clip = seekingClip(video);
		const scrubber = scrubberOf();
		fireEvent.pointerDown(scrubber, { clientX: 200, pointerId: 1 });
		clip.started();
		fireEvent.pointerUp(scrubber, { clientX: 40, pointerId: 1 });
		expect(clip.writes).toEqual([60]);
		// From where the drag let go (12 s), not from the seek still in flight (60 s).
		fireEvent.keyDown(window, { key: "l", code: "KeyL" });
		clip.started();
		expect(clip.writes).toEqual([60, 27]);
		clip.land();
		expect(clip.writes).toEqual([60, 27]);
		expect(video.currentTime).toBe(27);
	});

	it("keeps the thumb on the pointer while a seek is in flight, and on the release target until it is written", async () => {
		const { video } = await renderClip();
		const clip = seekingClip(video);
		const scrubber = scrubberOf();
		fireEvent.pointerDown(scrubber, { clientX: 40, pointerId: 1 });
		clip.started();
		fireEvent.pointerMove(scrubber, { clientX: 200, pointerId: 1 });
		expect(clip.writes).toEqual([12]);
		expect(scrubber).toHaveAttribute("aria-valuenow", "60");
		fireEvent.pointerUp(scrubber, { clientX: 300, pointerId: 1 });
		expect(scrubber).toHaveAttribute("aria-valuenow", "90");
		clip.land();
		clip.started();
		expect(clip.writes).toEqual([12, 90]);
		expect(scrubber).toHaveAttribute("aria-valuenow", "90");
	});

	it("clicks a marker right after release and stays on it", async () => {
		const { video } = await renderClip([moment("m1", 90, "Late")]);
		const clip = seekingClip(video);
		const scrubber = scrubberOf();
		fireEvent.pointerDown(scrubber, { clientX: 200, pointerId: 1 });
		clip.started();
		fireEvent.pointerUp(scrubber, { clientX: 40, pointerId: 1 });
		fireEvent.click(await screen.findByTestId("video-marker"));
		clip.started();
		clip.land();
		expect(clip.writes).toEqual([60, 90]);
	});

	it("types J and L into the comment composer instead of seeking", async () => {
		const user = userEvent.setup();
		const { video, at } = await renderClip();
		at(50);
		fireEvent.keyDown(window, { key: "c", code: "KeyC" });
		const box = await screen.findByPlaceholderText("Leave a comment on this line...");
		await user.type(box, "jjll");
		expect(box).toHaveValue("jjll");
		expect(video.currentTime).toBe(50);
	});

	it("jumps 15 seconds with the buttons and J / L, clamped to the clip, paused or playing", async () => {
		const { video, at } = await renderClip();
		at(50);
		await userEvent.click(screen.getByTestId("video-jump-forward"));
		expect(video.currentTime).toBe(65);
		await userEvent.click(screen.getByTestId("video-jump-back"));
		await userEvent.click(screen.getByTestId("video-jump-back"));
		expect(video.currentTime).toBe(35);
		at(7);
		fireEvent.keyDown(window, { key: "j", code: "KeyJ" });
		expect(video.currentTime).toBe(0);
		Object.defineProperty(video, "paused", { configurable: true, get: () => false });
		at(110);
		fireEvent.keyDown(window, { key: "l", code: "KeyL" });
		expect(video.currentTime).toBe(120);
		expect(video.paused).toBe(false);
		expect(screen.getByTestId("video-jump-back")).toHaveAccessibleName("Back 15 seconds");
		expect(screen.getByTestId("video-jump-forward")).toHaveAttribute("title", expect.stringContaining("Forward 15 seconds"));
	});

	describe("hold-to-repeat frame step", () => {
		afterEach(() => { vi.useRealTimers(); });

		it("steps once on press, repeats at half the frame rate after half a second, and stops on release", async () => {
			const { video, at } = await renderClip();
			at(1);
			vi.useFakeTimers();
			const button = screen.getByTestId("video-frame-forward");
			fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
			expect(video.currentTime).toBeCloseTo(31.5 / 30);
			vi.advanceTimersByTime(499);
			expect(video.currentTime).toBeCloseTo(31.5 / 30);
			vi.advanceTimersByTime(1);
			expect(video.currentTime).toBeCloseTo(32.5 / 30);
			// 30 fps fallback → 15 steps a second: 7 more by the one-second mark.
			vi.advanceTimersByTime(500);
			expect(video.currentTime).toBeCloseTo(39.5 / 30);
			fireEvent.pointerUp(button, { pointerId: 1 });
			vi.advanceTimersByTime(2000);
			expect(video.currentTime).toBeCloseTo(39.5 / 30);
		});

		it("lets go on pointer leave, pointer cancel and window blur, and a quick click is one step", async () => {
			const { video, at } = await renderClip();
			at(10);
			vi.useFakeTimers();
			const back = screen.getByTestId("video-frame-back");
			for (const letGo of [() => fireEvent.pointerLeave(back), () => fireEvent.pointerCancel(back), () => fireEvent.blur(window)]) {
				const before = video.currentTime;
				fireEvent.pointerDown(back, { button: 0, pointerId: 1 });
				vi.advanceTimersByTime(600);
				const held = video.currentTime;
				expect(held).toBeLessThan(before);
				letGo();
				vi.advanceTimersByTime(1000);
				expect(video.currentTime).toBe(held);
			}
			at(1);
			fireEvent.pointerDown(back, { button: 0, pointerId: 1 });
			fireEvent.pointerUp(back, { pointerId: 1 });
			fireEvent.click(back, { detail: 1 });
			vi.advanceTimersByTime(1000);
			expect(video.currentTime).toBeCloseTo(29.5 / 30);
			// Enter on the focused button: no pointer, one step.
			fireEvent.click(back, { detail: 0 });
			expect(video.currentTime).toBeCloseTo(28.5 / 30);
		});

		it("repeats a held , or . at its own rate, ignoring OS key repeat, until key up", async () => {
			const { video, at } = await renderClip();
			at(1);
			vi.useFakeTimers();
			fireEvent.keyDown(window, { key: ".", code: "Period" });
			for (let i = 0; i < 10; i++) fireEvent.keyDown(window, { key: ".", code: "Period", repeat: true });
			expect(video.currentTime).toBeCloseTo(31.5 / 30);
			vi.advanceTimersByTime(500);
			expect(video.currentTime).toBeCloseTo(32.5 / 30);
			fireEvent.keyUp(window, { key: "c", code: "KeyC" });
			vi.advanceTimersByTime(200);
			expect(video.currentTime).toBeCloseTo(35.5 / 30);
			fireEvent.keyUp(window, { key: ".", code: "Period" });
			vi.advanceTimersByTime(1000);
			expect(video.currentTime).toBeCloseTo(35.5 / 30);
		});

		it("clamps at the first and the last frame and stops repeating there", async () => {
			const { video, at } = await renderClip();
			const writes: number[] = [];
			let time = 0.01;
			Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; writes.push(v); } });
			vi.useFakeTimers();
			fireEvent.pointerDown(screen.getByTestId("video-frame-back"), { button: 0, pointerId: 1 });
			vi.advanceTimersByTime(2000);
			expect(writes).toEqual([]);
			fireEvent.pointerUp(screen.getByTestId("video-frame-back"), { pointerId: 1 });
			time = 119.9;
			fireEvent.pointerDown(screen.getByTestId("video-frame-forward"), { button: 0, pointerId: 1 });
			vi.advanceTimersByTime(5000);
			// 120 s at 30 fps: frame 3597 → 3598 → 3599, the last one, and no further.
			expect(writes).toHaveLength(2);
			expect(writes[1]).toBeCloseTo(3599.5 / 30);
			void at;
		});

		it("skips ahead instead of queueing when a seek is slower than the step", async () => {
			const { video } = await renderClip();
			let seeking = false;
			let time = 1;
			const writes: number[] = [];
			Object.defineProperty(video, "seeking", { configurable: true, get: () => seeking });
			Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; writes.push(v); seeking = true; } });
			vi.useFakeTimers();
			const button = screen.getByTestId("video-frame-forward");
			fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
			vi.advanceTimersByTime(500 + 3 * (1000 / 15));
			expect(writes).toHaveLength(1);
			seeking = false;
			fireEvent(video, new Event("seeked"));
			// The newest target, four frames on — never the three in between.
			expect(writes).toHaveLength(2);
			expect(writes[1]).toBeCloseTo(35.5 / 30);
			fireEvent.pointerUp(button, { pointerId: 1 });
		});

		it("follows the measured frame rate: a 60 fps clip repeats 30 times a second", async () => {
			const { rememberFrameRate } = await import("../../utils/video-playback");
			// Its own clip id: a remembered rate lives for the session.
			rememberFrameRate("v60", 60);
			const { video, at } = await renderClip([], { ...clip, id: "v60" });
			at(1);
			vi.useFakeTimers();
			fireEvent.pointerDown(screen.getByTestId("video-frame-forward"), { button: 0, pointerId: 1 });
			expect(video.currentTime).toBeCloseTo(61.5 / 60);
			vi.advanceTimersByTime(1000);
			// One at 500 ms, then one every 33.3 ms: 16 by the one-second mark.
			expect(video.currentTime).toBeCloseTo((61 + 16 + 0.5) / 60);
			fireEvent.pointerUp(screen.getByTestId("video-frame-forward"), { pointerId: 1 });
		});
	});

	it("lays the transport out around Play and goes to the start and the end", async () => {
		const { video, at } = await renderClip();
		const transport = screen.getByTestId("video-transport");
		expect(Array.from(transport.querySelectorAll("button")).map((b) => b.dataset.testid)).toEqual([
			"video-to-start", "video-jump-back", "video-frames-back", "video-frame-back", "video-play",
			"video-frame-forward", "video-frames-forward", "video-jump-forward", "video-to-end",
		]);
		at(60);
		await userEvent.click(screen.getByTestId("video-frames-forward"));
		expect(video.currentTime).toBeCloseTo(1805.5 / 30);
		await userEvent.click(screen.getByTestId("video-frames-back"));
		await userEvent.click(screen.getByTestId("video-frames-back"));
		expect(video.currentTime).toBeCloseTo(1795.5 / 30);
		await userEvent.click(screen.getByTestId("video-to-end"));
		expect(video.currentTime).toBe(120);
		fireEvent.keyDown(window, { key: "Home", code: "Home" });
		expect(video.currentTime).toBe(0);
		fireEvent.keyDown(window, { key: "End", code: "End" });
		expect(video.currentTime).toBe(120);
		expect(screen.getByText("1 / 1")).toBeInTheDocument();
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

		it("marks points 1-3 on a paused frame out of the box, keeps numbers when one is removed, and refills the lowest free number", async () => {
			const { at } = await renderClip();
			at(70.25);
			stageVideo(screen.getByTestId("viewer-main-video") as HTMLVideoElement);
			expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
			expect(screen.getByTestId("annotate-stage-ring")).toBeInTheDocument();
			const layer = markerLayer();
			fireEvent.pointerDown(layer, { button: 0, clientX: 200, clientY: 90 });
			expect(await screen.findByTestId("video-review-composer")).toBeInTheDocument();
			fireEvent.pointerDown(layer, { button: 0, clientX: 400, clientY: 225 });
			fireEvent.pointerDown(layer, { button: 0, clientX: 720, clientY: 405 });
			expect(markerNumbers()).toEqual([1, 2, 3]);
			expect(screen.getByTestId("video-review-composer")).toHaveTextContent("3 markers");
			// Clicks landing in one batch still get numbers of their own.
			act(() => {
				for (const x of [10, 20]) layer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: x, clientY: 10 }));
			});
			expect(markerNumbers()).toEqual([1, 2, 3, 4, 5]);
			fireEvent.keyDown(screen.getByRole("button", { name: "Point 5" }), { key: "Delete" });
			fireEvent.keyDown(screen.getByRole("button", { name: "Point 4" }), { key: "Backspace" });
			await userEvent.click(screen.getByRole("button", { name: "Point 2" }));
			await userEvent.click(screen.getByRole("button", { name: "Remove marker 2" }));
			expect(markerNumbers()).toEqual([1, 3]);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 100 });
			expect(markerNumbers()).toEqual([1, 3, 2]);
			await userEvent.click(screen.getByRole("button", { name: "Point 3" }));
			fireEvent.keyDown(screen.getByRole("button", { name: "Point 3" }), { key: "Delete" });
			expect(markerNumbers()).toEqual([1, 2]);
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
			expect(text).toContain('<video src="/wt/shared-media/v.mp4" time="1:10.250" seconds="70.25" still="/up/demo-70250ms-markers.png">');
			expect(text).toContain('<point n="1" x="25%" y="20%"/>\n<point n="2" x="50%" y="50%"/>\n<point n="3" x="90%" y="90%"/>');
			expect(text).toContain("<comment>#1 is cut off</comment>");
		});

		it("drags a box and an arrow on the frame with B and A, and hands both to the agent", async () => {
			const user = userEvent.setup();
			const { at } = await renderClip();
			at(70.25);
			stageVideo(screen.getByTestId("viewer-main-video") as HTMLVideoElement);
			fireEvent.keyDown(window, { key: "b", code: "KeyB" });
			expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
			expect(screen.getByTestId("marker-tool-box")).toHaveAttribute("aria-pressed", "true");
			const layer = markerLayer();
			layer.setPointerCapture = () => {};
			const drag = (from: [number, number], to: [number, number]) => {
				fireEvent.pointerDown(layer, { button: 0, clientX: from[0], clientY: from[1], pointerId: 1 });
				fireEvent.pointerMove(layer, { clientX: to[0], clientY: to[1], pointerId: 1 });
				fireEvent.pointerUp(layer, { clientX: to[0], clientY: to[1], pointerId: 1 });
			};
			drag([200, 90], [400, 225]);
			fireEvent.keyDown(window, { key: "a", code: "KeyA" });
			drag([80, 400], [600, 100]);
			expect(screen.getAllByTestId("review-marker").map((el) => el.dataset.kind)).toEqual(["box", "arrow"]);
			await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "#2 points at the clipped label");
			await user.click(screen.getByRole("button", { name: "Add comment" }));
			const markers = [{ n: 1, kind: "box", x: 0.375, y: 0.35, w: 0.25, h: 0.3 }, { n: 2, kind: "arrow", x: 0.75, y: 0.2222, fx: 0.1, fy: 0.8889 }];
			await waitFor(() => expect(frameStill.captureFrameStill).toHaveBeenCalledWith("http://127.0.0.1:4242/shared-media/tok", 70.25, markers));
			await waitFor(() => expect(screen.getByTestId("video-review-send-all")).toBeEnabled());
			await user.click(screen.getByTestId("video-review-send-all"));
			await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
			const { text } = reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string };
			expect(text).toContain('<box n="1" left="25%" top="20%" width="25%" height="30%"/>\n<arrow n="2" from="10%,88.9%" to="75%,22.2%"/>\n</video>');
		});

		it("switches tools with B and A while the composer is open, without typing them into it", async () => {
			const user = userEvent.setup();
			const { at } = await renderClip();
			at(70.25);
			stageVideo(screen.getByTestId("viewer-main-video") as HTMLVideoElement);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 100, clientY: 60 });
			const box = await screen.findByPlaceholderText("Leave a comment on this line...");
			await user.keyboard("b");
			expect(screen.getByTestId("marker-tool-box")).toHaveAttribute("aria-pressed", "true");
			const layer = markerLayer();
			layer.setPointerCapture = () => {};
			fireEvent.pointerDown(layer, { button: 0, clientX: 200, clientY: 90, pointerId: 1 });
			fireEvent.pointerMove(layer, { clientX: 400, clientY: 225, pointerId: 1 });
			fireEvent.pointerUp(layer, { clientX: 400, clientY: 225, pointerId: 1 });
			await user.keyboard("a");
			expect(screen.getByTestId("marker-tool-arrow")).toHaveAttribute("aria-pressed", "true");
			expect(screen.getAllByTestId("review-marker").map((el) => el.dataset.kind)).toEqual(["point", "box"]);
			expect(box).toHaveValue("");
		});

		it("keeps the draft on its frame: the tool off that frame seeks back instead of moving the markers", async () => {
			const { video, at } = await renderClip();
			at(70.25);
			stageVideo(video);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			expect(markerNumbers()).toEqual([1]);
			at(80);
			fireEvent(video, new Event("seeked"));
			// Off the draft's frame its markers are not drawn over the wrong picture.
			expect(markerNumbers()).toEqual([]);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 400, clientY: 225 });
			expect(video.currentTime).toBe(70.25);
			// Said inside the viewer: the app's toasts render under the lightbox.
			expect(screen.getByTestId("video-stage-status")).toHaveTextContent("Markers go on the comment's frame, 1:10.250: back there now.");
			fireEvent(video, new Event("seeked"));
			expect(markerNumbers()).toEqual([1]);
			expect(screen.getByTestId("video-review-composer")).toHaveTextContent("1:10.250 · 1 marker");
			// Toggling the tool off and on away from the frame also goes back first.
			fireEvent.keyDown(window, { key: "m", code: "KeyM" });
			at(90);
			fireEvent.keyDown(window, { key: "m", code: "KeyM" });
			expect(video.currentTime).toBe(70.25);
		});

		it("cancels an empty draft when its only marker is deleted, so the playhead is free again", async () => {
			const { video, at } = await renderClip();
			const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
			at(70.25);
			stageVideo(video);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			expect(await screen.findByTestId("video-review-composer")).toHaveTextContent("1:10.250 · 1 marker");
			fireEvent.keyDown(screen.getByRole("button", { name: "Point 1" }), { key: "Delete" });
			expect(markerNumbers()).toEqual([]);
			expect(screen.queryByTestId("video-review-composer")).toBeNull();
			// Space reaches the player instead of the closed composer.
			fireEvent.keyDown(window, { key: " " });
			expect(play).toHaveBeenCalledTimes(1);
			// Off the old frame a click starts a new draft there instead of seeking back.
			at(80);
			fireEvent(video, new Event("seeked"));
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 400, clientY: 225 });
			expect(video.currentTime).toBe(80);
			expect(screen.queryByTestId("video-stage-status")).toBeNull();
			expect(screen.getByTestId("video-review-composer")).toHaveTextContent("1:20.000 · 1 marker");
		});

		it("keeps a draft opened with Comment when a point is added and deleted before any text", async () => {
			const { video, at } = await renderClip();
			at(70.25);
			stageVideo(video);
			fireEvent.keyDown(window, { key: "c", code: "KeyC" });
			expect(await screen.findByTestId("video-review-composer")).toHaveTextContent("demo.mp4 · 1:10.250");
			fireEvent(video, new Event("seeked"));
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			expect(markerNumbers()).toEqual([1]);
			fireEvent.keyDown(screen.getByRole("button", { name: "Point 1" }), { key: "Delete" });
			expect(markerNumbers()).toEqual([]);
			expect(screen.getByTestId("video-review-composer")).toHaveTextContent("demo.mp4 · 1:10.250");
		});

		it("keeps the draft on its frame when one of two markers is deleted", async () => {
			const { video, at } = await renderClip();
			at(70.25);
			stageVideo(video);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 400, clientY: 225 });
			fireEvent.keyDown(screen.getByRole("button", { name: "Point 1" }), { key: "Delete" });
			expect(markerNumbers()).toEqual([2]);
			expect(screen.getByTestId("video-review-composer")).toHaveTextContent("1:10.250 · 1 marker");
			at(80);
			fireEvent(video, new Event("seeked"));
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 400, clientY: 225 });
			expect(video.currentTime).toBe(70.25);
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

		it("drops the draft's markers when the Comments toggle closes the review", async () => {
			const { video, at } = await renderClip();
			at(70.25);
			stageVideo(video);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 400, clientY: 225 });
			expect(markerNumbers()).toEqual([1, 2]);
			await userEvent.click(screen.getByTestId("image-viewer-comment"));
			expect(screen.queryByTestId("video-review")).toBeNull();
			expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
			at(80);
			fireEvent(video, new Event("seeked"));
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 720, clientY: 405 });
			// A new draft on the new frame, holding only the marker placed on it.
			expect(markerNumbers()).toEqual([1]);
			expect(screen.getByTestId("video-review-composer")).toHaveTextContent("1:20.000 · 1 marker");
		});

		it("restarts the stage hint's timer when the same hint comes up again", async () => {
			const { video, at } = await renderClip();
			at(70.25);
			stageVideo(video);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			vi.useFakeTimers();
			const clickOffFrame = () => {
				at(80);
				fireEvent(video, new Event("seeked"));
				fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 400, clientY: 225 });
			};
			clickOffFrame();
			act(() => { vi.advanceTimersByTime(2000); });
			clickOffFrame();
			act(() => { vi.advanceTimersByTime(2000); });
			expect(screen.getByTestId("video-stage-status")).toHaveTextContent("Markers go on the comment's frame");
			act(() => { vi.advanceTimersByTime(1100); });
			vi.useRealTimers();
			expect(screen.queryByTestId("video-stage-status")).toBeNull();
		});

		it("waits for the still before Send now hands the comment to the agent, and says so", async () => {
			let resolveStill: (value: string | null) => void = () => {};
			frameStill.captureFrameStill.mockImplementationOnce(() => new Promise((resolve) => { resolveStill = resolve; }));
			const user = userEvent.setup();
			const { at } = await renderClip();
			at(5);
			stageVideo(screen.getByTestId("viewer-main-video") as HTMLVideoElement);
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 400, clientY: 225 });
			await user.type(screen.getByPlaceholderText("Leave a comment on this line..."), "here");
			await user.click(screen.getByRole("button", { name: "Send now" }));
			expect(await screen.findByTestId("video-stage-status")).toHaveTextContent("Saving the frame with its markers…");
			expect(reviewApi().sendAgentMessageNow).not.toHaveBeenCalled();
			resolveStill("UE5H");
			await waitFor(() => expect(reviewApi().sendAgentMessageNow).toHaveBeenCalledTimes(1));
			expect(reviewApi().setReviewCommentStill).toHaveBeenCalled();
			expect((reviewApi().sendAgentMessageNow.mock.calls[0][0] as { text: string }).text).toContain('still="/up/demo-70250ms-markers.png"');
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

		it("takes the first click on a never-played clip as Play, and marks the frame once it has played", async () => {
			const { video } = await renderClip();
			stageVideo(video);
			expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
			expect(screen.getByTestId("annotate-hint")).toHaveTextContent("Play the video, or pick a tool to mark this first frame");
			expect(screen.queryByTestId("review-markers")).toBeNull();
			expect(screen.queryByTestId("annotate-stage-ring")).toBeNull();
			const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
			fireEvent.click(video);
			expect(play).toHaveBeenCalledTimes(1);
			fireEvent(video, new Event("play"));
			fireEvent(video, new Event("pause"));
			expect(markerLayer()).toHaveAttribute("data-placing", "true");
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			expect(markerNumbers()).toEqual([1]);
		});

		it("lets a tool key mark a never-played clip's first frame without playing it", async () => {
			const { video } = await renderClip();
			stageVideo(video);
			expect(screen.queryByTestId("review-markers")).toBeNull();
			fireEvent.keyDown(window, { key: "p", code: "KeyP" });
			expect(markerLayer()).toHaveAttribute("data-placing", "true");
			expect(screen.getByTestId("annotate-hint")).toHaveTextContent("Click the picture to drop a numbered point");
			fireEvent.pointerDown(markerLayer(), { button: 0, clientX: 200, clientY: 90 });
			expect(markerNumbers()).toEqual([1]);
		});

		it("says nothing about pausing a clip that cannot play", async () => {
			const { video } = await renderClip();
			fireEvent.error(video);
			expect(await screen.findByTestId("viewer-media-error")).toBeInTheDocument();
			expect(screen.getByTestId("annotate-hint")).toBeEmptyDOMElement();
		});

		it("shows a stored comment's markers when its moment is paused on, and hides them while playing", async () => {
			const stored = moment("m1", 12.5, "#1 flickers", { anchor: { ...moment("m1", 12.5, "").anchor, points: [{ n: 1, x: 0.5, y: 0.5 }, { n: 2, x: 0.1, y: 0.1 }] } });
			const { video, at } = await renderClip([stored]);
			at(30);
			stageVideo(video);
			expect(screen.queryAllByTestId("review-marker-saved")).toHaveLength(0);
			await userEvent.click(await screen.findByTestId("video-marker"));
			fireEvent(video, new Event("seeked"));
			expect(screen.getAllByTestId("review-marker-saved")).toHaveLength(2);
			Object.defineProperty(video, "paused", { configurable: true, get: () => false });
			fireEvent(video, new Event("play"));
			expect(screen.queryByTestId("review-markers")).toBeNull();
		});

		it("keeps M for the composer text instead of toggling the tool", async () => {
			const user = userEvent.setup();
			await renderClip();
			fireEvent.keyDown(window, { key: "c", code: "KeyC" });
			const box = await screen.findByPlaceholderText("Leave a comment on this line...");
			await user.type(box, "mm");
			expect(box).toHaveValue("mm");
			expect(screen.getByTestId("annotate-toggle")).toHaveAttribute("aria-checked", "true");
		});
	});

	it("asks for a pause while the video plays, and takes markers on the frame once it is paused", async () => {
		const { video, at } = await renderClip();
		at(12);
		Object.defineProperty(video, "videoWidth", { configurable: true, get: () => 1920 });
		Object.defineProperty(video, "videoHeight", { configurable: true, get: () => 1080 });
		video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 450, right: 800, bottom: 450, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
		fireEvent(video, new Event("loadedmetadata"));
		Object.defineProperty(video, "paused", { configurable: true, get: () => false });
		fireEvent(video, new Event("play"));
		expect(screen.getByTestId("annotate-hint")).toHaveTextContent("Pause the video, then click or drag on the frame to mark it");
		expect(screen.queryByTestId("review-markers")).toBeNull();
		expect(screen.queryByTestId("annotate-stage-ring")).toBeNull();
		// The crosshair button left the transport: the strip owns annotating now.
		expect(screen.queryByTestId("video-markers")).toBeNull();
		Object.defineProperty(video, "paused", { configurable: true, get: () => true });
		fireEvent(video, new Event("pause"));
		expect(screen.getByTestId("review-markers")).toHaveAttribute("data-placing", "true");
		expect(screen.getByTestId("annotate-hint")).toHaveTextContent("Click the picture to drop a numbered point");
	});

	it("offers no comment action without a project to store it in", async () => {
		render(
			<I18nProvider>
				<TaskImageViewer images={[clip]} initialIndex={0} onClose={vi.fn()} />
			</I18nProvider>,
		);
		await screen.findByTestId("video-review-bar");
		expect(screen.queryByTestId("video-comment")).toBeNull();
		fireEvent.keyDown(window, { key: "c", code: "KeyC" });
		expect(screen.queryByTestId("video-review")).toBeNull();
	});
});

describe("TaskImageViewer with a shared audio track", () => {
	const STREAM_URL = "http://127.0.0.1:4242/shared-media/track";
	function track(id: string, name: string, caption?: string): SharedImage {
		return { ...img(id, name), storedPath: `/wt/shared-images/${id}.mp3`, mime: "audio/mpeg", ...(caption ? { caption } : {}) };
	}
	const LIST = [img("a", "one.png"), track("t", "voice.mp3", "listen at 0:02")];

	beforeEach(() => {
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockReset();
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockResolvedValue({ url: STREAM_URL, path: "/shared-media/track" });
		(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockClear();
		(mockedApi.request.readImageBase64 as ReturnType<typeof vi.fn>).mockResolvedValue({ dataUrl: "data:image/png;base64,AAAA" });
	});

	function renderList(initialIndex: number) {
		return render(
			<I18nProvider>
				<TaskImageViewer images={LIST} initialIndex={initialIndex} onClose={vi.fn()} taskId="t1" projectId="p1" />
			</I18nProvider>,
		);
	}

	it("plays the track in an audio player with controls, no autoplay, and its caption", async () => {
		renderList(1);
		const audio = (await screen.findByTestId("viewer-main-audio")) as HTMLAudioElement;
		expect(audio.tagName).toBe("AUDIO");
		expect(audio).toHaveAttribute("src", STREAM_URL);
		expect(audio.controls).toBe(true);
		expect(audio.autoplay).toBe(false);
		expect(audio).toHaveAttribute("preload", "metadata");
		expect(audio).toHaveAttribute("aria-label", "voice.mp3");
		expect(mockedApi.request.getSharedMediaUrl).toHaveBeenCalledWith({ path: "/wt/shared-images/t.mp3" });
		expect(mockedApi.request.readImageBase64).not.toHaveBeenCalledWith({ path: "/wt/shared-images/t.mp3" });
		expect(screen.queryByTestId("viewer-main-video")).toBeNull();
		expect(screen.queryByTestId("image-viewer-comment")).toBeNull();
		expect(screen.getByTestId("viewer-caption")).toHaveTextContent("listen at 0:02");
		expect(screen.getByRole("dialog", { name: "Shared media" })).toBeInTheDocument();
		expect(screen.getByTestId("image-viewer-download")).toHaveAccessibleName("Download audio");
	});

	it("marks the track's thumbnail as audio and streams it only once on stage", async () => {
		renderList(0);
		await waitFor(() => expect(mockedApi.request.readImageBase64).toHaveBeenCalledWith({ path: "/wt/shared-images/a.png" }));
		expect(screen.getByTestId("viewer-thumb-audio")).toHaveAttribute("title", "Audio");
		expect(mockedApi.request.getSharedMediaUrl).not.toHaveBeenCalled();
	});

	it("toggles play and pause with Space", async () => {
		renderList(1);
		const audio = (await screen.findByTestId("viewer-main-audio")) as HTMLAudioElement;
		const play = vi.spyOn(audio, "play").mockResolvedValue(undefined);
		fireEvent.keyDown(window, { key: " " });
		expect(play).toHaveBeenCalledTimes(1);
	});

	it("explains an undecodable track in audio terms", async () => {
		renderList(1);
		fireEvent.error(await screen.findByTestId("viewer-main-audio"));
		expect(await screen.findByTestId("viewer-media-error")).toHaveTextContent("This audio can't play here");
	});

	it("says the audio is unavailable when the host refuses to stream it", async () => {
		(mockedApi.request.getSharedMediaUrl as ReturnType<typeof vi.fn>).mockResolvedValue(null);
		renderList(1);
		expect(await screen.findByTestId("viewer-media-error")).toHaveTextContent("Audio unavailable");
	});
});
