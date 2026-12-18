import type { ReactNode } from "react";
import { AgentTrafficIcon } from "../components/HeaderIcons";
import { useLocale } from "../i18n";

/** Who a row speaks for: the gutter marks it, so a stream with no bubbles still reads as a conversation. */
export type RowGlyph = "you" | "agent" | "traffic";

// Literal classes, never built from a prefix: Tailwind only generates what it reads in the source.
// Below a 40rem pane the gutter keeps only the glyph (bible §12.3).
const ROW = "grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 [@container(min-width:40rem)]:grid-cols-[3.75rem_minmax(0,1fr)] [@container(min-width:40rem)]:gap-x-3";
const TIME = "hidden whitespace-nowrap text-micro tabular-nums text-fg-muted [@container(min-width:40rem)]:block";

const GLYPH_CLASS: Record<RowGlyph, string> = {
	you: "bg-accent/15 text-accent",
	agent: "bg-raised text-fg-2",
	traffic: "bg-agent/15 text-agent",
};

function Glyph({ kind }: { kind: RowGlyph }) {
	return (
		<span aria-hidden="true" className={`flex size-5 shrink-0 items-center justify-center rounded-md ${GLYPH_CLASS[kind]}`} data-testid="harness-row-glyph" data-glyph={kind}>
			{kind === "traffic" ? (
				<AgentTrafficIcon className="h-3 w-3" />
			) : (
				<svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
					{kind === "you" ? <path d="M8 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3.5 13.5c.6-2.3 2.3-3.5 4.5-3.5s3.9 1.2 4.5 3.5" /> : <path d="M8 2l1.4 4.6L14 8l-4.6 1.4L8 14l-1.4-4.6L2 8l4.6-1.4z" />}
				</svg>
			)}
		</span>
	);
}

const clocks = new Map<string, { minute: Intl.DateTimeFormat; full: Intl.DateTimeFormat }>();

function clockFor(locale: string) {
	let clock = clocks.get(locale);
	if (!clock) {
		clock = { minute: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }), full: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }) };
		clocks.set(locale, clock);
	}
	return clock;
}

function dateOf(at: string | null | undefined): Date | null {
	const date = at ? new Date(at) : null;
	return date && !Number.isNaN(date.getTime()) ? date : null;
}

function RowTimeLabel({ at }: { at: Date }) {
	const [locale] = useLocale();
	const clock = clockFor(locale);
	return (
		<time dateTime={at.toISOString()} title={clock.full.format(at)} className={TIME} data-testid="harness-row-time">
			{clock.minute.format(at)}
		</time>
	);
}

/**
 * One row of the conversation stream (direction C): a gutter with the time and who spoke, then the content.
 * The row reads its width from the nearest `[container-type:inline-size]` ancestor, the transcript column.
 * `at` is a string, not a formatted time, so the memoized messages that pass it on keep their props equal.
 */
export function StreamRow({ at, glyph, children }: { at?: string | null; glyph?: RowGlyph | null; children: ReactNode }) {
	const date = dateOf(at);
	return (
		<div className={ROW} data-testid="harness-stream-row">
			<div className="flex flex-col items-end gap-1 pt-0.5">
				{date && <RowTimeLabel at={date} />}
				{glyph && <Glyph kind={glyph} />}
			</div>
			<div className="min-w-0">{children}</div>
		</div>
	);
}

/**
 * Which rows of one render show their time: a row shows it only when its minute differs from the last one
 * shown, so a burst of activity reads as one moment. Call it in render order; it returns the time to show.
 */
export function gutterTimes(): (at: string | null | undefined) => string | null {
	let last = "";
	return (at) => {
		const date = dateOf(at);
		if (!date) return null;
		const minute = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()} ${date.getHours()}:${date.getMinutes()}`;
		if (minute === last) return null;
		last = minute;
		return at as string;
	};
}

/**
 * Who each row of one render names in its gutter: the user and other agents on every message, the agent
 * only where it starts speaking again. Call it in render order; `null` forgets the last speaker.
 */
export function gutterSpeakers(): (glyph: RowGlyph | null) => RowGlyph | null {
	let last: RowGlyph | null = null;
	return (glyph) => {
		const shown = glyph === "agent" && last === "agent" ? null : glyph;
		last = glyph;
		return shown;
	};
}
