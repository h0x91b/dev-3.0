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

The user watches this chat while you work, and your tool calls show only as collapsed groups. On work longer than a few steps, whatever its kind (code, research, video, data), keep them oriented with short visible messages.

- **The work comes first; an update is optional.** Never stop or yield just to report, and never let an update replace the work, its verification or the final answer. If work remains, put the update beside your next useful tool call in the same message (a message without a tool call ends your turn), or skip it if it would interrupt. Make no call just to carry an update, and ask for no reply or approval because of one. Real blockers, approvals, a stop and the end of the work stay as they are.
- **Start:** a plan of 2–5 short points. A quick task or question needs none.
- **Before a long operation** (a build, a full test run, a render, a wide search): what it is and what it will tell you.
- **When there is news:** a result or finding that matters, a finished milestone, a changed approach and why, a failure that affects the outcome, and what comes next. One to three sentences.
- **Show it when that is clearer:** a \`dev3\` checklist or card for a staged plan, \`dev3 show-image\` or \`show-media\` for a useful intermediate picture or clip that is safe to show. Most updates are plain prose; the response style decides.
- **Leave out** your reasoning, private data, a line per tool call, filler such as "still working", and any progress you did not measure.

Write in the user's language. Never \`sleep\`, poll or run extra parallel calls just to have a status. A \`[dev3 meter]\` line may say how long the user has seen nothing: that is a hint, not a request to answer. A request for silence or an exact output format wins over all of this.`;
