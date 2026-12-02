import { useLayoutEffect, useRef, useState, type Ref } from "react";
import type { Project, TaskStatus } from "../../shared/types";
import { useT, type TranslationKey } from "../i18n";
import { getStatusLabel } from "../utils/statusLabel";
import { PIPELINE_STAGES, getPipelineIndex } from "./StatusPipeline";
import PipelineRing, { CompleteCheckIcon } from "./PipelineRing";
import Tooltip from "./Tooltip";

/**
 * How many letters a rail can stack before it out-grows a short card.
 * A stacked letter is 14.4px tall, and the shortest card body is ~120px once the
 * ring, the bell slot and the ✓ have taken their share.
 */
export const RAIL_LABEL_MAX = 8;

/**
 * One grapheme per line instead of `writing-mode: vertical-rl` + `text-orientation:
 * upright`: WebKitGTK advances upright glyphs by their horizontal width, so the
 * letters overlapped on Linux with every font (issue #2040). A 1.44em cell is the
 * step Chromium and WKWebView gave an upright letter, so nothing moves elsewhere.
 */
const RAIL_LABEL_CLASS = "flex max-h-32 flex-col items-center overflow-hidden font-mono text-dense font-extrabold leading-none";
const RAIL_LETTER_CLASS = "block h-[1.44em] leading-[1.44em]";

type GraphemeSegmenter = { segment(input: string): Iterable<{ segment: string }> };
const Segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: "grapheme" }) => GraphemeSegmenter }).Segmenter;
const graphemeSegmenter = Segmenter ? new Segmenter(undefined, { granularity: "grapheme" }) : null;

/** User-perceived characters: "é" written as e + U+0301, or a ZWJ emoji, stays one cell. */
export function splitGraphemes(text: string): string[] {
	return graphemeSegmenter ? Array.from(graphemeSegmenter.segment(text), (s) => s.segment) : Array.from(text);
}

/** Short, uppercase rail forms of the built-in statuses. The full label stays in
 *  the rail's accessible name and tooltip, and in the Move-to menu. */
const RAIL_LABEL_KEY: Record<TaskStatus, TranslationKey> = {
	todo: "status.rail.todo",
	"in-progress": "status.rail.inProgress",
	"user-questions": "status.rail.userQuestions",
	"review-by-ai": "status.rail.reviewByAi",
	"review-by-user": "status.rail.reviewByUser",
	"review-by-colleague": "status.rail.reviewByColleague",
	completed: "status.rail.completed",
	cancelled: "status.rail.cancelled",
};

/**
 * A custom column has no short form of its own — clip its name and shout it.
 * A whole first word beats a mid-word cut: "On hold" reads as ON, not "ON H".
 */
export function shortenForRail(name: string, max: number = RAIL_LABEL_MAX): string {
	const trimmed = name.trim();
	if (splitGraphemes(trimmed).length <= max) return trimmed.toUpperCase();
	const firstWord = trimmed.split(/\s+/)[0];
	if (splitGraphemes(firstWord).length <= max) return firstWord.toUpperCase();
	return splitGraphemes(trimmed).slice(0, max).join("").trim().toUpperCase();
}

/** The stacked rail word. Hidden from assistive tech: the button's name carries the full label. */
function RailWord({ label, color, muted = false, className = "" }: { label: string; color: string; muted?: boolean; className?: string }) {
	return (
		<span
			data-testid="task-card-rail-word"
			aria-hidden="true"
			className={`${RAIL_LABEL_CLASS} ${muted ? "text-fg-muted" : ""} ${className}`}
			style={muted ? undefined : { color }}
		>
			{splitGraphemes(label).map((glyph, i) => (
				<span key={i} className={RAIL_LETTER_CLASS}>
					{glyph.trim() ? glyph : "\u00a0"}
				</span>
			))}
		</span>
	);
}

