import { NEW_TASK_OWNER, type UnsentEntry, type UnsentSave, type UnsentSaved } from "../../shared/unsent-text";
import * as data from "../data";
import { isClientBeating } from "../focus-tracker";
import { createLogger } from "../logger";
import { forgetUnsentText, pushUnsentText, unsentTextStore } from "../unsent-text-service";

const log = createLogger("unsent-text");

let swept = false;

/** Once per start: text of tasks another dev3, or a crash, closed without removing it. A task not found keeps its text. */
async function sweepClosedTasks(): Promise<void> {
	const store = unsentTextStore();
	store.sweep();
	const owners = new Set(store.owners().filter((owner) => owner !== NEW_TASK_OWNER));
	if (owners.size === 0) return;
	for (const project of await data.loadProjects()) {
		for (const task of await data.loadTasks(project)) {
			if (owners.has(task.id) && (task.status === "completed" || task.status === "cancelled")) forgetUnsentText(task.id);
		}
	}
}

export const unsentTextHandlers = {
	async listUnsentText(): Promise<{ entries: UnsentEntry[] }> {
		const entries = unsentTextStore().list(isClientBeating);
		if (!swept) {
			swept = true;
			void sweepClosedTasks().catch((error) => log.warn("Could not look for closed tasks' unsent text", { error: String((error as Error)?.message ?? error) }));
		}
		return { entries };
	},
	async saveUnsentText(params: UnsentSave): Promise<UnsentSaved> {
		const saved = unsentTextStore().save(params);
		// The value as saved: a send that was taken meanwhile had its words cut.
		if ("rev" in saved && !("conflict" in saved)) pushUnsentText({ key: params.key, rev: saved.rev, value: unsentTextStore().value(params.key) }, String(params.by));
		return saved;
	},
	async putUnsentAttachment(params: { key: string; data: string }): Promise<{ id: string }> {
		return { id: unsentTextStore().putBlob(params.key, params.data) };
	},
	async readUnsentAttachment(params: { key: string; id: string }): Promise<{ data: string | null }> {
		return { data: unsentTextStore().readBlob(params.key, params.id) };
	},
};
