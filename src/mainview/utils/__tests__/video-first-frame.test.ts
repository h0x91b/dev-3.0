import { primeFirstFrame } from "../video-first-frame";

function fakeVideo(state: { paused?: boolean; currentTime?: number; videoWidth?: number }) {
	const video = document.createElement("video");
	Object.defineProperty(video, "paused", { configurable: true, get: () => state.paused ?? true });
	Object.defineProperty(video, "videoWidth", { configurable: true, get: () => state.videoWidth ?? 640 });
	let time = state.currentTime ?? 0;
	Object.defineProperty(video, "currentTime", { configurable: true, get: () => time, set: (v: number) => { time = v; } });
	return video;
}

describe("primeFirstFrame", () => {
	it("leaves a video the user already started alone", () => {
		const video = fakeVideo({ paused: false });
		primeFirstFrame(video);
		expect(video.currentTime).toBe(0);
	});
});
