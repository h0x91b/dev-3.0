/** Small controls of the Context tab's own cards. */
import type { ReactNode } from "react";
import { HarnessIcon } from "../harness/HarnessIcon";

/** To a card of this tab, and the focus with it. */
export function jumpTo(id: string): void {
	const target = document.getElementById(id);
	target?.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
	target?.focus({ preventScroll: true });
}

export const RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";
/** A finger gets 44px (bible §12); in px, since the app scales rem down on a phone. */
const TOUCH = "max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";

export function PinGlyph({ on }: { on: boolean }) {
	return (
		<svg viewBox="0 0 24 24" aria-hidden="true" className="size-3.5" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<path d="M12 17v5" />
			<path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
		</svg>
	);
}

export function Switch({ on, label, disabled, onToggle, testId }: { on: boolean; label: string; disabled?: boolean; onToggle: () => void; testId?: string }) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={on}
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={onToggle}
			data-testid={testId}
			className={`flex h-7 w-10 shrink-0 items-center justify-center rounded-md ${TOUCH} ${RING} disabled:cursor-not-allowed disabled:opacity-40`}
		>
			<span className={`relative h-4 w-7 rounded-full transition-colors duration-150 ${on ? "bg-accent" : "bg-raised-hover shadow-[inset_0_0_0_1px_rgb(var(--border-active))]"}`}>
				<span className={`absolute left-0.5 top-0.5 size-3 rounded-full transition-transform duration-150 ${on ? "translate-x-3 bg-white" : "bg-fg-3"}`} />
			</span>
		</button>
	);
}

/** A text button at the end of a row. `label` names what it acts on when the visible word alone does not. */
export function Act({ children, label, onClick, tone = "accent", disabled, pressed, testId }: { children: ReactNode; label?: string; onClick: () => void; tone?: "accent" | "quiet"; disabled?: boolean; pressed?: boolean; testId?: string }) {
	return (
		<button
			type="button"
			aria-label={label}
			aria-pressed={pressed}
			disabled={disabled}
			onClick={onClick}
			data-testid={testId}
			className={`flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-xs font-medium transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.96] hover:bg-raised-hover ${TOUCH} ${RING} ${tone === "accent" ? "text-accent hover:text-accent-emphasis" : "text-fg-2 hover:text-fg"} disabled:pointer-events-none disabled:text-fg-3`}
		>
			{children}
		</button>
	);
}

/** The Section card with a focusable anchor, so the summary's rows can jump to it. */
export function Card({ id, title, meta, testId, children }: { id: string; title: string; meta?: ReactNode; testId: string; children: ReactNode }) {
	return (
		<section id={id} aria-labelledby={`${id}-title`} tabIndex={-1} className="scroll-mt-3 rounded-xl bg-glass-card px-3.5 py-3 shadow-[0_0_0_1px_rgb(var(--border-default)/0.55)] outline-none" data-testid={testId}>
			<div className="mb-2 flex items-baseline gap-2">
				<h3 id={`${id}-title`} className="min-w-0 flex-1 truncate text-micro font-bold uppercase tracking-[0.07em] text-fg-2">{title}</h3>
				{meta && <span className="shrink-0 text-micro tabular-nums text-fg-3">{meta}</span>}
			</div>
			<div className="flex flex-col text-sm-plus text-fg">{children}</div>
		</section>
	);
}

export function Filter<T extends string>({ value, options, onChange, label }: { value: T; options: [id: T, text: string, count: number][]; onChange: (value: T) => void; label: string }) {
	return (
		<div role="group" aria-label={label} className="flex flex-wrap gap-1">
			{options.map(([id, text, count]) => (
				<button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)} className={`h-7 rounded-md px-2 text-xs ${TOUCH} ${RING} ${value === id ? "bg-accent/15 font-medium text-accent-emphasis" : "text-fg-2 hover:bg-raised-hover hover:text-fg"}`}>
					{text} <span className="tabular-nums">{count}</span>
				</button>
			))}
		</div>
	);
}

export function SearchBox({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
	return (
		<label className={`flex h-8 min-w-0 items-center gap-2 rounded-lg bg-base/40 px-2.5 shadow-[inset_0_0_0_1px_rgb(var(--border-default)/0.7)] focus-within:shadow-[inset_0_0_0_1px_rgb(var(--accent))] ${TOUCH}`}>
			<HarnessIcon name="search" className="size-3.5 shrink-0 text-fg-3" />
			<input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} className="min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-3" />
		</label>
	);
}

/** The head of a row that opens in place. */
export function RowToggle({ open, onToggle, controls, children, testId }: { open: boolean; onToggle: () => void; controls: string; children: ReactNode; testId?: string }) {
	return (
		<button type="button" aria-expanded={open} aria-controls={controls} onClick={onToggle} data-testid={testId} className={`-ml-1.5 flex min-w-0 flex-1 items-start gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-raised-hover ${TOUCH} ${RING}`}>
			<HarnessIcon name="chevron-right" className={`mt-1 size-3 shrink-0 text-fg-3 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
			<span className="min-w-0 flex-1">{children}</span>
		</button>
	);
}

export function Note({ children, testId, tone = "warning" }: { children: ReactNode; testId?: string; tone?: "warning" | "plain" }) {
	return <p className={`mb-2 rounded-lg px-2.5 py-2 text-xs text-fg-2 text-pretty ${tone === "warning" ? "bg-warning/10" : "bg-base/40"}`} data-testid={testId}>{children}</p>;
}
