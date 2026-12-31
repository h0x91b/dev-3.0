import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordAgentLaunch, recordTaskCreated, recordTaskCompleted, takeWorkEvents } from "../work-events";
import { queueHarnessLaunchPrompt } from "../harness-launch-prompt";
import type { Project, Task } from "../../shared/types";
import { addTask, updateTask, updateTaskWith } from "../data";
import { requireTestSandbox } from "../../../test-isolation";

beforeEach(() => {
	vi.stubEnv("DEV3_HOME", `${requireTestSandbox()}/${crypto.randomUUID()}`);
	vi.stubEnv("DEV3_TELEMETRY", "on");
	vi.stubEnv("DO_NOT_TRACK", "");
});
afterEach(() => {
	takeWorkEvents();
	vi.unstubAllEnvs();
});

it("counts one persisted task across concurrent retries and two window claims", async () => {
	const project = { id: crypto.randomUUID(), path: `${requireTestSandbox()}/${crypto.randomUUID()}`, defaultBaseBranch: "main" } as Project;
	const createIntentId = crypto.randomUUID();
	const create = () => addTask(project, "SECRET", "todo", { createIntentId, scratch: true });
	const [first, retry] = await Promise.all([create(), create()]);
	expect(first.id).toBe(retry.id);
	await updateTask(project, first.id, { status: "completed" }, { ifStatus: "in-progress" });
	await updateTaskWith(project, first.id, () => ({ updates: { status: "completed" }, result: null }), { completedBy: "agent" });
	await updateTask(project, first.id, { status: "completed" });
	expect([...takeWorkEvents(), ...takeWorkEvents()].filter(event => event.name !== "work_day")).toEqual([
		{ name: "task_created", params: { created_by: "person", source: "scratch" } },
		{ name: "task_completed", params: { completed_by: "agent" } },
	]);
});

it("hands a fresh scratch chat to only one window and never recounts a reopen", async () => {
	const task = { description: "", id: "SECRET", projectId: "SECRET" } as Task;
	await queueHarnessLaunchPrompt(task, { runId: "one", withDescription: true, launchSource: "agent" });
	await queueHarnessLaunchPrompt(task, { runId: "two", withDescription: false });
	expect([...takeWorkEvents(), ...takeWorkEvents()]).toEqual([
		{ name: "agent_launched", params: { agent_name: "builtin-dev3", permission_mode: "default", launch_source: "agent" } },
	]);
});

it("never queues opted-out starts or hands out a backlog after opting out", () => {
	recordAgentLaunch("builtin-dev3", "first_start");
	recordTaskCreated("person", "scratch");
	vi.stubEnv("DO_NOT_TRACK", "1");
	expect(takeWorkEvents()).toEqual([]);
	vi.stubEnv("DO_NOT_TRACK", "");
	vi.stubEnv("DEV3_TELEMETRY", "off");
	recordAgentLaunch("builtin-dev3", "agent");
	recordTaskCompleted("agent");
	vi.stubEnv("DEV3_TELEMETRY", "on");
	expect(takeWorkEvents()).toEqual([]);
});

it("only hands out allowlisted fields even for a malformed saved preset or RPC", () => {
	recordAgentLaunch("SECRET name", "SECRET project" as never, "SECRET model" as never);
	recordAgentLaunch("builtin-claude", "automation", "plan");
	recordTaskCreated("SECRET actor" as never, "SECRET path" as never);
	recordTaskCompleted("SECRET actor" as never);
	expect(takeWorkEvents().filter(event => event.name !== "work_day")).toEqual([
		{ name: "agent_launched", params: { agent_name: "custom", permission_mode: "default", launch_source: "person" } },
		{ name: "agent_launched", params: { agent_name: "builtin-claude", permission_mode: "plan", launch_source: "automation" } },
		{ name: "task_created", params: { created_by: "person", source: "standard" } },
		{ name: "task_completed", params: { completed_by: "person" } },
	]);
});
