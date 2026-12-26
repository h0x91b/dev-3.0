/**
 * The page inside the frame that loads one remote file. It is dev3's own fixed page, never agent markup, and it is
 * what keeps the promises an `<img>` in the app cannot: an opaque origin, no referrer, no cookies of the reader's,
 * and a policy naming one host, so a redirect elsewhere is stopped before it is followed.
 */
import type { MediaKind } from "../../../shared/inline-media-source";

export type MediaFailure = "unavailable" | "redirect" | "playback";

export type MediaFrameEvent =
	| { state: "ready" }
	| { state: "loaded"; kind: MediaKind; width: number; height: number }
	| { state: "failed"; reason: MediaFailure }
	/** The answer to a hold: the clip is paused, at this second. */
	| { state: "held"; time: number };

/** Asks the frame to pause its clip and say where it is. */
export const MEDIA_FRAME_HOLD = { dev3Hold: true } as const;

export interface MediaFrameRequest {
	src: string;
	/** Tried first; what the file turns out to be wins. */
	kind: MediaKind | null;
	/** Ask without credentials by the CORS rules, for an engine that has no other way to promise it. */
	cors: boolean;
	/** Ask the video element before the image one, whatever the hint (`videoInImages`). */
	videoFirst: boolean;
}

/** WebKit draws a video inside an `<img>`: playing at once, looped, with no sound and no controls. */
export const videoInImages = () => navigator.vendor.startsWith("Apple");

/** How this engine keeps the reader's cookies out of the request (measured, see the decision record). */
export function frameIsolation(): "credentialless" | "engine" | "cors" {
	if ("credentialless" in HTMLIFrameElement.prototype) return "credentialless";
	// WebKit has no `credentialless`, but sends no third-party cookies at all.
	return navigator.vendor.startsWith("Apple") ? "engine" : "cors";
}

export function mediaFramePolicy(origin: string, nonce: string): string {
	return `default-src 'none'; img-src ${origin}; media-src ${origin}; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`;
}

/** Runs in the frame, as text: nothing here may name anything outside the function. */
function frameMain(): void {
	const send = (message: Record<string, unknown>) => parent.postMessage({ dev3Media: message }, "*");
	let started = false;
	let settled = false;
	let redirected = false;
	document.addEventListener("securitypolicyviolation", () => {
		redirected = true;
	});
	const loaded = (kind: string, width: number, height: number) => {
		settled = true;
		send({ state: "loaded", kind, width, height });
	};
	const failed = (reason: string) => {
		document.body.replaceChildren();
		send({ state: "failed", reason });
	};
	addEventListener("message", (event) => {
		if (event.source === parent && event.data?.dev3Hold === true) {
			const clip = document.querySelector<HTMLMediaElement>("video, audio");
			clip?.pause();
			return send({ state: "held", time: clip?.currentTime ?? 0 });
		}
		if (event.source !== parent || started || typeof event.data?.src !== "string") return;
		started = true;
		const { src, kind, cors, videoFirst } = event.data;
		const attempts: ((next: () => void) => void)[] = [
			(next) => {
				const image = new Image();
				if (cors) image.crossOrigin = "anonymous";
				image.onload = () => loaded("image", image.naturalWidth, image.naturalHeight);
				image.onerror = next;
				image.alt = "";
				image.src = src;
				document.body.replaceChildren(image);
			},
			(next) => play("video", next),
		];
		const play = (tag: "video" | "audio", next: () => void) => {
			const media = document.createElement(tag);
			if (cors) media.crossOrigin = "anonymous";
			media.controls = true;
			media.preload = "metadata";
			media.setAttribute("playsinline", "");
			// An engine that waits for a tap before reading anything (Low Power Mode) still has to show its Play button.
			const waiting = kind === "video" || kind === "audio" ? setTimeout(() => loaded(kind, 16, 9), 6000) : undefined;
			media.onloadedmetadata = () => {
				clearTimeout(waiting);
				if (media instanceof HTMLVideoElement) {
					// Sound only: the same file again, in the player made for it.
					if (media.videoWidth === 0) return play("audio", next);
					// WebKit paints black until a frame is asked for (utils/video-first-frame.ts).
					if (media.paused && media.currentTime === 0) media.currentTime = 0.001;
					return loaded("video", media.videoWidth, media.videoHeight);
				}
				loaded("audio", 0, 0);
			};
			media.onerror = () => {
				clearTimeout(waiting);
				if (settled) failed("playback");
				else next();
			};
			media.src = src;
			document.body.replaceChildren(media);
		};
		if (videoFirst || kind === "video" || kind === "audio") attempts.reverse();
		const step = () => {
			const attempt = redirected ? undefined : attempts.shift();
			// Later, not at once: a blocked redirect may report itself just after the element's own error.
			if (attempt) attempt(() => setTimeout(step, 50));
			else failed(redirected ? "redirect" : "unavailable");
		};
		step();
	});
	send({ state: "ready" });
}

const STYLE = "html,body{margin:0;height:100%;overflow:hidden;background:transparent}img,video{display:block;width:100%;height:100%;object-fit:contain}video{background:#000}audio{display:block;width:100%;height:100%}";

/** `origin` is a checked `https://host[:port]` (`mediaSource`), so it can go into the policy as it is. */
export function mediaFrameDocument(origin: string, nonce: string, scheme: "dark" | "light"): string {
	return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${mediaFramePolicy(origin, nonce)}"><meta name="referrer" content="no-referrer"><style nonce="${nonce}">:root{color-scheme:${scheme}}${STYLE}</style></head><body><script nonce="${nonce}">(${frameMain.toString()})()</script></body></html>`;
}
