import { wallClockInZone, zonedTimeToUtc } from "../shared/rrule";
import type { Task } from "../shared/types";

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

// Codex 0.178 also reports usage_limit_exceeded for billing and unsupported plans.
// Match its usage-window sentence before the notification truncates the retry time.
export function turnUsageLimit(agent: "codex" | "claude", raw: string, now = new Date()): Task["turnLimit"] {
	const codex = agent === "codex";
	const message = codex ? raw.trim() : raw.trimStart().split(/\r?\n/, 1)[0].trimEnd();
	const hit = codex
		? /^You['’]ve hit your usage limit(?:\.| for )/i
		: /^You['’]ve hit your (?:[^\n·]* )?limit\b/i;
	const extraUsage = !codex && /^You['’]re out of extra usage · resets /i.test(message);
	if (!hit.test(message) && !extraUsage) return undefined;

	const unknown = extraUsage ? undefined : {};
	const retry = codex ? /try again at (.+?)\.?$/i.exec(message) : /resets (.+?)(?: \(([^)]+)\))?$/i.exec(message);
	if (!retry) return unknown;
	const datePrefix = codex
		? /^([a-z]{3}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) /i
		: /^([a-z]{3}) (\d{1,2})(?: at |, )/i;
	const date = datePrefix.exec(retry[1]);
	const clock = /^(1[0-2]|[1-9])(?::([0-5]\d))?\s*(am|pm)$/i.exec(retry[1].slice(date?.[0].length));
	if (!clock || (codex && !clock[2])) return unknown;
	const [, hours, minutes = "0", period] = clock;
	const zone = retry[2] || Intl.DateTimeFormat().resolvedOptions().timeZone;
	try {
		const today = wallClockInZone(now, zone);
		let { year, month, day } = today;
		const hour = Number(hours) % 12 + (period.toLowerCase() === "pm" ? 12 : 0);
		if (date) {
			month = MONTHS.indexOf(date[1].toLowerCase()) + 1;
			day = Number(date[2]);
			if (codex) year = Number(date[3]);
			else if (today.month === 12 && month === 1) year++;
		} else if (!codex && hour === 0 && Number(minutes) === 0) {
			// A bare midnight means the next local midnight.
			const tomorrow = new Date(Date.UTC(year, month - 1, day + 1));
			year = tomorrow.getUTCFullYear();
			month = tomorrow.getUTCMonth() + 1;
			day = tomorrow.getUTCDate();
		}
		const reset = zonedTimeToUtc(year, month, day, hour, Number(minutes), zone);
		const local = wallClockInZone(reset, zone);
		if (local.month !== month || local.day !== day || local.hour !== hour || reset <= now) return unknown;
		return { resetsAt: reset.getTime() };
	} catch {
		// An unrecognized timezone must not discard the failure.
		return unknown;
	}
}
