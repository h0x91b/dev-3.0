/**
 * First milestones of a new install and one event per work day, in `~/.dev3.0/work-history/`. Only marker
 * files: nothing about a task is stored, and creating one with `wx` lets several processes report nothing twice.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { resolveDev3Home } from "../shared/dev3-home";
import type { LaunchSource } from "../shared/telemetry-agent";
import type { SinceFirstRun, WorkDayEvent, WorkHistoryEvent } from "../shared/work-history";
import { telemetryOptOutSync } from "./analytics-identity";
import { dayOf } from "./failure-counts";
import { freshDataHome } from "./paths";

const DAY_FILE = /^\d{4}-\d{2}-\d{2}$/;
/** Every name this module writes: an opt-out deletes these and nothing else. */
const OWN_FILE = /^(since|first_(project_added|task_created|agent_launched|task_completed)|\d{4}-\d{2}-\d{2}(\.person|\.sent)?)$/;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SINCE: [number, SinceFirstRun][] = [[10 * MINUTE_MS, "under_10m"], [60 * MINUTE_MS, "10m_1h"], [DAY_MS, "1h_1d"], [7 * DAY_MS, "1d_7d"], [30 * DAY_MS, "7d_30d"]];

const historyDir = () => `${resolveDev3Home()}/work-history`;

/** True only for whoever created the file. */
function mark(name: string, content = ""): boolean {
	try {
		writeFileSync(`${historyDir()}/${name}`, content, { flag: "wx" });
		return true;
	} catch {
		return false;
	}
}

/** When a new install first ran; 0 for an install older than this history. */
function firstRunAt(): number {
	try {
		return Number(readFileSync(`${historyDir()}/since`, "utf8")) || 0;
	} catch {
		return 0;
	}
}

function forget(): void {
	try {
		if (!lstatSync(historyDir()).isDirectory()) return;
		for (const file of readdirSync(historyDir())) if (OWN_FILE.test(file)) rmSync(`${historyDir()}/${file}`, { force: true });
		rmdirSync(historyDir());
	} catch {
		// Absent, or holding something that is not ours.
	}
}

// `freshDataHome` stays true all process long, so only the first look may call the install new.
let looked = false;

/** False when nothing may be counted. The user's own choice also deletes what was. */
function open(now: Date): boolean {
	const off = telemetryOptOutSync();
	const newInstall = !looked && freshDataHome;
	looked = true;
	if (off) {
		// A silent development or QA build can share the installed app's data.
		if (off !== "dev" && off !== "qa") forget();
		return false;
	}
	try {
		mkdirSync(historyDir(), { recursive: true, mode: 0o700 });
		if (!lstatSync(historyDir()).isDirectory()) return false;
		if (newInstall) mark("since", String(now.getTime()));
	} catch {
		// A read-only data directory must not prevent in-memory reporting.
	}
	return true;
}

const daysApart = (later: string, earlier: string) => (Date.parse(later) - Date.parse(earlier)) / DAY_MS;

function takeDays(today: string, now: Date): WorkDayEvent[] {
	const files = new Set(readdirSync(historyDir()));
	const days = [...files].filter(file => DAY_FILE.test(file) && file <= today && Number.isFinite(Date.parse(file))).sort();
	const events = days.flatMap((day, index): WorkDayEvent[] => {
		// A person can still start work later today. Once they do, there is no reason to wait for a return visit.
		const person = files.has(`${day}.person`);
		if (day === today && !person) return [];
		if (files.has(`${day}.sent`) || !mark(`${day}.sent`)) return [];
		const at = new Date(`${day}T12:00:00`).getTime();
		// Older Measurement Protocol hits can be reassigned to the wrong day.
		if (now.getTime() - at >= 3 * DAY_MS) return [];
		const previous = days[index - 1];
		const inWeek = days.slice(0, index + 1).filter((each) => daysApart(day, each) < 7).length;
		return [{
			name: "work_day",
			...(day === today ? {} : { at }),
			params: {
				days_in_week: inWeek >= 4 ? "4+" : inWeek >= 2 ? "2-3" : "1",
				user_state: previous ? (daysApart(day, previous) >= 14 ? "returned" : "continuing") : firstRunAt() ? "new" : "continuing",
				person_work: person,
			},
		}];
	});
	// Keep the rolling week, including the last active day even after a long break.
	const newest = days[days.length - 1];
	for (const day of days) {
		if (newest && daysApart(newest, day) >= 7) for (const suffix of ["", ".person", ".sent"]) rmSync(`${historyDir()}/${day}${suffix}`, { force: true });
	}
	return events;
}

/** For host entry and a telemetry switch: dates a new install, deletes on opt-out. Hands nothing out. */
export function initWorkHistory(now = new Date()): void {
	try {
		open(now);
	} catch {
		// Never breaks what it counts.
	}
}

// Rescan at midnight or when a person starts work for the first time today.
let takenOn = "";

/** Only a renderer ready to send may claim a day. */
export function syncWorkHistory(now = new Date()): WorkDayEvent[] {
	const today = dayOf(now);
	if (takenOn === today) return [];
	try {
		if (!open(now)) return [];
		const events = takeDays(today, now);
		takenOn = today;
		return events;
	} catch {
		return [];
	}
}

/** Null denies the event itself too, so the queue and disk use the same live consent read. */
export function recordWorkHistory(kind: "project_added" | "task_created" | "agent_launched" | "task_completed", source: LaunchSource, now = new Date()): WorkHistoryEvent[] | null {
	const events: WorkHistoryEvent[] = [];
	if (!open(now)) return null;
	try {
		if (kind === "task_created" || kind === "agent_launched") {
			const today = dayOf(now);
			mark(today);
			if ((source === "person" || source === "first_start") && mark(`${today}.person`)) takenOn = "";
		}
		const since = firstRunAt();
		const name = `first_${kind}` as const;
		if (since && mark(name)) {
			const age = now.getTime() - since;
			events.push({ name, params: { since_first_run: SINCE.find(([under]) => age < under)?.[1] ?? "30d_plus" } });
		}
	} catch {
		// As above.
	}
	return events;
}
