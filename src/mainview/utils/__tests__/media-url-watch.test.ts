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

	it("leaves a seek alone once its frame is presented, even before seeked fires", () => {
		const { video, onSuspect, present } = setup();
		video.dispatchEvent(new Event("seeking"));
		present();
		video.dispatchEvent(new Event("seeked"));
		vi.advanceTimersByTime(SEEK_FRAME_TIMEOUT_MS * 2);
		expect(onSuspect).not.toHaveBeenCalled();
	});

	it("checks only the latest seek while scrubbing", () => {
		const { onSuspect, seek, present, cancel } = setup();
		seek();
		seek();
		expect(cancel).toHaveBeenCalledWith(7);
		present();
		vi.advanceTimersByTime(SEEK_FRAME_TIMEOUT_MS * 2);
		expect(onSuspect).not.toHaveBeenCalled();
	});

	it("does not judge a playing video's seek by one frame", () => {
		const { video, onSuspect, seek } = setup();
		Object.defineProperty(video, "paused", { configurable: true, get: () => false });
		seek();
		vi.advanceTimersByTime(SEEK_FRAME_TIMEOUT_MS * 2);
		expect(onSuspect).not.toHaveBeenCalled();
	});

	it("suspects error and stalled at once, but asks once per cooldown", () => {
		const { video, onSuspect } = setup();
		video.dispatchEvent(new Event("error"));
		video.dispatchEvent(new Event("stalled"));
		expect(onSuspect).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(2000);
		video.dispatchEvent(new Event("stalled"));
		expect(onSuspect).toHaveBeenCalledTimes(2);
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
