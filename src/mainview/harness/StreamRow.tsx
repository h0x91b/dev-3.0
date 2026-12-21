import { HarnessIcon } from "./HarnessIcon";
import type { ReactNode } from "react";
import { type TranslationKey, useLocale, useT } from "../i18n";

/** Who a row speaks for: the gutter names it, so a stream with no bubbles still reads as a conversation. */
export type RowGlyph = "you" | "agent" | "coordinator" | "peer" | "dev3";

// Literal classes, never built from a prefix: Tailwind only generates what it reads in the source.
// Below a 40rem pane the gutter keeps only the badge (bible §12.3), wide enough for its longest word.
const ROW = "grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-2 [@container(min-width:40rem)]:grid-cols-[3.75rem_minmax(0,1fr)] [@container(min-width:40rem)]:gap-x-3";
const TIME = "hidden whitespace-nowrap text-micro tabular-nums text-fg-2 [@container(min-width:40rem)]:block";

const BADGE_CLASS: Record<RowGlyph, string> = {
	you: "bg-role-user/15 text-role-user",
	agent: "bg-role-agent/15 text-role-agent",
	coordinator: "bg-role-coordinator/15 text-role-coordinator",
	peer: "bg-agent/15 text-agent",
	dev3: "bg-fg/10 text-fg-2",
};

const SPEAKER_ICON = { you: "user", agent: "bot", coordinator: "network", peer: "users" } as const;

const BADGE_NAME: Record<RowGlyph, TranslationKey> = {
	you: "harness.you",
	agent: "harness.agent",
	coordinator: "createTask.taskTypeCoordinator",
	peer: "harness.peerAgent",
	dev3: "harness.systemName",
};

/** The speaker's mark in the gutter. Hidden from screen readers: each message names its speaker in a heading. */
export function SpeakerBadge({ kind }: { kind: RowGlyph }) {
	const t = useT();
	return (
		<span
			aria-hidden="true"
			title={t(BADGE_NAME[kind])}
			className={`inline-flex h-5 min-w-5 shrink-0 select-none items-center justify-center rounded-md px-1 text-dense font-bold uppercase leading-none tracking-wide ${BADGE_CLASS[kind]}`}
			data-testid="harness-row-glyph"
			data-glyph={kind}
		>
			{kind === "dev3" ? t("harness.badgeSystem") : <HarnessIcon name={SPEAKER_ICON[kind]} className="size-5" />}
		</span>
	);
}

const clocks = new Map<string, { minute: Intl.DateTimeFormat; second: Intl.DateTimeFormat; day: Intl.DateTimeFormat; full: Intl.DateTimeFormat }>();

function clockFor(locale: string) {
	let clock = clocks.get(locale);
	if (!clock) {
		clock = {
			minute: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }),
			second: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
			day: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
			full: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }),
		};
		clocks.set(locale, clock);
	}
	return clock;
}

/** A message's time for a tab's name, or null for a missing or bad one: to the second, so two sent within a minute read apart (review 2693 n1). */
export function clockSecond(at: string | null | undefined, locale: string): string | null {
	const date = dateOf(at);
	return date ? clockFor(locale).second.format(date) : null;
}

/** A time as the gutter shows it, with its full date for a tooltip; null for a missing or bad one. */
export function clockMinute(at: string | null | undefined, locale: string): { iso: string; minute: string; full: string } | null {
	const date = dateOf(at);
	if (!date) return null;
	const clock = clockFor(locale);
	return { iso: date.toISOString(), minute: clock.minute.format(date), full: clock.full.format(date) };
}

function dateOf(at: string | null | undefined): Date | null {
	const date = at ? new Date(at) : null;
	return date && !Number.isNaN(date.getTime()) ? date : null;
}

function RowTimeLabel({ at, day }: { at: Date; day: boolean }) {
	const [locale] = useLocale();
	const clock = clockFor(locale);
	return (
		<time dateTime={at.toISOString()} title={clock.full.format(at)} className={TIME} data-testid="harness-row-time">
			{day && (
				<span className="block font-medium" data-testid="harness-row-day">
					{clock.day.format(at)}
				</span>
			)}
			{clock.minute.format(at)}
		</time>
	);
}

/**
 * One row of the conversation stream (direction C): a gutter with the time and who spoke, then the content.
 * The row reads its width from the nearest `[container-type:inline-size]` ancestor, the transcript column.
 * `at` is a string, not a formatted time, so the memoized messages that pass it on keep their props equal.
 * The gutter follows the content in the DOM, so a screen reader meets a message's heading before its time.
 */
export function StreamRow({ at, day = false, glyph, phase, children }: { phase?: "actions" | "answer"; at?: string | null; day?: boolean; glyph?: RowGlyph | null; children: ReactNode }) {
	const date = dateOf(at);
	return (
		<div className={`harness-row ${ROW}`} data-phase={glyph === "you" ? "you" : phase} data-testid="harness-stream-row">
			<div className="col-start-2 row-start-1 min-w-0">{children}</div>
			<div className="col-start-1 row-start-1 flex flex-col items-end gap-1 pt-0.5">
				{date && <RowTimeLabel at={date} day={day} />}
				{glyph && <SpeakerBadge kind={glyph} />}
			</div>
		</div>
	);
}

/** The time a row shows in its gutter; `day` adds the date, on the first time of a day other than the last one shown. */
export interface GutterTime {
	at: string;
	day: boolean;
}

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/**
 * Which rows of one render show their time: a row shows it only when its minute differs from the last one
 * shown, so a burst of activity reads as one moment. The first time shown carries its date unless it is today.
 * Call it in render order and spread the result into the row's props (it stays primitive for memoized rows).
 */
export function gutterTimes(now = new Date()): (at: string | null | undefined) => GutterTime | null {
	let lastDay = dayKey(now);
	let lastMinute = "";
	return (at) => {
		const date = dateOf(at);
		if (!date) return null;
		const day = dayKey(date);
		const minute = `${day} ${date.getHours()}:${date.getMinutes()}`;
		if (minute === lastMinute) return null;
		const newDay = day !== lastDay;
		lastMinute = minute;
		lastDay = day;
		return { at: at as string, day: newDay };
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
