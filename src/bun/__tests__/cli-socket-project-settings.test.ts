import { dev3AgentProofEnv } from "../harness-sender";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Project, ProjectSettingsUpdate, Task } from "../../shared/types";

vi.mock("../data", () => ({ getProject: vi.fn() }));
vi.mock("../cli-socket/task-resolution", () => ({ resolveTaskAcrossProjects: vi.fn() }));
vi.mock("../rpc-handlers/settings-config", () => ({ settingsConfigHandlers: { updateProjectSettings: vi.fn() } }));

import * as data from "../data";
import { resolveTaskAcrossProjects } from "../cli-socket/task-resolution";
import { settingsConfigHandlers } from "../rpc-handlers/settings-config";
import { projectSettingsHandlers } from "../cli-socket/project-settings-commands";

const getProject = vi.mocked(data.getProject);
const resolveTask = vi.mocked(resolveTaskAcrossProjects);
const update = vi.mocked(settingsConfigHandlers.updateProjectSettings);

function makeProject(overrides: Partial<Project> = {}): Project {
	return {
		id: "proj-1",
		name: "App",
		path: "/repo/app",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2026-11-16T00:00:00Z",
		...overrides,
	};
}

function taskOf(taskType?: Task["taskType"]) {
	return { task: { id: "task-1", taskType } as Task, project: makeProject() } as Awaited<ReturnType<typeof resolveTaskAcrossProjects>>;
}

let stored: Project;

beforeEach(() => {
	vi.clearAllMocks();
	stored = makeProject();
	getProject.mockImplementation(async () => stored);
	update.mockImplementation(async (params: { projectId: string } & ProjectSettingsUpdate) => {
		const { projectId: _id, ...fields } = params;
		stored = { ...stored, ...fields, ...(fields.gitWorkflow === true ? { gitWorkflow: undefined } : {}) } as Project;
		return stored;
	});
});

const set = projectSettingsHandlers["projects.settings.set"]!;

describe("projects.settings.set", () => {
	it("refuses an unknown key, a protected key and a bad value without writing", async () => {
		await expect(set({ projectId: "proj-1", key: "sensitive", value: "off" })).rejects.toThrow(/Unknown project setting "sensitive"/);
		await expect(set({ projectId: "proj-1", key: "storageRoot", value: "elsewhere" })).rejects.toThrow(/home or project/);
		await expect(set({ projectId: "proj-1", key: "name", value: "  " })).rejects.toThrow(/blank/);
		expect(update).not.toHaveBeenCalled();
	});

	it("gives a dev3 coordinator's switches only to a caller proving it is the task's own agent", async () => {
		const owner = taskOf("coordinator")!;
		owner.task.agentId = "builtin-dev3";
		owner.task.sessionState = { panes: [{ paneId: "%7", main: false }] } as unknown as Task["sessionState"];
		resolveTask.mockResolvedValue(owner);
		const params = { projectId: "proj-1", key: "gitWorkflow", value: false, sourceTaskId: owner.task.id };
		const forged = { ...params, sourceDev3Proof: "0".repeat(64) };
		const otherTask = { ...params, sourceDev3Proof: dev3AgentProofEnv("task-2").DEV3_AGENT_PROOF };
		for (const unproven of [params, { ...params, sourcePaneId: "%7", sourcePid: 42 }, forged, otherTask]) {
			await expect(set(unproven)).rejects.toThrow(/^project-setting-forbidden: /);
		}
		expect(update).not.toHaveBeenCalled();
		await expect(set({ ...params, sourceDev3Proof: dev3AgentProofEnv(owner.task.id).DEV3_AGENT_PROOF })).resolves.toMatchObject({ value: false });
		expect(update).toHaveBeenCalledTimes(1);
	});

	it("lets the user and coordinators change a switch, and refuses any other task", async () => {
		resolveTask.mockResolvedValueOnce(taskOf(undefined));
		await expect(set({ projectId: "proj-1", key: "gitWorkflow", value: false, sourceTaskId: "task-1" })).rejects.toThrow(/^project-setting-forbidden: /);
		expect(update).not.toHaveBeenCalled();

		resolveTask.mockResolvedValueOnce(taskOf("coordinator"));
		await expect(set({ projectId: "proj-1", key: "gitWorkflow", value: false, sourceTaskId: "task-1" })).resolves.toMatchObject({ value: false });

		await expect(set({ projectId: "proj-1", key: "gitWorkflow", value: true })).resolves.toMatchObject({ previous: false, value: true });
		expect(update).toHaveBeenCalledTimes(2);
	});
});
