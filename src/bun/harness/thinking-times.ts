/**
 * How long each thinking block took. pi stores no such time, so dev3 times the stream it watches and keeps the
 * result in its own append-only file beside the session, which older dev3 versions never open.
 * See decisions/2026/12/20/thinking-times-sidecar.md.
 */
import { appendFile, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const THINKING_TIMES_FILE = "thinking-times.jsonl";

/** One reply's thinking times: `at` is its request start (pi's `message.timestamp`), `blocks` its content index to ms. */
interface ThinkingTimesRecord {
	at: number;
	blocks: Record<string, number>;
}

/** Thinking times by reply (`message.timestamp`), then by content index. */
export type ThinkingTimes = Map<number, Map<number, number>>;

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Written, and maybe not on disk yet: a reader of the chat must not miss them. */
const underWay = new Map<string, Set<ThinkingTimesRecord>>();

/** Called on every reply the agent ends, so the disk is another thread's: a slow one held the window for seconds. */
export function appendThinkingTimes(dir: string, at: number, blocks: ReadonlyMap<number, number>): void {
	if (blocks.size === 0 || !isTime(at)) return;
	const record: ThinkingTimesRecord = { at, blocks: Object.fromEntries(blocks) };
	const path = join(dir, THINKING_TIMES_FILE);
	const records = underWay.get(path) ?? new Set();
	underWay.set(path, records.add(record));
	// A time is a nicety: losing one never fails the turn.
	appendFile(path, `${JSON.stringify(record)}\n`, () => {
		records.delete(record);
		if (records.size === 0 && underWay.get(path) === records) underWay.delete(path);
	});
}

export function readThinkingTimes(dir: string): ThinkingTimes {
	const times: ThinkingTimes = new Map();
	const path = join(dir, THINKING_TIMES_FILE);
	for (const { at, blocks } of underWay.get(path) ?? []) times.set(at, new Map(Object.entries(blocks).map(([index, ms]) => [Number(index), ms])));
	if (!existsSync(path)) return times;
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const record = JSON.parse(line) as Partial<ThinkingTimesRecord>;
			if (!isTime(record?.at) || !record.blocks || typeof record.blocks !== "object") continue;
			const blocks = new Map<number, number>();
			for (const [index, ms] of Object.entries(record.blocks)) if (/^\d+$/.test(index) && isTime(ms)) blocks.set(Number(index), ms);
			if (blocks.size > 0) times.set(record.at, blocks);
		} catch {
			// A torn line from a crash mid-append.
		}
	}
	return times;
}

/** Times the thinking blocks of the reply streaming now, by content index; `take` hands them over at its end. */
export class ThinkingClock {
	private started = new Map<number, number>();
	private ended = new Map<number, number>();

	constructor(private readonly now: () => number) {}

	start(index: number): void {
		this.started.set(index, this.now());
	}

	/** The block's time, or undefined when its start was never seen. */
	end(index: number): number | undefined {
		const from = this.started.get(index);
		if (from === undefined) return undefined;
		this.started.delete(index);
		const ms = Math.max(0, this.now() - from);
		this.ended.set(index, ms);
		return ms;
	}

	take(): Map<number, number> {
		const ended = this.ended;
		this.started = new Map();
		this.ended = new Map();
		return ended;
	}
}
