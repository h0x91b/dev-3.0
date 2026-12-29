import { useEffect, useRef, useState } from "react";
import { parseFragment } from "parse5";
import { MAX_BLOCK_SOURCE_CHARS, sanitizeBlock, type SanitizedBlock } from "./sanitize";

interface LocatedNode {
	nodeName: string;
	value?: string;
	childNodes?: LocatedNode[];
	sourceCodeLocation?: { startOffset: number; endOffset: number; startTag?: { endOffset: number }; endTag?: { endOffset: number } } | null;
}

/** Elements HTML does not know as void: closed at their own tag. */
const VOID = new Set(["media", "extension"]);

/** `<media />` is complete at its own tag, and what the parser put inside it are its siblings (`sanitizeBlock`). */
function liftVoid(nodes: LocatedNode[]): LocatedNode[] {
	return nodes.flatMap((node) => {
		if (!VOID.has(node.nodeName)) return [node];
		const at = node.sourceCodeLocation;
		const end = at?.startTag?.endOffset ?? at?.endOffset ?? 0;
		return [{ nodeName: node.nodeName, sourceCodeLocation: { startOffset: at?.startOffset ?? 0, endOffset: end, endTag: { endOffset: end } } }, ...liftVoid(node.childNodes ?? [])];
	});
}

/**
 * Block containers whose closed children may be drawn while the container itself is still open. Never a `table`
 * (columns would jump), and never `p`, `li`, `td` or inline elements (half a sentence would show).
 */
const DESCEND = new Set(["div", "section", "header", "footer", "blockquote", "details", "ul", "ol", "dl"]);
const MAX_DESCENT = 3;

/** The offset just past the last closed node in `nodes`, descending into a still-open last container. */
function cutIn(parsed: LocatedNode[], depth: number): number {
	const nodes = liftVoid(parsed);
	let end = 0;
	// The earliest start among the nodes after each one: foster-parented table text sits before the table in the
	// tree but keeps its later source offset, so the nearest sibling alone would jump past an open table.
	const laterStart: number[] = [];
	for (let i = nodes.length - 1, min = Infinity; i >= 0; i--) {
		laterStart[i] = min;
		min = Math.min(min, nodes[i].sourceCodeLocation?.startOffset ?? Infinity);
	}
	nodes.forEach((node, index) => {
		const start = node.sourceCodeLocation?.startOffset ?? 0;
		const bySibling = laterStart[index] !== Infinity && laterStart[index] >= start ? laterStart[index] : -1;
		// Both, not either: parse5 rebuilds a formatting element left open across a `</p>` as a new sibling that
		// carries the original tag's earlier offset, and preferring that would move the cut backwards.
		const closed = Math.max(bySibling, node.sourceCodeLocation?.endTag?.endOffset ?? -1);
		// Indentation alone draws nothing: counting it would draw a card that has only just opened as an empty frame.
		if (node.nodeName === "#text" && !node.value?.trim()) return;
		if (closed > end) end = closed;
		else if (index === nodes.length - 1 && depth < MAX_DESCENT && DESCEND.has(node.nodeName)) {
			end = Math.max(end, cutIn(node.childNodes ?? [], depth + 1));
		}
	});
	return end;
}

/**
 * The offset just past the last closed node of a streaming block: one a later sibling follows, or whose end tag came.
 * Inside an open last container the same holds for its children, and re-parsing the prefix closes the container.
 */
export function completedPrefixEnd(source: string): number {
	const fragment = parseFragment(source, { sourceCodeLocationInfo: true }) as unknown as { childNodes: LocatedNode[] };
	return cutIn(fragment.childNodes, 0);
}

// Past this size a pass costs milliseconds, and a chunk lands far more often than that is worth: re-parse at most every
// THROTTLE_MS, the way `reply-syntax.ts` colours a long streamed code block.
const SYNC_CHARS = 4 * 1024;
const THROTTLE_MS = 200;

type DrawnBlock = Extract<SanitizedBlock, { ok: true }>;
type PrefixState = { source: string; prefix: string; block: DrawnBlock | null };

/** The closed part of `source`, sanitized. It never shrinks while the stream only appends; past the size cap it is gone. */
function sanitizePrefix(source: string, previous: PrefixState | null): PrefixState {
	if (source.length > MAX_BLOCK_SOURCE_CHARS) return { source, prefix: "", block: null };
	let end = completedPrefixEnd(source);
	if (previous && previous.prefix.length > end && source.startsWith(previous.prefix)) end = previous.prefix.length;
	const prefix = source.slice(0, end);
	if (previous && previous.prefix === prefix) return { ...previous, source };
	const block = end > 0 ? sanitizeBlock(prefix) : null;
	return { source, prefix, block: block?.ok ? block : null };
}

/**
 * The finished nodes of a fence still streaming, through the same sanitizer as the finished block. Pass null once
 * the fence closed. Up to SYNC_CHARS every chunk redraws; past it, at most every THROTTLE_MS.
 */
export function useStreamingBlock(source: string | null): DrawnBlock | null {
	const [state, setState] = useState<PrefixState | null>(null);
	const latest = useRef(source);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => {
		latest.current = source;
	});

	// Derived from the previous render's result, React's own pattern: a state update during render, no ref writes.
	let current = state;
	if (source !== null && source.length <= SYNC_CHARS && state?.source !== source) {
		current = sanitizePrefix(source, state);
		setState(current);
	}

	useEffect(() => {
		if (source === null || source.length <= SYNC_CHARS || timer.current) return;
		timer.current = setTimeout(() => {
			timer.current = null;
			const next = latest.current;
			if (next !== null) setState((previous) => (previous?.source === next ? previous : sanitizePrefix(next, previous)));
		}, THROTTLE_MS);
	}, [source]);

	useEffect(() => () => {
		if (timer.current) clearTimeout(timer.current);
	}, []);

	return source === null ? null : (current?.block ?? null);
}
