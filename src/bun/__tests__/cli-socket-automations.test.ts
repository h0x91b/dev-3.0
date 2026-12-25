import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../data", () => ({ getProject: async () => ({ id: "p", path: "/tmp/p" }) }));
vi.mock("../rpc-handlers", () => ({ getPushMessage: () => undefined }));
const saved = vi.hoisted(() => ({ extra: {} as object }));
vi.mock("../settings", () => ({ loadSettingsSync: () => ({ defaultAgentId: "builtin-claude", defaultConfigId: "c", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes", ...saved.extra }) }));
vi.mock("../automation-launch", () => ({ currentDefaultAccount: () => "acc-1" }));
vi.mock("../automation-outcomes", () => ({ refreshAutomationOutcomes: vi.fn() }));
vi.mock("../automations-data", () => ({
	addAutomation: vi.fn(async () => ({})),
	updateAutomation: vi.fn(async () => ({})),
	deleteAutomation: vi.fn(),
	loadAutomations: async () => [{ id: "auto-1" }],
}));

import { addAutomation, updateAutomation } from "../automations-data";
import { automationHandlers } from "../cli-socket/automation-commands";

const base = { projectId: "p", name: "n", prompt: "p", rrule: "FREQ=DAILY", timezone: "UTC" };
const call = (method: string, params: Record<string, unknown>) => (automationHandlers[method] as (params: Record<string, unknown>) => Promise<unknown>)(params);
const created = () => vi.mocked(addAutomation).mock.calls[0][1];
const updated = () => vi.mocked(updateAutomation).mock.calls[0][2];

beforeEach(() => {
	vi.clearAllMocks();
	saved.extra = {};
});

describe("an automation's agent from the CLI", () => {
	it("follows the user's real default when none is named", async () => {
		await call("automations.create", base);
		expect(created()).toMatchObject({ agentId: null, defaultAgent: "launch", defaultAccountId: "acc-1" });
	});
	it("gives dev3 Agent the mode saved in Settings, never Bypass by itself", async () => {
		await call("automations.create", { ...base, agentId: "builtin-dev3" });
		expect(created()).toMatchObject({ agentId: "builtin-dev3", configId: "dev3-ask-changes" });
	});
	it("puts a dev3 Agent pick on Auto when Settings says so", async () => {
		saved.extra = { defaultLaunchConfigId: "dev3-ask-changes|model=mock/x", defaultLaunchAccountId: "auto" };
		await call("automations.create", { ...base, agentId: "builtin-dev3" });
		expect(created()).toMatchObject({ launch: { agentId: "builtin-dev3", configId: "dev3-ask-changes|model=mock/x", accountId: "auto" } });
	});
	it("never takes a consent to an API key, as the caller may be an agent", async () => {
		await call("automations.create", { ...base, apiKeyAccountId: "acc-1" });
		await call("automations.update", { projectId: "p", automationId: "auto-1", apiKeyAccountId: "acc-1", agentId: "default" });
		expect(created()).not.toHaveProperty("apiKeyAccountId");
		expect(updated()).not.toHaveProperty("apiKeyAccountId");
	});
	it("leaves the agent alone when an update names none", async () => {
		await call("automations.update", { projectId: "p", automationId: "auto-1", name: "Renamed" });
		expect(updated()).toEqual({ name: "Renamed" });
	});
});