interface TaskCardRailProps {
	status: TaskStatus;
	project?: Pick<Project, "customStatusLabels"> | null;
	/** Set when the task sits in a custom column: its own name and dot colour win. */
	customColumn?: { name: string; color: string } | null;
	/** STATUS_COLORS[status], or the custom column's colour. Inline-styled — the
	 *  documented per-status hex exception, same as PipelineRing itself. */
	color: string;
	/** Accumulated `dev3 attention` count. Lives here because attention is a
	 *  lifecycle fact, and a card-corner badge overlapped the ring. */
	bellCount?: number;
	/** Rail is inert while the task is preparing, moving, hibernated or tearing down. */
	disabled?: boolean;
	canComplete?: boolean;
	completing?: boolean;
	onOpenMenu?: (e: React.MouseEvent) => void;
	onComplete?: (e: React.MouseEvent) => void;
	/** Hibernated only, in the ✓'s place: a parked task is one the user walked away from. */
	canCancel?: boolean;
	cancelling?: boolean;
	onCancel?: (e: React.MouseEvent) => void;
	menuTriggerRef?: Ref<HTMLButtonElement>;
	/** Narrow viewport: widen so both halves clear the 44px touch minimum. */
	touch?: boolean;
	/**
	 * Show the upright word only when the rail is tall enough to hold it whole.
	 * Set by the Active Tasks sidebar, where a row is 88px when it carries a
	 * title and 273px when it carries an overview: a stacked word would set the
	 * short row's height instead of describing it. A card is always tall enough,
	 * so it leaves this off and always shows the word.
	 */
	autoLabel?: boolean;
	/** A picture of the rail (reference previews): no menu, no moves, nothing focusable. */
	readOnly?: boolean;
	/** Hibernated or agentless: the column stays, the rail stops claiming work. */
	parked?: boolean;
}

/**
 * The card's LIFECYCLE zone: everything that changes or reports which column the
 * task is in, and nothing else. Two stacked buttons rather than one — a ✓ nested
 * inside the status button would be invalid markup and unreachable by keyboard.
 */
