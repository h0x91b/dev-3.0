/** How long one bench command may keep the Mac busy: two minutes for all of it, builds and seeding included. */
export const DEFAULT_LIMIT_S = 120;
/** Kept back from the limit to end the bench's processes and print what was measured. */
const REPORT_S = 10;

export interface TimeLimit {
	seconds: number;
	/** Nothing is measured after this; the processes under load are killed here. */
	measureUntil: number;
	endsAt: number;
}

export function timeLimit(startedAt: number, seconds: number = DEFAULT_LIMIT_S): TimeLimit {
	if (!(seconds > 0)) throw new Error("--max-seconds is a number above 0.");
	// Whole milliseconds: `performance.timeOrigin` has a fraction, and Bun refuses one as a process timeout.
	const endsAt = Math.round(startedAt + seconds * 1_000);
	return { seconds, endsAt, measureUntil: endsAt - Math.round(Math.min(REPORT_S, seconds / 4) * 1_000) };
}

export class OutOfTime extends Error {
	constructor(limit: TimeLimit) {
		super(`The time limit of ${limit.seconds} s passed before the first turn, so there is nothing to show. Take fewer chats; --max-seconds allows more time.`);
	}
}

export function requireTime(limit: TimeLimit): void {
	if (Date.now() >= limit.measureUntil) throw new OutOfTime(limit);
}

export const USAGE = `bun run bench:agents: how many dev3 Agent chats this Mac carries at once, against a fake local model.

  bun run bench:agents --chats 100 --out before.json
  bun run bench:agents --chats 50,100 --repo ../other-checkout --out after.json
  bun run bench:agents --compare before.json after.json

The whole command ends after ${DEFAULT_LIMIT_S} seconds, whatever it is doing: it kills its own processes and prints what it
measured by then. Several sizes share that time. It loads the Mac heavily, so run it once, then read it.

  --chats 50             how many chats, or a list
  --max-seconds ${DEFAULT_LIMIT_S}      a longer (or shorter) limit for the whole command
  --repo <checkout>      whose source runs; this one by default
  --out <file.json>      keep the numbers for --compare
  --label <text>         a name stored with them
  --max-workers <n>      the worker pool's size instead of the checkout's own
  --max-http <n>         HTTP requests at once instead of the checkout's own limit
  --profile main|worker  a CPU profile beside --out; its memory numbers mean nothing
  --quiet-minutes <n>    wait after the last turn and read memory again; needs --max-seconds
  --memory-gb 64, --min-free 15   stop when the bench holds more, or less of the Mac's memory (%) is free
  --harness-process      run the harness in a process of its own
  --keep                 leave the run's folder for a look at its logs
  --turns, --steps, --failEvery ...   the workload: DEFAULT_WORKLOAD in workload.ts
`;
