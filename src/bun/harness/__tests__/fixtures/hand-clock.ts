import type { QuestionClock } from "../../question-desk";

/** A clock the test moves: a timer runs only once `advance` reaches it. */
export function handClock(start = "2026-12-22T10:00:00.000Z") {
	let now = Date.parse(start);
	const due = new Map<number, { at: number; run: () => void }>();
	let seq = 0;
	const clock: QuestionClock = {
		now: () => now,
		schedule: (run, ms) => {
			const id = ++seq;
			due.set(id, { at: now + ms, run });
			return () => void due.delete(id);
		},
	};
	const advance = (ms: number) => {
		now += ms;
		for (const [id, timer] of [...due].sort((a, b) => a[1].at - b[1].at)) {
			if (timer.at > now || !due.delete(id)) continue;
			timer.run();
		}
	};
	return { clock, advance, timers: () => due.size };
}