export default function TaskCardRail({
	status,
	project,
	customColumn,
	color,
	bellCount = 0,
	disabled = false,
	canComplete = false,
	completing = false,
	onOpenMenu,
	onComplete,
	canCancel = false,
	cancelling = false,
	onCancel,
	menuTriggerRef,
	touch = false,
	autoLabel = false,
	readOnly = false,
	parked = false,
}: TaskCardRailProps) {
	const t = useT();
	const stage = getPipelineIndex(status) + 1;
	const total = PIPELINE_STAGES.length;
	const fullLabel = customColumn ? customColumn.name : getStatusLabel(status, t, project);
	const paused = parked && !customColumn && status === "in-progress";
	const railLabel = customColumn
		? shortenForRail(customColumn.name)
		: t(paused ? "status.rail.paused" : RAIL_LABEL_KEY[status]);
	const stageLabel = t("pipeline.stageOf", { current: String(stage), total: String(total) });
	const railRef = useRef<HTMLDivElement>(null);
	const [labelFits, setLabelFits] = useState(!autoLabel);

	// Measured: an upright letter is ~14.4px, and the ring, the ✓ and the rail's
	// own padding claim ~58px before the word starts. With `autoLabel` the word is
	// taken out of flow (see below), so the height it measures never includes the
	// word itself — otherwise the first fit would latch and the row could not shrink.
	const neededForLabel = 58 + splitGraphemes(railLabel).length * 14.4;
	useLayoutEffect(() => {
		if (!autoLabel) return;
		const el = railRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const measure = () => setLabelFits(el.getBoundingClientRect().height >= neededForLabel);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [autoLabel, neededForLabel]);

	const showCancel = !readOnly && canCancel && !!onCancel;
	const face = (
		<>
			{customColumn ? (
				<span
					className={`flex-shrink-0 rounded-full ${touch ? "h-[0.9375rem] w-[0.9375rem]" : "h-2.5 w-2.5"}`}
					style={{ background: color, boxShadow: `0 0 6px ${color}60` }}
				/>
			) : (
				<PipelineRing status={status} size={touch ? "default" : "compact"} tooltip={false} />
			)}

			{bellCount > 0 && (
				<span
					data-testid="task-card-rail-bell"
					className={`flex flex-shrink-0 items-center justify-center rounded-full bg-red-500 font-bold leading-none text-white shadow-[0_2px_6px_rgb(239_68_68_/_0.45)] ${touch ? "h-4 min-w-4 px-1 text-dense" : "h-3.5 min-w-3.5 px-0.5 text-nano"}`}
				>
					{bellCount > 9 ? "9+" : bellCount}
				</span>
			)}

			{/* Upright stacked letters — read straight down, never rotated. */}
			{labelFits &&
				(autoLabel ? (
					// Out of flow: the word must never add to the height that decides
					// whether it fits, or a row that once had room keeps it forever.
					<span className="relative flex min-h-0 w-full flex-1 justify-center overflow-hidden">
						<RailWord label={railLabel} color={color} muted={paused} className="absolute top-0" />
					</span>
				) : (
					<RailWord label={railLabel} color={color} muted={paused} />
				))}
		</>
	);

	return (
		<div
			ref={railRef}
			data-testid="task-card-rail"
			className={`flex flex-shrink-0 flex-col items-stretch self-stretch rounded-bl-[0.6875rem] ${touch ? "w-11" : "w-5"}`}
			style={{ background: `${color}22` }}
		>
			{readOnly ? (
				<div
					role="img"
					aria-label={`${fullLabel} — ${stageLabel}`}
					className={`flex w-full flex-1 flex-col items-center pb-1.5 ${touch ? "gap-1.5 pt-2" : "gap-1 pt-1.5"}`}
				>
					{face}
				</div>
			) : (
				<Tooltip content={fullLabel} detail={`${stageLabel} · ${t("task.moveTo")}`}>
					<button
						ref={menuTriggerRef}
						type="button"
						onClick={onOpenMenu}
						disabled={disabled}
						aria-label={`${fullLabel} — ${stageLabel}. ${t("task.moveTo")}`}
						className={`flex w-full flex-1 flex-col items-center rounded-tl-none rounded-bl-none pb-1.5 transition-[filter] duration-150 ease-out hover:brightness-125 disabled:cursor-not-allowed disabled:opacity-60 motion-safe:active:scale-[0.97] ${touch ? "gap-1.5 pt-2" : "gap-1 pt-1.5"}`}
					>
						{face}
					</button>
				</Tooltip>
			)}

			{!readOnly && canComplete && (
				<RailMoveButton
					testId="task-card-quick-complete"
					label={t("pipeline.completeTooltip")}
					busy={completing}
					touch={touch}
					last={!showCancel}
					tone="success"
					onClick={onComplete}
				>
					<CompleteCheckIcon className={RAIL_GLYPH_CLASS} />
				</RailMoveButton>
			)}
			{showCancel && (
				<RailMoveButton
					testId="task-card-quick-cancel"
					label={t("pipeline.cancelTooltip")}
					busy={cancelling}
					touch={touch}
					last
					tone="danger"
					onClick={onCancel}
				>
					<CancelCrossIcon className={RAIL_GLYPH_CLASS} />
				</RailMoveButton>
			)}
		</div>
	);
}

const RAIL_GLYPH_CLASS = "h-3.5 w-3.5";

function CancelCrossIcon({ className }: { className?: string }) {
	return (
		<svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<path d="M18 6 6 18M6 6l12 12" />
		</svg>
	);
}

const RAIL_TONE = {
	success: { text: "text-success", hover: "hover:bg-success/20", busy: "bg-success/25", ring: "border-success/30 border-t-success" },
	danger: { text: "text-fg-3 hover:text-danger", hover: "hover:bg-danger/15", busy: "bg-danger/15 text-danger", ring: "border-danger/30 border-t-danger" },
} as const;

/** One terminal move on the rail. `last` takes the card's bottom-left radius. */
function RailMoveButton({
	testId,
	label,
	busy,
	touch,
	last,
	tone,
	onClick,
	children,
}: {
	testId: string;
	label: string;
	busy: boolean;
	touch: boolean;
	last: boolean;
	tone: keyof typeof RAIL_TONE;
	onClick?: (e: React.MouseEvent) => void;
	children: React.ReactNode;
}) {
	const c = RAIL_TONE[tone];
	const glyphFade = `absolute inset-0 transition-[opacity,transform,filter] duration-300 ease-[cubic-bezier(0.2,0,0,1)] ${busy ? "opacity-0 scale-[0.25] blur-[4px]" : "opacity-100 scale-100 blur-0"}`;
	return (
		<Tooltip content={label} disabled={busy}>
			<button
				data-testid={testId}
				type="button"
				onClick={onClick}
				disabled={busy}
				aria-label={label}
				className={`task-anim flex w-full flex-shrink-0 items-center justify-center ${last ? "rounded-bl-[0.6875rem]" : ""} ${c.text} transition-[opacity,color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] ${touch ? "h-11" : "h-7"} ${
					busy ? `${c.busy} opacity-100` : `opacity-70 ${c.hover} hover:opacity-100`
				}`}
			>
				{/* Both glyphs stay mounted and cross-fade — a hard swap on a
				    12px target reads as a flicker. The hidden spinner must not spin:
				    on WebKitGTK it repainted every frame (issue #1949). */}
				<span className="relative flex h-3.5 w-3.5 items-center justify-center">
					<span
						className={`absolute inset-0 h-3.5 w-3.5 rounded-full border-2 ${c.ring} transition-[opacity,transform,filter] duration-300 ease-[cubic-bezier(0.2,0,0,1)] ${busy ? "animate-spin opacity-100 scale-100 blur-0" : "opacity-0 scale-[0.25] blur-[4px]"}`}
					/>
					<span className={`${glyphFade} flex items-center justify-center`}>{children}</span>
				</span>
			</button>
		</Tooltip>
	);
}
