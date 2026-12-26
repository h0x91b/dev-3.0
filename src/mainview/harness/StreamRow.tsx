import { HarnessIcon } from "./HarnessIcon";
import { USER_WORDS_ATTR } from "./user-jump";
import type { ReactNode } from "react";
import Tooltip from "../components/Tooltip";
import { type TranslationKey, useLocale, useT } from "../i18n";

/** Who a row speaks for: the gutter names it, so a stream with no bubbles still reads as a conversation. */
export type RowGlyph = "you" | "agent" | "coordinator" | "peer" | "subagent" | "command" | "dev3";

// Literal classes, never built from a prefix: Tailwind only generates what it reads in the source.
// One rail column carries every row's mark; from a 40rem pane a time column sits before it (bible §12.3).
// timeline.css draws the rail itself at the rail column's centre, so the two stay in step.
const ROW = "harness-row grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2 [@container(min-width:40rem)]:grid-cols-[2.75rem_1.5rem_minmax(0,1fr)] [@container(min-width:40rem)]:gap-x-3";
const CONTENT = "col-start-2 row-start-1 min-w-0 [@container(min-width:40rem)]:col-start-3";
const TIME = "col-start-1 row-start-1 hidden whitespace-nowrap pt-1 text-end text-micro leading-tight tabular-nums text-fg-2 [@container(min-width:40rem)]:block";
const RAIL = "col-start-1 row-start-1 flex justify-center pt-0.5 [@container(min-width:40rem)]:col-start-2";

const BADGE_CLASS: Record<RowGlyph, string> = {
	you: "bg-role-user/15 text-role-user",
	agent: "bg-role-agent/15 text-role-agent",
	coordinator: "bg-role-coordinator/15 text-role-coordinator",
	peer: "bg-agent/15 text-agent",
	subagent: "bg-agent/15 text-agent",
	command: "bg-fg/10 text-fg-2",
	dev3: "bg-fg/10 text-fg-2",
};

const SPEAKER_ICON = { you: "user", agent: "bot", coordinator: "network", peer: "users", subagent: "bot", command: "terminal" } as const;

const BADGE_NAME: Record<RowGlyph, TranslationKey> = {
	you: "harness.you",
	agent: "harness.agent",
	coordinator: "createTask.taskTypeCoordinator",
	peer: "harness.peerAgent",
	subagent: "harnessSubagent.kind",
	command: "harnessCommand.kind",
	dev3: "harness.systemName",
};

/** The speaker's mark beside a queued message. Hidden from screen readers: the message names its sender. */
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

/** What a row's mark on the rail stands for: who spoke, or for the agent, whether it acted or answered. */
export type RowMark = RowGlyph | "actions" | "answer";

const MARK: Record<RowMark, { icon: Parameters<typeof HarnessIcon>[0]["name"]; tone: string; name: TranslationKey }> = {
	you: { icon: "user", tone: "bg-role-user/15 text-role-user", name: "harness.you" },
	agent: { icon: "bot", tone: "bg-role-agent/15 text-role-agent", name: "harness.agent" },
	answer: { icon: "message-square-text", tone: "bg-role-agent/15 text-role-agent", name: "harness.timelineAnswer" },
	actions: { icon: "terminal", tone: "bg-success/15 text-success", name: "harness.timelineActions" },
	coordinator: { icon: "network", tone: "bg-role-coordinator/15 text-role-coordinator", name: "createTask.taskTypeCoordinator" },
	peer: { icon: "users", tone: "bg-agent/15 text-agent", name: "harness.peerAgent" },
	subagent: { icon: "bot", tone: "bg-agent/15 text-agent", name: "harnessSubagent.kind" },
	command: { icon: "terminal", tone: "bg-fg/10 text-fg-2", name: "harnessCommand.kind" },
	dev3: { icon: "bell", tone: "bg-fg/10 text-fg-2", name: "harness.systemName" },
};

/** The rail mark a row shows: a person or another sender as is, the agent by what its row holds. */
export function rowMark(glyph: RowGlyph | null | undefined, phase: "actions" | "answer" | undefined): RowMark | null {
	if (glyph && glyph !== "agent") return glyph;
	return phase ?? glyph ?? null;
}

/** A row's mark on the rail: an icon that names its speaker or step on hover and on keyboard focus. */
function RailMark({ mark, time }: { mark: RowMark; time: string | null }) {
	const t = useT();
	const { icon, tone, name } = MARK[mark];
	const label = t(name);
	return (
		<Tooltip content={label} detail={time ?? undefined} placement="right">
			<span
				role="img"
				tabIndex={0}
				aria-label={label}
				className={`grid size-6 shrink-0 select-none place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent ${tone}`}
				data-testid="harness-row-mark"
				data-mark={mark}
			>
				<HarnessIcon name={icon} className="size-3.5" />
			</span>
		</Tooltip>
	);
}

// Chat times read on a 24-hour clock in every locale, English included: 00:05 and 12:05, never 12:05 AM/PM.
const clocks = new Map<string, Record<"minute" | "second" | "day" | "dated" | "datedYear" | "full", Intl.DateTimeFormat>>();

function clockFor(locale: string) {
	let clock = clocks.get(locale);
	if (!clock) {
		clock = {
			minute: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
			second: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }),
			day: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
			dated: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
			datedYear: new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
			full: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium", hourCycle: "h23" }),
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

/** A time in a list that spans days: today's alone, else with its day, and with the year when that is not this one. */
export function clockDated(at: string | null | undefined, locale: string): { iso: string; label: string; full: string } | null {
	const date = dateOf(at);
	if (!date) return null;
	const clock = clockFor(locale);
	const now = new Date();
	const format = date.toDateString() === now.toDateString() ? clock.minute : date.getFullYear() === now.getFullYear() ? clock.dated : clock.datedYear;
	return { iso: date.toISOString(), label: format.format(date), full: clock.full.format(date) };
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
 * One row of the conversation stream: the time, one mark on the rail for who spoke or what the agent did, then the
 * content. The row reads its width from the nearest `[container-type:inline-size]` ancestor, the transcript column.
 * `at` is a string, not a formatted time, so the memoized messages that pass it on keep their props equal.
 * `entries`: the ids of the stored messages it shows, space-separated: several when a step's messages share a row.
 * `userWords`: the human wrote it, so the jumps between their messages stop here.
 * The gutter follows the content in the DOM, so a screen reader meets a message's heading before its time.
 */
export function StreamRow({ at, day = false, glyph, phase, entries, userWords = false, className = "", children }: { className?: string; entries?: string; userWords?: boolean; phase?: "actions" | "answer"; at?: string | null; day?: boolean; glyph?: RowGlyph | null; children: ReactNode }) {
	const [locale] = useLocale();
	const date = dateOf(at);
	const mark = rowMark(glyph, phase);
	return (
		<div className={`${ROW} ${className}`} data-phase={glyph === "you" ? "you" : phase} data-mark={mark ?? undefined} data-entry-id={entries} {...(userWords ? { [USER_WORDS_ATTR]: "" } : {})} data-testid="harness-stream-row">
			<div className={CONTENT}>{children}</div>
			{date && <RowTimeLabel at={date} day={day} />}
			{mark && (
				<div className={RAIL}>
					<RailMark mark={mark} time={date ? clockFor(locale).full.format(date) : null} />
				</div>
			)}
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
