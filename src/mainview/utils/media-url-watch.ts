/** How long a paused seek may take to present its frame before the URL is suspected. */
export const SEEK_FRAME_TIMEOUT_MS = 1500;
/** At most one suspicion per element in this window, so scrubbing or a stall burst asks once. */
const SUSPECT_COOLDOWN_MS = 2000;

/**
 * Calls `onSuspect` for a media element under `root` whose URL may have died: on `error`,
 * on `stalled`, and when a paused video finishes a seek without presenting a frame. A dead
 * URL raises no error on a paused seek — WebKit fires `seeked` and keeps the old picture —
 * so the frame check is the only signal there. Media events do not bubble; capture sees them.
 */
export function watchMediaUrls(root: HTMLElement, onSuspect: (el: HTMLMediaElement) => void, { frameTimeoutMs = SEEK_FRAME_TIMEOUT_MS } = {}): () => void {
	const lastSuspect = new WeakMap<HTMLMediaElement, number>();
	const timers = new Set<ReturnType<typeof setTimeout>>();

	const suspect = (el: HTMLMediaElement) => {
		const now = Date.now();
		if (now - (lastSuspect.get(el) ?? -Infinity) < SUSPECT_COOLDOWN_MS) return;
		lastSuspect.set(el, now);
		onSuspect(el);
	};

	// The frame is armed on `seeking`: a frame presented before `seeked` dispatches still counts.
	const frames = new WeakMap<HTMLVideoElement, { presented: boolean; cancel: () => void }>();

	const armFrame = (video: HTMLVideoElement) => {
		frames.get(video)?.cancel();
		frames.delete(video);
		if (!video.paused || typeof video.requestVideoFrameCallback !== "function") return;
		const watch = { presented: false, cancel: () => {} };
		const handle = video.requestVideoFrameCallback(() => { watch.presented = true; });
		watch.cancel = () => video.cancelVideoFrameCallback?.(handle);
		frames.set(video, watch);
	};

	const checkFrame = (video: HTMLVideoElement) => {
		const watch = frames.get(video);
		if (!watch || watch.presented) return;
		const timer = setTimeout(() => {
			timers.delete(timer);
			if (frames.get(video) !== watch) return;
			frames.delete(video);
			watch.cancel();
			if (watch.presented || !video.isConnected || !video.paused || video.seeking) return;
			suspect(video);
		}, frameTimeoutMs);
		timers.add(timer);
	};

	const onEvent = (event: Event) => {
		const el = event.target;
		if (!(el instanceof HTMLMediaElement) || !el.getAttribute("src")) return;
		if (event.type === "seeking" || event.type === "seeked") {
			if (el instanceof HTMLVideoElement) (event.type === "seeking" ? armFrame : checkFrame)(el);
			return;
		}
		suspect(el);
	};

	const types = ["error", "stalled", "seeking", "seeked"] as const;
	for (const type of types) root.addEventListener(type, onEvent, true);
	return () => {
		for (const type of types) root.removeEventListener(type, onEvent, true);
		for (const timer of timers) clearTimeout(timer);
		timers.clear();
	};
}
