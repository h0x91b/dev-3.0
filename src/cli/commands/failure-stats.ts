import { ventKindOf } from "../../shared/failure-counts";
import { dayOf, readFailureDay } from "../../bun/failure-counts";
import { readVentHeads } from "../../bun/vent-reminder";
import type { ParsedArgs } from "../args";
import { rejectUnknownFlags } from "../flag-validation";
import { exitUsage, printTable } from "../output";
import { STATS_JSON_SCHEMA_VERSION } from "./stats";

const WEEK_DAYS = 7;

/** Three spans side by side; `lastWeek` is the 7 days before today, yesterday included. */
interface Spans {
	today: number;
	yesterday: number;
	lastWeek: number;
}
const none = (): Spans => ({ today: 0, yesterday: 0, lastWeek: 0 });

interface FailureRow extends Spans {
	source: "cli" | "tool";
	name: string;
	/** The exit code, or the fixed word for a refused tool call. */
	failure: string;
	/** What `dev3 vents --kind` takes. */
	kind: string;
	versions: Record<string, number>;
	agents: Record<string, number>;
	vents: Spans;
}
interface TextRow {
	text: string;
	count: Spans;
	chars: Spans;
	sameAsBefore: Spans;
}
export interface FailureStats {
	failures: FailureRow[];
	addedText: TextRow[];
	vents: Spans;
}

export function failureStats(now = new Date()): FailureStats {
	const add = (spans: Spans, back: number, n: number) => {
		if (back === 0) spans.today += n;
		else spans.lastWeek += n;
		if (back === 1) spans.yesterday += n;
	};
	const days = Array.from({ length: WEEK_DAYS + 1 }, (_, back) => dayOf(now, back));
	const failures = new Map<string, FailureRow>();
	const texts = new Map<string, TextRow>();
	days.forEach((day, back) => {
		for (const [version, counts] of readFailureDay(day)) for (const [key, [n, chars = 0, same = 0]] of counts) {
			const [source, name, failure, agent] = key.split("|");
			if (source === "text") {
				const row = texts.get(name) ?? { text: name, count: none(), chars: none(), sameAsBefore: none() };
				texts.set(name, row);
				add(row.count, back, n);
				add(row.chars, back, chars);
				add(row.sameAsBefore, back, same);
				continue;
			}
			const kind = ventKindOf(key);
			if (!kind) continue;
			const id = `${source} ${kind}`;
			const row = failures.get(id) ?? { source: source as "cli" | "tool", name, failure, kind, ...none(), versions: {}, agents: {}, vents: none() };
			failures.set(id, row);
			add(row, back, n);
			row.versions[version] = (row.versions[version] ?? 0) + n;
			const who = agent ?? "dev3 Agent";
			row.agents[who] = (row.agents[who] ?? 0) + n;
		}
	});
	const vents = none();
	for (const vent of readVentHeads(days[WEEK_DAYS])) {
		const back = days.indexOf(vent.day);
		if (back < 0) continue;
		add(vents, back, 1);
		for (const row of failures.values()) if (row.kind === vent.kind) add(row.vents, back, 1);
	}
	const total = (spans: Spans) => spans.today + spans.lastWeek;
	return {
		failures: [...failures.values()].sort((a, b) => total(b) - total(a)),
		addedText: [...texts.values()].sort((a, b) => total(b.chars) - total(a.chars)),
		vents,
	};
}

/** `dev3 stats failures`: read from files, so it answers with the app closed. */
export function handleFailureStats(args: ParsedArgs): void {
	rejectUnknownFlags(args, ["json"]);
	if (args.positional.length > 0) exitUsage("Usage: dev3 stats failures [--json]");
	const stats = failureStats();
	if (args.flags.json === "true") {
		process.stdout.write(`${JSON.stringify({ schemaVersion: STATS_JSON_SCHEMA_VERSION, ...stats }, null, 2)}\n`);
		return;
	}
	const spans = ({ today, yesterday, lastWeek }: Spans) => [String(today), String(yesterday), String(lastWeek)];
	if (stats.failures.length === 0) process.stdout.write("No dev3 failures counted in the last 7 days.\n");
	else {
		printTable(
			["FAILURE", "TODAY", "YESTERDAY", "LAST 7 DAYS", "VENTS"],
			stats.failures.map((row) => [`${row.source === "cli" ? `dev3 ${row.name} · exit` : `${row.name} ·`} ${row.failure}`, ...spans(row), String(row.vents.today + row.vents.lastWeek)]),
		);
	}
	if (stats.addedText.length > 0) {
		process.stdout.write("\n");
		printTable(
			["TEXT DEV3 ADDED", "TODAY", "YESTERDAY", "LAST 7 DAYS", "AVG CHARS", "SAME AS BEFORE"],
			stats.addedText.map((row) => [row.text, ...spans(row.count), String(Math.round((row.chars.today + row.chars.lastWeek) / (row.count.today + row.count.lastWeek))), String(row.sameAsBefore.today + row.sameAsBefore.lastWeek)]),
		);
	}
	const failed = stats.failures.reduce((sum, row) => ({ today: sum.today + row.today, yesterday: sum.yesterday + row.yesterday, lastWeek: sum.lastWeek + row.lastWeek }), none());
	process.stdout.write(`\nToday: ${failed.today} failures, ${stats.vents.today} vents. Yesterday: ${failed.yesterday}, ${stats.vents.yesterday}. The 7 days before today: ${failed.lastWeek}, ${stats.vents.lastWeek}.\n`);
}
