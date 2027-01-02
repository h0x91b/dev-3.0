import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AgentAccountsState } from "../../../shared/agent-accounts";
import type { AgentRateLimitSnapshot, AgentRateLimitsReport } from "../../../shared/rate-limits";
import type { CodingAgent, Task } from "../../../shared/types";
import { noteChatAccount } from "../../harness/chat-account";
import { useOpenTaskUsage } from "../useOpenTaskUsage";
import { OWN_AGENT_NAME } from "../../../shared/own-agent-name";

const agents = [{ id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [] }, { id: "builtin-dev3", name: OWN_AGENT_NAME, baseCommand: "", configurations: [] }] as unknown as CodingAgent[];
vi.mock("../useAgents", () => ({ useAgents: () => agents }));

const usage = (accountId: string, usedPercent: number, providerId?: string): AgentRateLimitSnapshot => ({
	source: "claude", accountId, ...(providerId ? { providerId } : {}), capturedAt: 1, windows: [{ id: "five_hour", usedPercent, resetsAt: null, windowMinutes: 300 }], creditsBalance: null, monthlyCredits: null, planType: null,
});
const report: AgentRateLimitsReport = { generatedAt: 1, snapshots: [usage("north", 99), usage("south", 7)], dev3Agent: [usage("a", 99, "anthropic"), usage("b", 7, "anthropic")] };
const account = (id: string) => ({ id, kind: "claude", label: id, auth: "oauth", api: null, createdAt: 0, identity: { email: "sam@example.com", organization: id, plan: null, planLabel: null, accountId: "sam", organizationId: id } });
const accounts = { claude: { accounts: ["north", "south", "idle"].map(account), activeId: "south", systemConfigDir: "~/.claude", systemIdentity: null }, codex: { accounts: [], activeId: null, currentIdentity: null } } as unknown as AgentAccountsState;
const shown = (task: Partial<Task> | undefined) => renderHook(() => useOpenTaskUsage(task as Task | undefined, report, accounts, null)).result;
const figures = (current: ReturnType<typeof useOpenTaskUsage>) => [current?.team ?? current?.name, current?.snap?.windows[0].usedPercent];

it("shows the account of the open task's agent, and never another's where nobody measured it", () => {
	const terminal = (accountId?: string) => ({ id: "t", agentId: "builtin-claude", accountId });
	expect(figures(shown(terminal("north")).current)).toEqual(["north", 99]);
	expect(figures(shown(terminal("idle")).current)).toEqual(["idle", undefined]);
	expect(figures(shown(terminal()).current)).toEqual(["Claude", undefined]);
	expect(shown(undefined).current).toBeNull();
});

it("follows the chat's account as soon as it changes", () => {
	const result = shown({ id: "chat", agentId: "builtin-dev3" });
	expect(result.current?.snap).toBeNull();
	act(() => noteChatAccount("chat", { accountId: "a", provider: "anthropic", team: "North", name: null, payPerUse: false, mode: "auto" }));
	expect(figures(result.current)).toEqual(["North", 99]);
	act(() => noteChatAccount("chat", { accountId: "b", provider: "anthropic", team: "South", name: null, payPerUse: false, mode: "auto" }));
	expect(figures(result.current)).toEqual(["South", 7]);
	act(() => noteChatAccount("chat", { accountId: "b", provider: "openai", team: "South", name: null, payPerUse: false, mode: "auto" }));
	expect(result.current?.snap).toBeNull();
	// The same provider paid by a key: the subscription's figures are not what this chat spends.
	act(() => noteChatAccount("chat", { accountId: "a", provider: "anthropic", team: null, name: null, payPerUse: true, mode: "auto" }));
	expect(result.current).toMatchObject({ snap: null, payPerUse: true, mode: "auto" });
});
