import { useEffect, useState } from "react";
import type { HarnessPendingSource } from "../../shared/harness-conversation";

/**
 * What a stored message's attachment reads to, kept per message so a row re-renders without reading the session
 * again. Bounded by size, not count: a few large screenshots or pastes must not stay pinned for the app's life
 * (review 2693 W3). A failed read is told apart from a gone one and is never kept, so it can be retried (n2).
 */

/** The read failed (a timeout, a remote blip): unlike `null`, the host never said the attachment is gone. */
export const READ_FAILED: unique symbol = Symbol("read-failed");
/** dev3 took its file to free disk space, after the task closed: gone for good, and by design. */
export const READ_REMOVED: unique symbol = Symbol("read-removed");
export type AttachmentRead = string | null | typeof READ_FAILED | typeof READ_REMOVED;

export function boundedReadCache(maxChars: number) {
	const cache = new Map<string, { value: Promise<AttachmentRead>; chars: number }>();
	let cached = 0;
	const trim = () => {
		for (const [key, entry] of cache) {
			if (cached <= maxChars) return;
			cache.delete(key);
			cached -= entry.chars;
		}
	};
	return {
		read(key: string, load: () => Promise<string | null | typeof READ_REMOVED>): Promise<AttachmentRead> {
			const hit = cache.get(key);
			if (hit) {
				// Most recently used last: the trim drops the oldest first.
				cache.delete(key);
				cache.set(key, hit);
				return hit.value;
			}
			const entry = { value: Promise.resolve<AttachmentRead>(null), chars: 0 };
			entry.value = load().then(
				(value) => {
					if (cache.get(key) === entry && typeof value === "string") {
						entry.chars = value.length;
						cached += entry.chars;
						trim();
					}
					return value;
				},
				() => {
					if (cache.get(key) === entry) cache.delete(key);
					return READ_FAILED;
				},
			);
			cache.set(key, entry);
			return entry.value;
		},
		/** Drops one entry: a pending message's attachment that read as gone may be there on the next look. */
		forget(key: string) {
			const entry = cache.get(key);
			if (!entry) return;
			cache.delete(key);
			cached -= entry.chars;
		},
		chars: () => cached,
		clear() {
			cache.clear();
			cached = 0;
		},
	};
}

/** A stored attachment's read once `wanted`, and a retry for a failed one; undefined while it loads. */
export function useAttachmentRead(read: () => Promise<AttachmentRead>, key: string, wanted: boolean): [AttachmentRead | undefined, () => void] {
	const [state, setState] = useState<{ key: string; value: AttachmentRead | undefined }>({ key, value: undefined });
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		if (!wanted) return;
		let live = true;
		void read().then((value) => live && setState({ key, value }));
		return () => {
			live = false;
		};
	}, [key, wanted, attempt]);
	const retry = () => {
		setState({ key, value: undefined });
		setAttempt((n) => n + 1);
	};
	return [state.key === key ? state.value : undefined, retry];
}

/** A pending message's cache key part: never one a stored entry id can take. */
export const pendingSourceKey = (source: HarnessPendingSource): string => ("inbox" in source ? `inbox:${source.inbox}` : `run:${source.run}`);

/** A pending attachment's read through `cache`; a gone one is not kept, as the message may be stored by the next look. */
export function readPending(cache: ReturnType<typeof boundedReadCache>, key: string, load: () => Promise<string | null>): Promise<AttachmentRead> {
	return cache.read(key, load).then((value) => {
		if (value === null) cache.forget(key);
		return value;
	});
}
