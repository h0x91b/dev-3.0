import {
	cloneElement,
	isValidElement,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
	type Ref,
	type RefCallback,
} from "react";
import { createPortal } from "react-dom";
import { computeAnchoredPosition, type PopoverPlacement } from "../utils/popoverPosition";

/**
 * Fast styled replacement for the native `title=` attribute.
 *
 * Native tooltips carry an OS-controlled ~1.5s delay, cannot be styled, and
 * look foreign in both themes. This primitive shows after a short hover-intent
 * delay (instantly when another tooltip was visible a moment ago — the "grace
 * period" that makes scanning a toolbar feel instant), positions itself with
 * the shared popover util, and renders app-styled content with an optional
 * keyboard-shortcut chip.
 *
 * Usage — wrap exactly one element; do NOT also keep a `title=` on it:
 *
 *   <Tooltip content={t("task.watchTooltip")} kbd="⌘W">
 *     <button …/>
 *   </Tooltip>
 *
 * The child is cloned (no wrapper node, layout untouched). Also shows on
 * keyboard focus for accessibility, and wires `aria-describedby` while open.
 */

const SHOW_DELAY_MS = 250;
/** After hiding, a new tooltip within this window skips the intent delay. */
const GRACE_MS = 400;

// Module-level so the grace period spans sibling tooltips in a toolbar.
let lastHiddenAt = 0;

interface TooltipProps {
	content: ReactNode;
	/**
	 * Optional second tier: `content` becomes the bold "what" headline and
	 * `detail` explains why the control exists / what happens when you use it.
	 */
	detail?: ReactNode;
	/** Optional keyboard-shortcut chip rendered after the text, e.g. "⌘K". */
	kbd?: string;
	/** Widen the detail popup (from the default 22rem to 30rem) for content with
	 *  long single-line rows — e.g. the rate-limit popup's account/workspace line. */
	wide?: boolean;
	/** Stacking tier. "popover" lifts the tooltip above portal popovers
	 *  (z-[10000], e.g. the account switcher) that outrank the default tier. */
	layer?: "default" | "popover";
	placement?: PopoverPlacement;
	/** Live preview above a typing area: never flip down or skip hover intent. */
	aboveOnly?: boolean;
	/** Render children without any tooltip (conditional escape hatch). */
	disabled?: boolean;
	children: ReactElement;
}

type ElementWithHandlers = ReactElement<{
	ref?: Ref<HTMLElement>;
	onMouseEnter?: (e: React.MouseEvent) => void;
	onMouseLeave?: (e: React.MouseEvent) => void;
	onMouseDown?: (e: React.MouseEvent) => void;
	onFocus?: (e: React.FocusEvent) => void;
	onBlur?: (e: React.FocusEvent) => void;
	"aria-describedby"?: string;
}>;

function mergeRefs<T>(...refs: (Ref<T> | undefined)[]): RefCallback<T> {
	return (value) => {
		for (const ref of refs) {
			if (!ref) continue;
			if (typeof ref === "function") ref(value);
			else (ref as { current: T | null }).current = value;
		}
	};
}

