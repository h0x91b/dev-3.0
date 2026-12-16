import { wallClockInZone, zonedTimeToUtc } from "../shared/rrule";
import type { Task } from "../shared/types";
import { createLogger } from "./logger";

const log = createLogger("usage-limit");
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const CLAUDE_SESSION_MS = 5 * 60 * 60 * 1000;

function firstLine(raw: string): string {
	return raw.trimStart().split(/\r?\n/, 1)[0].trimEnd();
}

// Codex 0.178 also reports usage_limit_exceeded for billing and unsupported plans.
export function codexUsageLimit(raw: string, now = new Date()): Task["usageLimit"] {
	const message = firstLine(raw);
	if (!/^You['’]ve hit your usage limit(?:\.| for )/i.test(message)) return undefined;
	const suffix = /try again at (.+?)\.?$/i.exec(message)?.[1];
	if (!suffix) return {};
	const dateMatch = /^([a-z]{3}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) /i.exec(suffix);
	const clockMatch = /^(1[0-2]|[1-9]):([0-5]\d)\s*(am|pm)$/i.exec(suffix.slice(dateMatch?.[0].length));
	return resetTime("codex", now, dateMatch, clockMatch);
}

export function claudeUsageLimit(raw: string, now = new Date()): Task["usageLimit"] {
	const message = firstLine(raw);
	if (!/^You['’]ve hit your (?:[^·]* )?limit\b/i.test(message)
		&& !/^You['’]re out of extra usage · resets /i.test(message)) return undefined;
	const retryMatch = /resets (.+?)(?: \(([^)]+)\))?$/i.exec(message);
	if (!retryMatch) return {};
	const [, suffix, zone] = retryMatch;
	const dateMatch = /^([a-z]{3}) (\d{1,2})(?: at |, )/i.exec(suffix);
	const clockMatch = /^(1[0-2]|[1-9])(?::([0-5]\d))?\s*(am|pm)$/i.exec(suffix.slice(dateMatch?.[0].length));
	return resetTime("claude", now, dateMatch, clockMatch, zone);
}

function resetTime(agent: "codex" | "claude", now: Date, dateMatch: RegExpExecArray | null, clockMatch: RegExpExecArray | null,
	zone = Intl.DateTimeFormat().resolvedOptions().timeZone): Task["usageLimit"] {
	if (!clockMatch) {
		log.warn("Unrecognized usage reset format", { agent });
		return {};
	}
	const [, hours, minutes = "0", period] = clockMatch;
	const hour = Number(hours) % 12 + (period.toLowerCase() === "pm" ? 12 : 0);
	const minute = Number(minutes);
	try {
		const today = wallClockInZone(now, zone);
		const overnight = agent === "claude" && !dateMatch && hour * 60 + minute <= today.hour * 60 + today.minute;
		let { year, month, day } = today;
		if (dateMatch) {
			month = MONTHS.indexOf(dateMatch[1].toLowerCase()) + 1;
			day = Number(dateMatch[2]);
			if (dateMatch[3]) year = Number(dateMatch[3]);
			else if (today.month === 12 && month === 1) year++;
		} else if (overnight) {
			// Advance the local calendar day even when a DST change shifts the UTC offset.
			const tomorrow = new Date(Date.UTC(year, month - 1, day + 1));
			year = tomorrow.getUTCFullYear();
			month = tomorrow.getUTCMonth() + 1;
			day = tomorrow.getUTCDate();
		}
		const reset = zonedTimeToUtc(year, month, day, hour, minute, zone);
		const local = wallClockInZone(reset, zone);
		if (local.year !== year || local.month !== month || local.day !== day || local.hour !== hour || local.minute !== minute) {
			log.warn("Invalid usage reset date", { agent });
			return {};
		}
		if (overnight && reset.getTime() - now.getTime() > CLAUDE_SESSION_MS) return {};
		return reset > now ? { resetsAt: reset.getTime() } : {};
	} catch {
		log.warn("Invalid usage reset timezone", { agent });
		return {};
	}
}
