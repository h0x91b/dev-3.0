import { SEEK_FRAME_TIMEOUT_MS, watchMediaUrls } from "../media-url-watch";

function setup() {
	const root = document.createElement("div");
	const video = document.createElement("video");
	video.setAttribute("src", "http://127.0.0.1:1/shared-media/tok");
	root.appendChild(video);
	document.body.appendChild(root);
	let frame: (() => void) | null = null;
	const cancel = vi.fn();
	Object.assign(video, {
		requestVideoFrameCallback: vi.fn((cb: () => void) => { frame = cb; return 7; }),
		cancelVideoFrameCallback: cancel,
	});
	const onSuspect = vi.fn();
	const stop = watchMediaUrls(root, onSuspect);
	const seek = () => {
		video.dispatchEvent(new Event("seeking"));
		video.dispatchEvent(new Event("seeked"));
	};
	return { root, video, onSuspect, stop, seek, present: () => frame?.(), cancel };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
});

describe("watchMediaUrls", () => {
	it("suspects a paused seek that presents no frame", () => {
		const { video, onSuspect, seek } = setup();
		seek();
		vi.advanceTimersByTime(SEEK_FRAME_TIMEOUT_MS - 1);
		expect(onSuspect).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(onSuspect).toHaveBeenCalledWith(video);
	});

	it("stops listening and drops pending checks when disposed", () => {
		const { video, onSuspect, seek, stop } = setup();
		seek();
		stop();
		vi.advanceTimersByTime(SEEK_FRAME_TIMEOUT_MS * 2);
		video.dispatchEvent(new Event("error"));
		expect(onSuspect).not.toHaveBeenCalled();
	});
});
