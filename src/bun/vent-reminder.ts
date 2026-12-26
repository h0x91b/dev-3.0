/** The one line inside a failure that asks for a report: only for a kind nobody vented lately, and once per chat. */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDev3Home } from "../shared/dev3-home";
import { dayOf } from "./failure-counts";

const KNOWN_DAYS = 14;
/** Set to `off` for a shell whose commands wait for the user's approval: a vent there would interrupt them. */
export const VENT_REMINDER_ENV = "DEV3_VENT_REMINDER";

export interface VentHead {
	day: string;
	title: string;
	/** The failure it reports, when the agent said so (`--kind`). */
	kind: string | null;
}

/** The title and kind of each vent written on `since` or later. */
export function readVentHeads(since: string): VentHead[] {
	const dir = `${resolveDev3Home()}/vents`;
	let files: string[];
	try {
		files = readdirSync(dir);
	} catch {
		return [];
	}
	return files.filter((file) => /^\d{4}-\d{2}-\d{2}_.*\.md$/.test(file) && file.slice(0, 10) >= since).flatMap((file) => {
		try {
			const [title, , head = ""] = readFileSync(join(dir, file), "utf8").split("\n", 3);
			return [{ day: file.slice(0, 10), title: title.replace(/^#\s*/, ""), kind: / · kind ([a-z0-9_:-]+)_$/.exec(head)?.[1] ?? null }];
		} catch {
			return [];
		}
	});
}

const named = (title: string, name: string) => ` ${title.toLowerCase().replace(/[^a-z0-9_-]+/g, " ")} `.includes(` ${name} `);

/** `names`: words that name this failure in the title of a vent without a kind. `chat` only salts a hash. */
export function ventReminder(kind: string, names: readonly string[], chat: string, now = new Date()): string | null {
	if (readVentHeads(dayOf(now, KNOWN_DAYS)).some((vent) => vent.kind === kind || names.some((name) => named(vent.title, name)))) return null;
	try {
		const dir = join(tmpdir(), "dev3-vent-reminders");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, createHash("sha256").update(`${chat}\0${kind}`).digest("hex").slice(0, 32)), "", { flag: "wx" });
	} catch {
		// Said already, or nowhere to remember it: silence beats a repeat.
		return null;
	}
	return `[dev3] If dev3 is at fault here, report it: dev3 vents 'name' 'what happened' --kind ${kind}`;
}
