/**
 * What the user wrote and a terminal agent has not got yet, on disk while the hold keeps it in memory. A copy whose
 * dev3 died, or whose pane did, goes back to the task as its draft and is never sent again by itself: a restart forgets
 * which panes show a permission menu, and an Enter there approves it.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project, Task } from "../shared/types";
import type { HeldMessageFate } from "./agent-message-hold";
import * as data from "./data";
import { DEV3_INSTANCE, pidAlive } from "./harness/lock";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("held-copies");

interface HeldCopy {
	version: 1;
	projectId: string;
	taskId: string;
	text: string;
	pid: number;
	instance: string;
}

const copiesDir = () => join(DEV3_HOME, "held-messages");

/** Keeps `text` on disk from the moment it is held here until it was typed and submitted. */
export function heldCopyFate(task: Task, text: string): HeldMessageFate {
	const path = join(copiesDir(), `${randomUUID()}.json`);
	const copy: HeldCopy = { version: 1, projectId: task.projectId, taskId: task.id, text, pid: process.pid, instance: DEV3_INSTANCE };
	return {
		held: () => {
			try {
				mkdirSync(copiesDir(), { recursive: true });
				writeFileSync(`${path}.tmp`, JSON.stringify(copy), { mode: 0o600 });
				renameSync(`${path}.tmp`, path);
			} catch (err) {
				log.warn("A held message could not be kept on disk", { taskId: task.id.slice(0, 8), error: String(err) });
			}
		},
		landed: () => rmSync(path, { force: true }),
		lost: () => void returnToDraft(path, copy).catch((err) => log.warn("A message that was not sent stays on disk only", { path, error: String(err) })),
	};
}

/** At boot: the copies of a dev3 that no longer runs. A live one still holds its own. */
export async function returnHeldCopies(): Promise<void> {
	let names: string[];
	try {
		names = readdirSync(copiesDir()).filter((name) => name.endsWith(".json"));
	} catch {
		return;
	}
	for (const name of names) {
		const path = join(copiesDir(), name);
		try {
			const copy = JSON.parse(readFileSync(path, "utf8")) as HeldCopy;
			const running = copy.pid === process.pid ? copy.instance === DEV3_INSTANCE : pidAlive(copy.pid);
			if (!running) await returnToDraft(path, copy);
		} catch (err) {
			log.warn("A held message could not be returned to its task", { path, error: String(err) });
		}
	}
}

async function projectOf(copy: HeldCopy): Promise<Project | undefined> {
	return [...await data.loadProjects(), ...await data.loadVirtualProjects()].find((project) => project.id === copy.projectId);
}

async function returnToDraft(path: string, copy: HeldCopy): Promise<void> {
	const project = await projectOf(copy);
	if (!project) return;
	if (!(await data.loadTasksUnfiltered(project)).some((task) => task.id === copy.taskId)) {
		rmSync(path, { force: true });
		return;
	}
	// A crash between the save and the delete, or two dev3 starting at once, must not add the words twice.
	const { task } = await data.updateTaskWith<void>(project, copy.taskId, (current) => {
		const draft = current.messageDraft?.text.trim() ? current.messageDraft.text : "";
		const text = draft.includes(copy.text) ? draft : draft ? `${draft}\n\n${copy.text}` : copy.text;
		return { updates: { messageDraft: { text, notSent: true, updatedAt: new Date().toISOString() } }, result: undefined };
	});
	rmSync(path, { force: true });
	log.info("A message that was not sent is the task's draft again", { taskId: copy.taskId.slice(0, 8) });
	const { getPushMessage, pushCliToast } = await import("./rpc-handlers/shared");
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	pushCliToast({
		taskId: task.id,
		projectId: project.id,
		message: "Your message may not have reached the agent. It is saved as this task's draft.",
		messageKey: "kanban.heldMessageBackInDraft",
		level: "error",
	});
}
