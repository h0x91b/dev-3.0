import { wallClockInZone, zonedTimeToUtc } from "../shared/rrule";
import type { Task } from "../shared/types";

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

// Codex 0.178 also reports usage_limit_exceeded for billing and unsupported plans.
// Match its usage-window sentence before the notification truncates the retry time.
export function turnUsageLimit(agent: "codex" | "claude", raw: string, now = new Date()): Task["turnLimit"] {
	const message = raw.trim();
	const codex = agent === "codex";
	const hit = codex
		? /^You['’]ve hit your usage limit(?:\.| for )/i
		: /^You['’]ve hit your (?:[^\n·]* )?limit\b/i;
	if (!hit.test(message)) return undefined;

	const retry = codex ? /try again at (.+?)\.?$/i.exec(message) : /resets (.+?)(?: \(([^)]+)\))?$/i.exec(message);
	if (!retry) return {};
	const clock = /^(?:([a-z]{3}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(1[0-2]|[1-9]):([0-5]\d)\s*(am|pm)$/i.exec(retry[1]);
	if (!clock) return {};
	const [, monthName, date, fullYear, hours, minutes, period] = clock;
	const zone = retry[2] || Intl.DateTimeFormat().resolvedOptions().timeZone;
	try {
		const today = wallClockInZone(now, zone);
		const year = fullYear ? Number(fullYear) : today.year;
		const month = monthName ? MONTHS.indexOf(monthName.toLowerCase()) + 1 : today.month;
		const day = date ? Number(date) : today.day;
		const hour = Number(hours) % 12 + (period.toLowerCase() === "pm" ? 12 : 0);
		const reset = zonedTimeToUtc(year, month, day, hour, Number(minutes), zone);
		const local = wallClockInZone(reset, zone);
		if (local.month !== month || local.day !== day || local.hour !== hour || reset <= now) return {};
		return { resetsAt: reset.getTime() };
	} catch {
		// An unrecognized timezone must not discard the failure.
		return {};
	}
}
