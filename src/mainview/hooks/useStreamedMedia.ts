import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { errorText } from "../file-open-browser";
import { primeFirstFrame } from "../utils/video-first-frame";

type Playback =
	| { phase: "loading" }
	| { phase: "ready"; src: string }
	| { phase: "unsupported" }
	| { phase: "failed"; error?: string };

const MEDIA_ERR_DECODE = 3;

/** Whether this engine claims it can decode `mime` at all; "maybe" still has to survive the element's own error. */
export function enginePlays(media: "audio" | "video", mime: string): boolean {
	return document.createElement(media).canPlayType(mime) !== "";
}

/**
 * Playback of one local file over a Range-served capability link, shared by the file preview and a dev3 Agent
 * reply. `mint` asks the host for a link. Never autoplays; unmounting or a new path stops playback and drops the
 * connection.
 */
export function useStreamedMedia({ path, media, mime, mint }: { path: string; media: "audio" | "video"; mime: string; mint: () => Promise<string> }) {
	const [playback, setPlayback] = useState<Playback>(() => (enginePlays(media, mime) ? { phase: "loading" } : { phase: "unsupported" }));
	const [noVideoTrack, setNoVideoTrack] = useState(false);
	const elementRef = useRef<HTMLMediaElement | null>(null);
	// A link can be evicted under a long-paused player: one fresh link per load, resuming the playhead.
	const remintedRef = useRef(false);
	const resumeRef = useRef<{ time: number; playing: boolean } | null>(null);
	const pathRef = useRef(path);
	pathRef.current = path;
	const mintRef = useRef(mint);
	mintRef.current = mint;
	const src = playback.phase === "ready" ? playback.src : null;

	useEffect(() => {
		setNoVideoTrack(false);
		if (!enginePlays(media, mime)) {
			setPlayback({ phase: "unsupported" });
			return;
		}
		let stale = false;
		remintedRef.current = false;
		resumeRef.current = null;
		setPlayback({ phase: "loading" });
		mintRef.current().then(
			(url) => { if (!stale) setPlayback({ phase: "ready", src: url }); },
			(err) => { if (!stale) setPlayback({ phase: "failed", error: errorText(err) }); },
		);
		return () => {
			stale = true;
		};
	}, [path, media, mime]);

	// Pausing alone keeps the connection and decoder alive; dropping `src` and reloading releases both.
	useEffect(() => {
		const element = elementRef.current;
		if (!element || !src) return;
		return () => {
			element.pause();
			element.removeAttribute("src");
			element.load();
		};
	}, [src]);

	const onMediaError = (element: HTMLMediaElement) => {
		// A decode failure is the file itself; a dead link reports a network or source error.
		const decodeFailed = element.error?.code === MEDIA_ERR_DECODE;
		if (remintedRef.current || !src || decodeFailed) return setPlayback({ phase: "failed" });
		remintedRef.current = true;
		const playhead = { time: element.currentTime, playing: !element.paused };
		const asked = path;
		mintRef.current().then(
			(url) => {
				if (pathRef.current !== asked) return;
				if (url === src) return setPlayback({ phase: "failed" });
				resumeRef.current = playhead;
				setPlayback({ phase: "ready", src: url });
			},
			(err) => { if (pathRef.current === asked) setPlayback({ phase: "failed", error: errorText(err) }); },
		);
	};
	const resumePlayhead = (element: HTMLMediaElement): boolean => {
		const resume = resumeRef.current;
		resumeRef.current = null;
		if (!resume) return false;
		element.currentTime = resume.time;
		if (resume.playing) void element.play().catch(() => {});
		return true;
	};

	return {
		playback,
		noVideoTrack,
		/** For the `<audio>` or `<video>` element, keyed by its `src`. */
		element: src === null ? null : {
			key: src,
			src,
			ref: (node: HTMLMediaElement | null) => { elementRef.current = node; },
			onError: (event: SyntheticEvent<HTMLMediaElement>) => onMediaError(event.currentTarget),
			onLoadedMetadata: (event: SyntheticEvent<HTMLMediaElement>) => {
				const target = event.currentTarget;
				if (media === "audio") return void resumePlayhead(target);
				const video = target as HTMLVideoElement;
				// A file whose video codec the engine lacks still loads and plays its sound track.
				setNoVideoTrack(video.videoWidth === 0);
				if (!resumePlayhead(video)) primeFirstFrame(video);
			},
		},
	};
}
