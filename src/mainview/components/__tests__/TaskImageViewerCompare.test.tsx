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
		},
	},
}));

import { api } from "../../rpc";
const mockedApi = vi.mocked(api, true);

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
		// Comments belong to one version at a time.
		expect(screen.queryByTestId("image-viewer-comment")).toBeNull();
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

	it("swaps A and B with X and from the rail, and Escape leaves compare before the viewer", async () => {
		const onClose = renderViewer(IMAGES, 1);
		key("v", "KeyV");
		await screen.findByTestId("compare-stage");
		key("x", "KeyX");
		expect(screen.getByTestId("compare-a-label")).toHaveTextContent("v2.png");
		const railB = document.querySelector<HTMLElement>("[data-compare-side='b']");
		expect(railB).toHaveAccessibleName("v1.png");
		await userEvent.click(railB!);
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

describe("TaskImageViewer A/B compare — video", () => {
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
		renderViewer(PAIR, 0);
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

	it("does not open compared for a pair the reviewer has already seen", async () => {
		renderViewer(PAIR, 1);
		await screen.findByTestId("viewer-main-video");
		expect(screen.queryByTestId("compare-stage")).toBeNull();
		expect(screen.getByTestId("image-viewer-compare")).toHaveAttribute("aria-pressed", "false");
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

	it("keeps the review keys off while comparing", async () => {
		renderViewer(PAIR, 0, { newIds: ["a", "b"], taskId: "t1", projectId: "p1" });
		await screen.findByTestId("compare-stage");
		expect(screen.queryByTestId("video-comment")).toBeNull();
		key("c", "KeyC");
		expect(screen.queryByTestId("video-review")).toBeNull();
		key("v", "KeyV");
		await waitFor(() => expect(screen.queryByTestId("compare-stage")).toBeNull());
		expect(await screen.findByTestId("video-comment")).toBeInTheDocument();
	});
});
