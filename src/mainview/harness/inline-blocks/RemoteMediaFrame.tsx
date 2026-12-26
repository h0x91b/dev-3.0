import { type RefObject, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useResolvedTheme } from "../../hooks/useResolvedTheme";
import { frameIsolation, MEDIA_FRAME_HOLD, mediaFrameDocument, videoInImages, type MediaFrameEvent, type MediaFrameRequest } from "./media-frame";
import type { MediaKind } from "../../../shared/inline-media-source";

export interface RemoteMedia {
	url: string;
	origin: string;
	kind?: MediaKind;
	/** Known to be a picture (its extension, or it was shown already), not only hinted: no need to try it as a video. */
	picture?: boolean;
}

/** Pauses the clip in the frame; resolves to the second it stopped at, 0 when the frame does not answer. */
export interface MediaFrameHandle {
	hold(): Promise<number>;
}
const HOLD_TIMEOUT_MS = 500;

const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Loads one remote file the reader asked for. Mounting it IS the request, so it renders only after a click. The URL
 * goes in by message: it is in no attribute of the app's page.
 */
export function RemoteMediaFrame({ media, label, passive = false, onEvent, handle }: {
	media: RemoteMedia;
	label: string;
	/** A picture: clicks and gestures belong to what is under the frame. */
	passive?: boolean;
	onEvent: (event: MediaFrameEvent) => void;
	handle?: RefObject<MediaFrameHandle | null>;
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	const scheme = useResolvedTheme();
	const [srcDoc] = useState(() => mediaFrameDocument(media.origin, nonce(), scheme));
	const isolation = useMemo(frameIsolation, []);
	const latest = useRef(onEvent);
	latest.current = onEvent;
	const held = useRef<((time: number) => void) | null>(null);
	useImperativeHandle(handle, () => ({
		hold: () => new Promise<number>((resolve) => {
			const timer = setTimeout(() => resolve(0), HOLD_TIMEOUT_MS);
			held.current = (time) => {
				clearTimeout(timer);
				resolve(time);
			};
			frame.current?.contentWindow?.postMessage(MEDIA_FRAME_HOLD, "*");
		}),
	}), []);
	useEffect(() => {
		const receive = (event: MessageEvent) => {
			const message = event.data?.dev3Media as MediaFrameEvent | undefined;
			if (!message || !frame.current || event.source !== frame.current.contentWindow) return;
			if (message.state === "held") return held.current?.(Number(message.time) || 0);
			if (message.state !== "ready") return latest.current(message);
			const request: MediaFrameRequest = { src: media.url, kind: media.kind ?? null, cors: isolation === "cors", videoFirst: !media.picture && videoInImages() };
			// The frame's origin is opaque, so no target origin can name it; only this window is addressed.
			frame.current.contentWindow?.postMessage(request, "*");
		};
		window.addEventListener("message", receive);
		return () => window.removeEventListener("message", receive);
	}, []);
	return (
		<iframe
			ref={frame}
			title={label}
			srcDoc={srcDoc}
			sandbox="allow-scripts"
			// `*`, not the default: the frame's origin is opaque, and WebKit matches nothing else to it.
			allow="fullscreen *"
			referrerPolicy="no-referrer"
			{...(isolation === "credentialless" && { credentialless: "" })}
			tabIndex={passive ? -1 : undefined}
			aria-hidden={passive || undefined}
			style={{ colorScheme: scheme, pointerEvents: passive ? "none" : undefined }}
			data-testid="harness-media-frame"
		/>
	);
}
