/**
 * The day counters behind the attention report: `~/.dev3.0/attention-counts/<day>.jsonl`. A write is one appended line,
 * since several dev3 processes may count at once. A finished day is read once, deleted, and leaves the host only as
 * buckets. Nothing is counted while telemetry is off. What a key may hold: `src/shared/attention-report.ts`.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { type AttentionCounts, type AttentionEvent, attentionEvents, type AttentionSource, type MessageAgent, messageKey, openKey, type OwnDecisionEvent, passageKey, type PassagePlace, type QuestionEvent, questionCounts } from "../shared/attention-report";
import { BUILD_VERSION } from "../shared/build-info.generated";
import { resolveDev3Home } from "../shared/dev3-home";
import { isDev3Variant } from "../shared/dev3-agent";
import { harnessConversationKey, harnessOwnerTaskId } from "../shared/harness-chats";
import { harnessTaskDataDir } from "../shared/project-storage";
import { ACTIVE_STATUSES, isCoordinatorTask, type Project, type Task, taskOrigin } from "../shared/types";
import { telemetryOptOutSync } from "./analytics-identity";
import { dayOf } from "./failure-counts";
import { readAutonomy } from "./harness/autonomy-store";
import { readLedger } from "./harness/ledger";
import { questionEvent } from "./harness/question-tally";
import { forUser, questionState } from "./harness/questions";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { liveStorage } from "./project-storage-live";

const log = createLogger("attention-counts");

/** A day nobody reported by then is dropped: the app was closed, or this build has no analytics. */
const KEEP_DAYS = 14;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
/** How far up a task's parents a coordinator is looked for. */
const MAX_ANCESTORS = 5;

const countsDir = () => `${resolveDev3Home()}/attention-counts`;

function write(counts: AttentionCounts): void {
	mkdirSync(countsDir(), { recursive: true });
	appendFileSync(`${countsDir()}/${dayOf(new Date())}.jsonl`, `${JSON.stringify({ v: BUILD_VERSION, n: counts })}\n`);
}

/** Runs beside what it counts, and never breaks or delays it. */
function counting(work: () => Promise<void>): void {
	void (async () => {
		if (telemetryOptOutSync() === null) await work();
	})().catch((error) => log.debug("Could not count", { error: String(error) }));
}

// Lazy: many tests mock this module partially.
const store = () => import("./data");

async function sourceOf(task: Pick<Task, "taskType" | "origin">): Promise<AttentionSource> {
	if (isCoordinatorTask(task)) return "coordinator";
	const data = await store();
	let origin = taskOrigin(task);
	for (let up = 0; up < MAX_ANCESTORS && origin.kind === "task"; up++) {
		// A deleted parent reads as none.
		const { projectId, taskId } = origin;
		const parent = await data.getProject(projectId).then((project) => data.getTask(project, taskId)).catch(() => null);
		if (!parent) break;
		if (isCoordinatorTask(parent)) return "coordinated";
		origin = taskOrigin(parent);
	}
	return "independent";
}

async function allTasks(): Promise<{ project: Project; task: Task }[]> {
	const data = await store();
	const projects = [...(await data.loadProjects()), ...(await data.loadVirtualProjects())];
	return (await Promise.all(projects.map(async (project) => (await data.loadTasks(project).catch(() => [])).map((task) => ({ project, task }))))).flat();
}

const ledgersOf = (project: Project, task: Task) =>
	[...(isDev3Variant(task) ? [task.id] : []), ...(task.harnessChats ?? []).map((chat) => harnessConversationKey(task.id, chat.id))].map((key) => readLedger(harnessTaskDataDir(DEV3_HOME, liveStorage(project), key)));

const openIn = (project: Project, task: Task): number => ledgersOf(project, task).reduce((open, records) => open + forUser(questionState(records)).length, 0);

const openEvents = (project: Project, task: Task): QuestionEvent[] =>
	ledgersOf(project, task).flatMap((records) => forUser(questionState(records)).flatMap(({ id }) => questionEvent(records, id) ?? []));

/** The user's own message to `task`'s agent. An answer to a question is not one. */
export function countUserMessage(task: Pick<Task, "taskType" | "origin">, agent: MessageAgent): void {
	counting(async () => write({ [messageKey(await sourceOf(task), agent)]: 1 }));
}

