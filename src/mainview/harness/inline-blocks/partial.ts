import { useEffect, useRef, useState } from "react";
import { parseFragment } from "parse5";
import { MAX_BLOCK_SOURCE_CHARS, sanitizeBlock, type SanitizedBlock } from "./sanitize";

interface LocatedNode {
	nodeName: string;
	sourceCodeLocation?: { startOffset: number; endOffset: number; endTag?: { endOffset: number } } | null;
}

/**
 * How much of a still-streaming block is made of closed top-level nodes: the offset just past the last one. A node
 * is closed once the parser has moved on to a sibling, or when it is an element whose own end tag has arrived; the
 * last node of the stream is otherwise still open. Text still being written at the end never counts.
 */
export function completedPrefixEnd(source: string): number {
	const nodes = (parseFragment(source, { sourceCodeLocationInfo: true }) as unknown as { childNodes: LocatedNode[] }).childNodes;
	let end = 0;
	nodes.forEach((node, index) => {
		const next = nodes[index + 1]?.sourceCodeLocation?.startOffset;
		const closed = next ?? node.sourceCodeLocation?.endTag?.endOffset;
		if (closed !== undefined && closed > end) end = closed;
	});
	return end;
}

// Past this size a pass costs milliseconds, and a chunk lands far more often than that is worth: re-parse at most every
// THROTTLE_MS, the way `reply-syntax.ts` colours a long streamed code block.
const SYNC_CHARS = 4 * 1024;
const THROTTLE_MS = 200;

type PrefixState = { end: number; block: SanitizedBlock | null };

/** The closed part of `source`, sanitized: null when nothing is closed yet or the stream is past the size cap. */
function sanitizePrefix(source: string, previous: PrefixState | null): PrefixState {
	if (source.length > MAX_BLOCK_SOURCE_CHARS) return { end: 0, block: null };
	const end = completedPrefixEnd(source);
	if (previous && previous.end === end) return previous;
	return { end, block: end > 0 ? sanitizeBlock(source.slice(0, end)) : null };
}

/**
 * The finished top-level nodes of a fence still streaming, through the same sanitizer as the finished block. Pass
 * null once the fence closed. Up to SYNC_CHARS every chunk redraws; past it, at most every THROTTLE_MS.
 */
export function useStreamingBlock(source: string | null): Extract<SanitizedBlock, { ok: true }> | null {
	const last = useRef<PrefixState | null>(null);
	const latest = useRef(source);
	latest.current = source;
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [, redraw] = useState(0);

	if (source !== null && source.length <= SYNC_CHARS) last.current = sanitizePrefix(source, last.current);

	useEffect(() => {
		if (source === null || source.length <= SYNC_CHARS || timer.current) return;
		timer.current = setTimeout(() => {
			timer.current = null;
			const current = latest.current;
			if (current === null) return;
			last.current = sanitizePrefix(current, last.current);
			redraw((n) => n + 1);
		}, THROTTLE_MS);
	}, [source]);

	useEffect(() => () => {
		if (timer.current) clearTimeout(timer.current);
	}, []);

	if (source === null) return null;
	const block = last.current?.block;
	return block?.ok ? block : null;
}
