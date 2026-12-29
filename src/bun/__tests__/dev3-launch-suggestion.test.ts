import { beforeEach, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

const world = vi.hoisted(() => ({ signedIn: true, settings: {} as Record<string, unknown> }));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => world.settings), loadSettingsSync: vi.fn(() => world.settings) }));
vi.mock("../harness/accounts", async (original) => ({
	...await original<typeof import("../harness/accounts")>(),
	harnessComposerAccounts: () => ({ accounts: [{ id: "a", label: "A", signedIn: world.signedIn, signIns: [] }], activeId: "a" }),
}));
vi.mock("../rpc-handlers/settings-config", () => ({ settingsConfigHandlers: {} }));
vi.mock("../rpc-handlers/tmux-pty", () => ({ tmuxPtyHandlers: {}, taskTerminalAlive: vi.fn() }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: vi.fn() }));
vi.mock("../coordinator-dev3-readiness", () => ({ accountModels: async () => [{ provider: "mock", id: "x", name: "X" }] }));

import { validateLaunchSuggestion } from "../cli-agent-spawn";
import { setOwnHarnessEnabled } from "../harness-visibility";

const NEVER = "dev3-never-ask";
const ASK = "dev3-ask-changes";
const suggest = (configId: string | null = null, target?: Partial<Task>) => validateLaunchSuggestion({ agentId: "builtin-dev3", configId }, target);

beforeEach(() => {
	setOwnHarnessEnabled(true);
	world.signedIn = true;
	world.settings = { defaultAgentId: "builtin-claude", defaultConfigId: "c" };
});

it("preselects dev3 Agent on the user's own mode and model, and never names an account", async () => {
	expect(await suggest()).toEqual({ agentId: "builtin-dev3", configId: NEVER });
	expect(await suggest(`${ASK}|model=mock/x`)).toEqual({ agentId: "builtin-dev3", configId: `${ASK}|model=mock/x` });
	world.settings = { ...world.settings, defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: `${ASK}|model=mock/x`, defaultLaunchAccountId: "auto" };
	expect(await suggest()).toEqual({ agentId: "builtin-dev3", configId: `${ASK}|model=mock/x` });
});

it("refuses with the reason before any dialog when dev3 Agent cannot run the task", async () => {
	await expect(suggest("claude-default")).rejects.toThrow("Unknown config");
	await expect(suggest(`${NEVER}|model=mock/typo`)).rejects.toThrow("mock/typo");
	await expect(suggest(null, { seq: 7, status: "completed", worktreePath: null, agentId: "builtin-claude" })).rejects.toThrow("already ran in a terminal");
	world.signedIn = false;
	await expect(suggest()).rejects.toThrow("not signed in");
	setOwnHarnessEnabled(false);
	await expect(suggest()).rejects.toThrow("is off");
});
