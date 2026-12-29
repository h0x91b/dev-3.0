import { withOneWatchLine } from "../shared/agent-message-envelope";
import { prWatchLabel, type PrWatch } from "../shared/pr-watch";
import { otherOpenPullRequests } from "../shared/task-pull-requests";
import type { ScheduledMessageAuthor, Task } from "../shared/types";

/** A notice this young still says what is true, while its own watch may not be off the task yet. */
const FRESH_MS = 5_000;

const isPrStatus = (about: string | undefined) => !!about?.startsWith("pr:");
const samePlace = (a: ScheduledMessageAuthor, b: ScheduledMessageAuthor) => a.paneId === b.paneId || (!!a.sessionId && a.sessionId === b.sessionId);

/**
 * The texts of what goes to one agent now, oldest first. Each PR status was written when its PR changed, so what the agent
 * still watches is taken out of all of them and said once, in the last one, as the task has it now.
 */
export function currentPrStatuses(
	task: Task, reader: { chatId?: string } | { subscriber?: ScheduledMessageAuthor | null },
	waited: readonly { text: string; about?: string; at: string }[], now = Date.now(),
): string[] {
	const statuses = waited.filter(({ about }) => isPrStatus(about));
	const texts = waited.map(({ text }) => text);
	if (statuses.length === 0 || (statuses.length === 1 && now - Date.parse(statuses[0]!.at) < FRESH_MS)) return texts;
	const mine = (watch: PrWatch) => "subscriber" in reader && reader.subscriber
		? !watch.chatId && (!watch.author || samePlace(watch.author, reader.subscriber))
		: watch.chatId === ("chatId" in reader ? reader.chatId : undefined);
	const ended = new Set(statuses.flatMap(({ text }) => [...text.matchAll(/^<pr:(\d+)> (?:merged|closed)\b/gm)].map((match) => Number(match[1]))));
	const watches = (task.prWatches ?? []).filter((watch) => mine(watch) && !ended.has(watch.prNumber));
	const only = statuses.length === 1 ? Number(/<pr:(\d+)>/.exec(statuses[0]!.text)?.[1]) : null;
	const anyWatched = new Set((task.prWatches ?? []).map((watch) => watch.prNumber));
	const rewritten = withOneWatchLine(statuses.map(({ text }) => text), {
		remaining: [...new Set(watches.filter((watch) => watch.prNumber === only).map(prWatchLabel))],
		otherWatched: [...new Set(watches.map((watch) => watch.prNumber))].filter((number) => number !== only),
		unwatched: otherOpenPullRequests(task, only ?? -1).filter((number) => !anyWatched.has(number) && !ended.has(number)),
	});
	return waited.map(({ text, about }) => isPrStatus(about) ? rewritten.shift()! : text);
}
