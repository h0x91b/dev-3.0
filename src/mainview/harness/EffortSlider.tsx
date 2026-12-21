import { type KeyboardEvent, type PointerEvent, type Ref, useEffect, useRef, useState } from "react";
import { HARNESS_THINKING_LEVELS, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { effortLabelKey } from "./effort-labels";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

interface EffortSliderProps {
	/** What the model offers; shown lowest to highest whatever order they came in. */
	levels: readonly HarnessThinkingLevel[];
	/** The pick; null is Default, which the slider shows with no thumb. A level the model lacks reads as Default. */
	value: HarnessThinkingLevel | null;
	onChange: (level: HarnessThinkingLevel | null) => void;
	titleId: string;
	sliderRef?: Ref<HTMLDivElement>;
}

/** How long a pick may wait for its saved level before the slider shows the saved one again (a failed save). */
const PENDING_MS = 3000;

/** Steps from Default start here: the model's medium, else its middle level. */
function anchorOf(levels: readonly HarnessThinkingLevel[]): number {
	const medium = levels.indexOf("medium");
	return medium >= 0 ? medium : Math.floor((levels.length - 1) / 2);
}

/** A step's centre: the thumb's radius in from each end, so the thumb never leaves the track. */
const at = (index: number, count: number) => `calc(0.5rem + (100% - 1rem) * ${count > 1 ? index / (count - 1) : 0})`;

/**
 * The composer's effort control: one stepped slider from the model's lowest level to its highest, labelled at both
 * ends, the pick named above it. Default (the account's own level) is no step of its own: it has a Reset beside the
 * title, and the slider then shows no thumb (`decisions/2026/12/21/chat-account-switch.md`).
 */
export function EffortSlider({ levels, value, onChange, titleId, sliderRef }: EffortSliderProps) {
	const t = useT();
	const steps = [...levels].sort((a, b) => HARNESS_THINKING_LEVELS.indexOf(a) - HARNESS_THINKING_LEVELS.indexOf(b));
	// The saved level comes back over RPC; until it does, the last pick leads, or held arrow keys would lose steps.
	const [pending, setPending] = useState<{ level: HarnessThinkingLevel | null } | null>(null);
	useEffect(() => {
		if (pending && pending.level === value) setPending(null);
	}, [pending, value]);
	useEffect(() => {
		if (!pending) return;
		const giveUp = setTimeout(() => setPending(null), PENDING_MS);
		return () => clearTimeout(giveUp);
	}, [pending]);
	const current = pending ? pending.level : value;
	const picked = current === null ? -1 : steps.indexOf(current);
	// Keys that land before React re-renders still step from the newest pick.
	const latest = useRef(current);
	latest.current = current;
	// While a pointer drags, the thumb follows it and the pick is sent once, on release.
	const [dragging, setDragging] = useState<number | null>(null);
	const shown = dragging ?? picked;
	const last = steps.length - 1;
	const valueText = t(effortLabelKey(shown >= 0 ? steps[shown] : null));

	const pick = (index: number | null) => {
		const level = index === null ? null : steps[index];
		if (level === latest.current) return;
		latest.current = level;
		setPending({ level });
		onChange(level);
	};
	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		const index = latest.current === null ? -1 : steps.indexOf(latest.current);
		const from = index >= 0 ? index : null;
		const anchor = anchorOf(steps);
		const next: Record<string, () => number | null> = {
			ArrowRight: () => (from === null ? anchor : Math.min(last, from + 1)),
			ArrowUp: () => (from === null ? anchor : Math.min(last, from + 1)),
			PageUp: () => (from === null ? anchor : Math.min(last, from + 1)),
			ArrowLeft: () => (from === null ? anchor : Math.max(0, from - 1)),
			ArrowDown: () => (from === null ? anchor : Math.max(0, from - 1)),
			PageDown: () => (from === null ? anchor : Math.max(0, from - 1)),
			Home: () => 0,
			End: () => last,
			Delete: () => null,
			Backspace: () => null,
		};
		const step = next[e.key];
		if (!step) return;
		// The kit's panel moves focus on Up/Down: run first (capture) and keep the key from it, as the model radios do.
		e.preventDefault();
		e.stopPropagation();
		pick(step());
	};
	const nearest = (e: PointerEvent<HTMLDivElement>) => {
		const box = e.currentTarget.getBoundingClientRect();
		const inset = 8;
		const ratio = Math.min(1, Math.max(0, (e.clientX - box.left - inset) / Math.max(1, box.width - inset * 2)));
		return Math.round((getComputedStyle(e.currentTarget).direction === "rtl" ? 1 - ratio : ratio) * last);
	};

	return (
		<div className="flex flex-col" data-testid="harness-effort">
			<div className="flex min-h-[28px] items-center gap-2 pe-1.5">
				<div className="popover-title" id={titleId}>{t("harness.effort")}</div>
				<span className={`ms-auto text-xs tabular-nums ${picked >= 0 ? "font-medium text-fg" : "text-fg-2"}`} aria-hidden="true" data-testid="harness-effort-value">
					{valueText}
				</span>
				{current !== null && (
					<button
						type="button"
						data-popover-keep-open
						onClick={() => pick(null)}
						title={t("harness.effortResetTitle")}
						className={`ghost !min-h-[24px] !w-auto shrink-0 !rounded-md !px-1.5 !py-0.5 !text-xs text-fg-2 hover:text-fg ${POPOVER_TOUCH_TARGET}`}
						data-testid="harness-effort-reset"
					>
						{t("harness.effortReset")}
					</button>
				)}
			</div>
			<div
				ref={sliderRef}
				role="slider"
				tabIndex={0}
				aria-labelledby={titleId}
				aria-valuemin={0}
				aria-valuemax={last}
				aria-valuenow={shown >= 0 ? shown : anchorOf(steps)}
				aria-valuetext={valueText}
				aria-orientation="horizontal"
				onKeyDownCapture={onKeyDown}
				onPointerDown={(e) => {
					if (e.button !== 0) return;
					e.currentTarget.setPointerCapture(e.pointerId);
					e.currentTarget.focus();
					setDragging(nearest(e));
				}}
				onPointerMove={(e) => {
					if (dragging !== null) setDragging(nearest(e));
				}}
				onPointerUp={(e) => {
					if (dragging === null) return;
					const index = nearest(e);
					setDragging(null);
					pick(index);
				}}
				onPointerCancel={() => setDragging(null)}
				className="group relative mx-2.5 h-8 cursor-pointer touch-none select-none rounded-md max-sm:h-[44px] [@media(pointer:coarse)]:h-[44px]"
				data-testid="harness-effort-slider"
			>
				<span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-edge" />
				{shown >= 0 && (
					<span
						aria-hidden="true"
						className="absolute start-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-accent transition-[width] duration-150 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
						style={{ width: at(shown, steps.length) }}
					/>
				)}
				{steps.map((level, index) => (
					<span
						key={level}
						aria-hidden="true"
						className={`absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full rtl:translate-x-1/2 ${shown >= 0 && index <= shown ? "bg-accent" : "bg-fg-3/60"}`}
						style={{ insetInlineStart: at(index, steps.length) }}
					/>
				))}
				{shown >= 0 && (
					<span
						aria-hidden="true"
						className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent bg-elevated shadow-[0_1px_3px_rgb(var(--dev3-shadow)/0.25)] transition-[inset-inline-start,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] group-active:scale-[0.96] motion-reduce:transition-none rtl:translate-x-1/2"
						style={{ insetInlineStart: at(shown, steps.length) }}
						data-testid="harness-effort-thumb"
					/>
				)}
			</div>
			<div aria-hidden="true" className="mx-2.5 mb-1.5 mt-1.5 flex justify-between gap-2 text-micro text-fg-2">
				<span className="truncate">{t(effortLabelKey(steps[0]))}</span>
				<span className="truncate text-end">{t(effortLabelKey(steps[last]))}</span>
			</div>
		</div>
	);
}
