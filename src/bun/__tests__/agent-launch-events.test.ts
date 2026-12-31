import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordAgentLaunch, takeAgentLaunchEvents } from "../agent-launch-events";
import { queueHarnessLaunchPrompt } from "../harness-launch-prompt";
import type { Task } from "../../shared/types";

beforeEach(() => {
	vi.stubEnv("DEV3_TELEMETRY", "on");
	vi.stubEnv("DO_NOT_TRACK", "");
});
afterEach(() => {
	takeAgentLaunchEvents();
	vi.unstubAllEnvs();
});

it("hands a fresh scratch chat to only one window and never recounts a reopen", async () => {
	const task = { description: "", id: "SECRET", projectId: "SECRET" } as Task;
	await queueHarnessLaunchPrompt(task, { runId: "one", withDescription: true, launchSource: "agent" });
	await queueHarnessLaunchPrompt(task, { runId: "two", withDescription: false });
	expect([...takeAgentLaunchEvents(), ...takeAgentLaunchEvents()]).toEqual([
		{ agent_name: "builtin-dev3", permission_mode: "default", launch_source: "agent" },
	]);
});

it("never queues opted-out starts or hands out a backlog after opting out", () => {
	recordAgentLaunch("builtin-dev3", "first_start");
	vi.stubEnv("DO_NOT_TRACK", "1");
	expect(takeAgentLaunchEvents()).toEqual([]);
	vi.stubEnv("DO_NOT_TRACK", "");
	vi.stubEnv("DEV3_TELEMETRY", "off");
	recordAgentLaunch("builtin-dev3", "agent");
	vi.stubEnv("DEV3_TELEMETRY", "on");
	expect(takeAgentLaunchEvents()).toEqual([]);
});

it("only hands out allowlisted fields even for a malformed saved preset or RPC", () => {
	recordAgentLaunch("SECRET name", "SECRET project" as never, "SECRET model" as never);
	recordAgentLaunch("builtin-claude", "automation", "plan");
	expect(takeAgentLaunchEvents()).toEqual([
		{ agent_name: "custom", permission_mode: "default", launch_source: "person" },
		{ agent_name: "builtin-claude", permission_mode: "plan", launch_source: "automation" },
	]);
});
