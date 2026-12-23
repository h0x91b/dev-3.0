import type { KeyboardEvent } from "react";
import { allowedStop, type LimitRange, limitStops } from "./context-limits";

interface LimitSliderProps {
	id: string;
	value: number;
	/** The number it opened on: a stop of its own, so an exact default can be put back. */
	start: number;
	/** The model's maximum: the end of every slider, so the four read on one scale. */
	most: number;
	/** What the neighbouring limits leave. */
	range: LimitRange;
	valueText: string;
	describedBy: string;
	/** A pointer took hold of it. */
	onGrab: () => void;
	onChange: (value: number) => void;
	testId: string;
}

/** A stop's centre, the thumb's radius in from each end, as the browser places its own thumb. */
const at = (value: number, most: number) => `calc(0.5rem + (100% - 1rem) * ${Math.min(1, value / most)})`;

/** One token limit: a browser range input, unseen, over the dev3 track. It moves through stops and halts at its neighbours. */
export function LimitSlider({ id, value, start, most, range, valueText, describedBy, onGrab, onChange, testId }: LimitSliderProps) {
	const stops = limitStops(most, [start, value]);
	const index = stops.indexOf(value);
	const go = (wanted: number) => {
		const next = allowedStop(stops, wanted, range, value);
		if (next !== value) onChange(next);
	};
	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		const by = { ArrowRight: 1, ArrowUp: 1, PageUp: 10, ArrowLeft: -1, ArrowDown: -1, PageDown: -10, Home: -stops.length, End: stops.length }[e.key];
		if (by === undefined) return;
		// The kit's panel moves focus on Up/Down: run first (capture) and keep the key from it.
		e.preventDefault();
		e.stopPropagation();
		go(stops[Math.min(stops.length - 1, Math.max(0, index + by))]);
	};
	return (
		<div className="relative h-7 max-sm:h-[44px] [@media(pointer:coarse)]:h-[44px]">
			<input
				id={id}
				type="range"
				min={0}
				max={stops.length - 1}
				step={1}
				value={index}
				aria-valuetext={valueText}
				aria-describedby={describedBy}
				onChange={(e) => go(stops[Number(e.target.value)])}
				onPointerDown={onGrab}
				onKeyDownCapture={onKeyDown}
				className="peer absolute inset-0 !m-0 !h-full !w-full cursor-pointer touch-pan-y !p-0 opacity-0"
				data-testid={testId}
			/>
			<span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-edge" />
			{/* The part its neighbours leave open, brighter: it says why the thumb stops. */}
			{range.max > range.min && (
				<span aria-hidden="true" className="pointer-events-none absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-fg-3/60" style={{ insetInlineStart: at(range.min, most), insetInlineEnd: `calc(100% - ${at(range.max, most)})` }} />
			)}
			<span aria-hidden="true" className="pointer-events-none absolute start-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-accent" style={{ width: at(value, most) }} />
			<span
				aria-hidden="true"
				className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent bg-elevated shadow-[0_1px_3px_rgb(var(--dev3-shadow)/0.25)] transition-transform duration-150 ease-[cubic-bezier(0.2,0,0,1)] peer-active:scale-[0.96] peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-elevated motion-reduce:transition-none rtl:translate-x-1/2"
				style={{ insetInlineStart: at(value, most) }}
				data-testid={`${testId}-thumb`}
			/>
		</div>
	);
}
