import { join } from "node:path";
import type { Label, Project, Task, TaskPriority, TaskStatus } from "../../shared/types";
import { DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK } from "../../shared/dev3-agent";
import * as data from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { loadSettings, saveSettings } from "../settings";

export const FIXTURE_PROJECT_ID = "e07e0000-0000-4000-8000-000000000001";
/** The one task that opens as a dev3 conversation. */
export const CONVERSATION_TITLE = "Sample dev3 conversation";

const LABELS: Label[] = [
	{ id: "e07e0000-0000-4000-8000-0000000000a1", name: "frontend", color: "#8b5cf6" },
	{ id: "e07e0000-0000-4000-8000-0000000000a2", name: "bug", color: "#ef4444" },
];

/** Every status, two sizes of column, with and without labels: what a board view has to cope with. */
const TASKS: ReadonlyArray<{ title: string; status: TaskStatus; priority: TaskPriority; labels?: number[]; overview?: string }> = [
	{ title: "Draft the release notes", status: "todo", priority: "P3" },
	{ title: "Add keyboard navigation to the picker", status: "todo", priority: "P1", labels: [0] },
	{ title: "Cache the search index", status: "in-progress", priority: "P2", overview: "Index built once per project; measuring the first query." },
	{ title: "Fix the flicker when switching themes, including the case where the system preference changes while a dialog is open", status: "in-progress", priority: "P0", labels: [0, 1] },
	{ title: "Choose a retention period", status: "user-questions", priority: "P2", overview: "Waiting for a decision: 14 or 30 days." },
	{ title: "Validate the import format", status: "review-by-ai", priority: "P3", labels: [1] },
	{ title: "Shorten the onboarding text", status: "review-by-user", priority: "P3" },
	{ title: "Upgrade the date library", status: "review-by-colleague", priority: "P4" },
	{ title: "Remove the unused endpoint", status: "completed", priority: "P3" },
	{ title: "Rewrite the parser in another language", status: "cancelled", priority: "P4" },
];

export function fixtureProject(root: string, createdAt: string): Project {
	return {
		id: FIXTURE_PROJECT_ID,
		name: "Extension sandbox",
		path: join(root, "board").replaceAll("\\", "/"),
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt,
		labels: LABELS,
		portCount: 0,
		// No git: every branch, diff and pull-request surface stays off instead of asking for one.
		gitWorkflow: false,
	};
}

/** A synthetic board in the disposable data root. No task has a worktree, an agent or a terminal; one shows a canned conversation. */
export async function seedFixtureBoard(root: string): Promise<{ project: Project; conversationTaskId: string }> {
	const project = fixtureProject(root, new Date().toISOString());
	// dev3 Agent tasks are hidden while this setting is off, and the conversation slots draw nowhere else.
	await saveSettings({ ...(await loadSettings()), experimentalOwnHarness: true });
	setOwnHarnessEnabled(true);
	await data.saveProjects([project]);
	for (const { title, status, priority, labels, overview } of TASKS) {
		await data.addTask(project, title, status, { title, priority, overview: overview ?? null, labelIds: (labels ?? []).map((index) => LABELS[index].id) });
	}
	const conversation = await data.addTask(project, CONVERSATION_TITLE, "user-questions", { title: CONVERSATION_TITLE, agentId: DEV3_AGENT_ID, configId: DEV3_MODE_NEVER_ASK });
	return { project, conversationTaskId: conversation.id };
}

/** Moving a card changes the synthetic board and nothing else: the app's own move would start or stop an agent. */
export async function moveFixtureTask(params: { taskId: string; newStatus: TaskStatus }): Promise<Task> {
	const project = (await data.loadProjects()).find((candidate) => candidate.id === FIXTURE_PROJECT_ID);
	if (!project) throw new Error("the synthetic board is gone");
	return data.updateTask(project, params.taskId, { status: params.newStatus, movedAt: new Date().toISOString() });
}
