/**
 * Working updates: how often dev3's own agent tells the user what it is doing during a long turn. The standing rules are
 * a system section; the reminder is one clause on the meter line of a request that is made anyway (`harness/progress.ts`).
 * The cadence is separate from the user's Response style, which decides how an update looks.
 */
import type { Task } from "./types";

/** A reminder is due after this many completed tool batches or this much active work with nothing said, whichever is first. */
export interface HarnessProgressCadence {
	batches: number;
	ms: number;
}

export const BALANCED_PROGRESS: HarnessProgressCadence = { batches: 6, ms: 75_000 };

/** Reminders the agent may ignore before dev3 stops repeating them; each one waits twice as long as the one before. */
export const MAX_PROGRESS_REMINDERS = 3;

/** The cadence of a task's chats: only ordinary work on the user's own code. A coordinator, a review and a board audit have reporting rules of their own. */
export function harnessProgressCadence(task: Pick<Task, "taskType" | "foreignCode">): HarnessProgressCadence | undefined {
	return task.taskType || task.foreignCode ? undefined : BALANCED_PROGRESS;
}

/** The standing rules, the same bytes for every chat and turn. */
export const HARNESS_PROGRESS_RULES = `## Working updates

The user watches this chat while you work, and your tool calls show only as collapsed groups. On work longer than a few steps, keep them oriented with short visible messages.

- **The work comes first; an update is optional.** Never stop or yield just to report, and never let an update replace the work, its verification or the final answer. Put it beside your next useful tool call in the same message (a message without a tool call ends your turn), or skip it. Make no call just to carry one, and ask for no reply or approval because of one.
- **When:** at the start, a plan of 2–5 short points (none for a quick task); before a long operation, what it is and what it will tell you; at news, one to three sentences: a finding that matters, a finished milestone, a changed approach and why, a failure that affects the outcome, what comes next.
- **How:** mostly plain prose; a \`dev3\` checklist for a staged plan, \`dev3 show-image\` for a useful picture that is safe to show.
- **Leave out** your reasoning, private data, a line per tool call, filler such as "still working", and progress you did not measure.

Write in the user's language. A \`[dev3 meter]\` line may say how long the user has seen nothing: a hint, not a request to answer. A request for silence or an exact output format wins over all of this.`;