/** A coordinator settled something itself, or the user asked it to undo that. */
export function countOwnDecision(event: OwnDecisionEvent): void {
	counting(async () => write({ [event]: 1 }));
}

/** The user started a discussion beside a passage of a reply, or sent `count` comments on passages to the chat. Follow-ups are not counted. */
export function countPassage(place: PassagePlace, count = 1): void {
	if (count > 0) counting(async () => write({ [passageKey(place)]: count }));
}

/** A question of the chat `ids` names was asked or ended. */
export function countQuestion(ids: { projectId: string; taskId: string }, event: QuestionEvent): void {
	counting(async () => {
		const data = await store();
		const taskId = harnessOwnerTaskId(ids.taskId);
		const task = await data.getTask(await data.getProject(ids.projectId), taskId);
		const counts = questionCounts(await sourceOf(task), event);
		if (event.kind === "asked") {
			// An open question puts its card there, except a coordinator's; the asking one may not have moved yet.
			const asking = (await allTasks()).filter((each) => each.task.id === taskId || (ACTIVE_STATUSES.includes(each.task.status) && (each.task.status === "user-questions" || isCoordinatorTask(each.task))));
			counts[openKey(asking.reduce((open, each) => open + openIn(each.project, each.task), 0))] = 1;
		}
		write(counts);
	});
}

/** `task`, as it was before, is finished or deleted: what its chats still asked was never answered. */
export function countUnanswered(project: Project, task: Task): void {
	// Deleting a finished task would count its questions again.
	if (!ACTIVE_STATUSES.includes(task.status)) return;
	counting(async () => {
		const open = openEvents(project, task);
		if (!open.length) return;
		const source = await sourceOf(task);
		for (const { priority } of open) write(questionCounts(source, { kind: "ended", outcome: "never_answered", priority }));
	});
}

function dayFiles(): { day: string; path: string }[] {
	try {
		return readdirSync(countsDir()).sort().flatMap((file) => {
			const day = DAY_FILE.exec(file)?.[1];
			return day ? [{ day, path: `${countsDir()}/${file}` }] : [];
		});
	} catch {
		return [];
	}
}

/** Drops days too old to report, and every day once telemetry is off. */
export function tidyAttentionDays(now = new Date()): void {
	const off = telemetryOptOutSync() !== null;
	for (const { day, path } of dayFiles()) if (off || day < dayOf(now, KEEP_DAYS)) rmSync(path, { force: true });
}

function parseDay(text: string): { counts: AttentionCounts; appVersion: string } {
	const counts: AttentionCounts = {};
	let appVersion = "";
	for (const line of text.split("\n")) {
		if (!line) continue;
		try {
			const { v, n } = JSON.parse(line) as { v: string; n: AttentionCounts };
			for (const [key, value] of Object.entries(n)) if (Number.isFinite(value)) counts[key] = (counts[key] ?? 0) + value;
			appVersion = String(v);
		} catch {
			// A line cut short by a crash or a full disk.
		}
	}
	return { counts, appVersion };
}

/**
 * The finished days as events, for the one caller that sends them: whoever deletes a day's file reports it, so two
 * windows never send a day twice. A day whose sender dies is lost, not repeated.
 */
export async function takeAttentionEvents(now = new Date()): Promise<AttentionEvent[]> {
	tidyAttentionDays(now);
	const taken = dayFiles().filter(({ day }) => day < dayOf(now)).flatMap(({ day, path }) => {
		try {
			const text = readFileSync(path, "utf8");
			unlinkSync(path);
			return [{ day, ...parseDay(text) }];
		} catch {
			return [];
		}
	});
	if (!taken.length) return [];
	const coordinatorOnBoard = (await allTasks().catch(() => [])).some(({ task }) => isCoordinatorTask(task) && ACTIVE_STATUSES.includes(task.status));
	const autonomy = readAutonomy().all;
	return taken.flatMap(({ day, ...counted }) => attentionEvents({ ...counted, coordinatorOnBoard, autonomy }, new Date(`${day}T12:00:00`).getTime()));
}