export default function Tooltip({
	content,
	detail,
	kbd,
	wide,
	layer = "default",
	placement = "top",
	aboveOnly = false,
	disabled,
	children,
}: TooltipProps) {
	const [open, setOpen] = useState(false);
	const [pos, setPos] = useState<React.CSSProperties | null>(null);
	const anchorRef = useRef<HTMLElement | null>(null);
	const popRef = useRef<HTMLDivElement | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const tooltipId = useId();

	const cancelTimer = useCallback(() => {
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	const hide = useCallback(() => {
		cancelTimer();
		setOpen((wasOpen) => {
			if (wasOpen) lastHiddenAt = Date.now();
			return false;
		});
		setPos(null);
	}, [cancelTimer]);

	const show = useCallback(() => {
		cancelTimer();
		setOpen(true);
	}, [cancelTimer]);

	const scheduleShow = useCallback(() => {
		cancelTimer();
		if (!aboveOnly && Date.now() - lastHiddenAt < GRACE_MS) {
			setOpen(true);
			return;
		}
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			setOpen(true);
		}, SHOW_DELAY_MS);
	}, [cancelTimer, aboveOnly]);

	useEffect(() => cancelTimer, [cancelTimer]);
	useEffect(() => { if (disabled && aboveOnly) hide(); }, [disabled, aboveOnly, hide]);

	// Position once the popup has a size.
	useLayoutEffect(() => {
		if (!open || !anchorRef.current || !popRef.current) return;
		const anchor = anchorRef.current.getBoundingClientRect();
		const popRect = popRef.current.getBoundingClientRect();
		const { top, left } = computeAnchoredPosition(
			anchor,
			{ width: popRect.width, height: popRect.height },
			{ placement, align: "center" },
		);
		// Anchor by the bottom edge: a newly arrived line of output grows upward.
		setPos(aboveOnly ? { bottom: window.innerHeight - anchor.top + 6, maxHeight: Math.max(0, anchor.top - 14), left } : { top, left });
	}, [open, placement, aboveOnly]);

	// Any scroll or Escape dismisses (the anchor may move under the tooltip).
	useEffect(() => {
		if (!open) return;
		const onScroll = (event: Event) => {
			if (aboveOnly && event.target instanceof Element && !event.target.contains(anchorRef.current)) return;
			hide();
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || (aboveOnly && (e.isComposing || e.keyCode === 229))) return;
			if (aboveOnly) {
				// This Escape dismisses the preview, not the running turn.
				e.preventDefault();
				e.stopPropagation();
			}
			hide();
		};
		if (aboveOnly) {
			// An expanding draft can move the anchor without a scroll or a window resize.
			window.addEventListener("input", hide, true);
			window.addEventListener("resize", hide);
		}
		window.addEventListener("scroll", onScroll, true);
		window.addEventListener("keydown", onKey, true);
		return () => {
			if (aboveOnly) {
				window.removeEventListener("input", hide, true);
				window.removeEventListener("resize", hide);
			}
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("keydown", onKey, true);
		};
	}, [open, hide, aboveOnly]);

	if (!isValidElement(children)) return children;
	if (disabled) return children;

	const child = children as ElementWithHandlers;
	const childProps = child.props;

	const cloned = cloneElement(child, {
		ref: mergeRefs<HTMLElement>(
			(childProps.ref as Ref<HTMLElement> | undefined) ?? undefined,
			(node) => {
				anchorRef.current = node;
			},
		),
		onMouseEnter: (e: React.MouseEvent) => {
			childProps.onMouseEnter?.(e);
			if (!aboveOnly || window.matchMedia("(any-hover: hover)").matches) scheduleShow();
		},
		onMouseLeave: (e: React.MouseEvent) => {
			childProps.onMouseLeave?.(e);
			cancelTimer();
			if (aboveOnly && open) timerRef.current = setTimeout(hide, 120);
			else hide();
		},
		onMouseDown: (e: React.MouseEvent) => {
			childProps.onMouseDown?.(e);
			hide();
		},
		onFocus: (e: React.FocusEvent) => {
			childProps.onFocus?.(e);
			// Keyboard focus shows immediately — there is no "intent" to wait for.
			if (e.target.matches(":focus-visible")) show();
		},
		onBlur: (e: React.FocusEvent) => {
			childProps.onBlur?.(e);
			hide();
		},
		"aria-describedby": open
			? [childProps["aria-describedby"], tooltipId].filter(Boolean).join(" ")
			: childProps["aria-describedby"],
	});

	return (
		<>
			{cloned}
			{open
				? createPortal(
						<div
							ref={popRef}
							id={tooltipId}
							role="tooltip"
							onMouseEnter={aboveOnly ? cancelTimer : undefined}
							onMouseLeave={aboveOnly ? hide : undefined}
							onMouseDown={aboveOnly ? (event) => event.preventDefault() : undefined}
							className={`fixed ${layer === "popover" ? "z-[10100]" : "z-[1200]"} glass-float border border-edge-active rounded-lg shadow-popover text-xs ${
								aboveOnly ? "w-[min(36rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain px-3 py-2 [overflow-wrap:anywhere]" : detail
									? `px-3 py-2 ${wide ? "max-w-[30rem]" : "max-w-[22rem]"}`
									: "px-2.5 py-1.5 max-w-[18rem]"
							}`}
							style={{
								pointerEvents: aboveOnly ? undefined : "none",
								...pos,
								visibility: pos ? "visible" : "hidden",
							}}
						>
							<div className="flex items-center gap-2">
								<span className={`min-w-0 ${aboveOnly ? "w-full text-fg" : detail ? "font-medium text-fg" : "text-fg-2"}`}>{content}</span>
								{kbd ? (
									<kbd className="flex-shrink-0 font-mono text-dense text-fg-3 bg-raised border border-edge rounded px-1 py-px">
										{kbd}
									</kbd>
								) : null}
							</div>
							{detail ? (
								<div className="mt-1 text-micro leading-relaxed text-fg-3">{detail}</div>
							) : null}
						</div>,
						document.body,
					)
				: null}
		</>
	);
}
