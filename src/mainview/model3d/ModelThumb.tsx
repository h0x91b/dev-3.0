import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SharedImage } from "../../shared/types";
import { api } from "../rpc";
import { isRemote } from "../utils/platform";

/** A model over a tunnel is not worth its bytes for a thumbnail; opening it once stores the picture for everyone. */
const REMOTE_PREVIEW_BYTES = 12 * 1024 * 1024;
const LOCAL_PREVIEW_BYTES = 120 * 1024 * 1024;

const drawn = new Map<string, string>();
/** The viewer has a model's picture before its tile asked for one. */
export const keepPreview = (id: string, url: string) => { if (!drawn.has(id)) drawn.set(id, url); };
/** Models that cannot be drawn: not tried again while the app is open. */
const undrawable = new Set<string>();
let queue: Promise<unknown> = Promise.resolve();

async function storedPreview(path: string): Promise<string | null> {
	return (await api.request.readImageBase64({ path }))?.dataUrl ?? null;
}

async function drawPreview(item: SharedImage, target: { projectId: string; taskId: string } | null, signal: AbortSignal): Promise<string | null> {
	// The library loads only here, for a model that has no picture yet.
	const [{ drawModelPreview }, { toBase64 }] = await Promise.all([import("./preview"), import("./save-preview")]);
	const picture = await drawModelPreview(item, signal);
	if (!picture) return null;
	const base64 = await toBase64(picture);
	if (target) await api.request.saveModelPreview({ ...target, mediaId: item.id, base64 }).catch(() => {});
	return `data:image/png;base64,${base64}`;
}

/** The mark of a model wherever a small picture of it stands. */
export function ModelGlyph({ className = "h-5 w-5" }: { className?: string }) {
	return (
		<svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
			<path d="m12 2.8 8 4.6v9.2l-8 4.6-8-4.6V7.4zM4 7.4l8 4.6 8-4.6M12 12v9.2" />
		</svg>
	);
}

interface ModelThumbProps {
	/** Missing while the chat's file has no stored copy yet. */
	item?: SharedImage;
	target: { projectId: string; taskId: string } | null;
	fallback: ReactNode;
	className?: string;
}

/** A model's picture: the stored one, else drawn when the tile is first on screen, one model at a time. */
export default function ModelThumb({ item, target, fallback, className = "object-cover" }: ModelThumbProps) {
	const hostRef = useRef<HTMLSpanElement>(null);
	const [url, setUrl] = useState<string | null>(() => (item ? (drawn.get(item.id) ?? null) : null));
	const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");

	useEffect(() => {
		const host = hostRef.current;
		if (visible || !host) return;
		const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setVisible(true); });
		observer.observe(host);
		return () => observer.disconnect();
	}, [visible]);

	useEffect(() => {
		if (!item || !visible || url || item.removedAt) return;
		const stop = new AbortController();
		const show = (picture: string | null) => {
			if (!picture) return;
			drawn.set(item.id, picture);
			if (!stop.signal.aborted) setUrl(picture);
		};
		if (item.preview) {
			storedPreview(item.preview).then(show, () => {});
			return () => stop.abort();
		}
		if (item.bytes > (isRemote() ? REMOTE_PREVIEW_BYTES : LOCAL_PREVIEW_BYTES)) return;
		queue = queue.then(async () => {
			const known = drawn.get(item.id);
			if (known) return show(known);
			if (stop.signal.aborted || undrawable.has(item.id)) return;
			const picture = await drawPreview(item, target, stop.signal).catch(() => null);
			if (!picture && !stop.signal.aborted) undrawable.add(item.id);
			show(picture);
		});
		return () => stop.abort();
	// A stored file never changes; only its preview arrives later.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [item?.id, item?.preview, visible, url]);

	return (
		<span ref={hostRef} data-testid="model-thumb" data-drawn={url ? "true" : undefined} className="relative block h-full w-full">
			{url ? <img src={url} alt="" draggable={false} className={`h-full w-full ${className}`} /> : fallback}
			{url && <span aria-hidden="true" className="pointer-events-none absolute bottom-1 left-1 flex rounded bg-black/70 p-0.5 text-white"><ModelGlyph className="h-3.5 w-3.5" /></span>}
		</span>
	);
}
