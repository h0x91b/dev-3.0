import { type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import { splitUserText } from "../../shared/user-quotes";

/** What decides where the field's lines fall. Read from the field: its own classes lose to global textarea rules. */
const LINE_STYLES = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariantLigatures", "fontFeatureSettings", "letterSpacing", "wordSpacing", "lineHeight", "tabSize", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "whiteSpace", "overflowWrap", "wordBreak"] as const;

/**
 * Tints the quote blocks of the text being typed. A textarea cannot style its text, so the same text lies behind it,
 * invisible, in the same box and type: only the blocks' background shows through.
 */
export function ComposerQuoteBackdrop({ input, text }: { input: RefObject<HTMLTextAreaElement | null>; text: string }) {
	const layer = useRef<HTMLDivElement>(null);
	const pieces = useMemo(() => splitUserText(text), [text]);
	const lines = useMemo(() => text.split("\n"), [text]);
	const quoted = pieces.some((piece) => piece.kind === "quote");
	useLayoutEffect(() => {
		const field = input.current;
		if (!quoted || !field) return;
		const follow = () => {
			const back = layer.current;
			if (!back) return;
			const type = getComputedStyle(field);
			for (const name of LINE_STYLES) back.style[name] = type[name];
			// A scrollbar that takes room narrows the field's lines, not this layer's.
			back.style.width = `${field.clientWidth}px`;
			back.scrollTop = field.scrollTop;
		};
		follow();
		field.addEventListener("scroll", follow, { passive: true });
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(follow);
		observer?.observe(field);
		return () => {
			field.removeEventListener("scroll", follow);
			observer?.disconnect();
		};
	}, [input, quoted, text]);
	if (!quoted) return null;
	return (
		<div ref={layer} aria-hidden="true" className="pointer-events-none absolute start-0 top-0 h-full select-none overflow-hidden text-transparent" data-testid="harness-composer-quotes">
			{pieces.map((piece) => (
				// Every line keeps its own break: a block's last newline draws nothing, so blank lines still count.
				<div key={piece.start} className={piece.kind === "quote" ? "-mx-1.5 rounded-md bg-fg/[0.08] px-1.5" : undefined}>
					{lines.slice(piece.start, piece.end).map((line) => `${line}\n`).join("")}
				</div>
			))}
		</div>
	);
}
