import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES } from "../../shared/dev3-agent";
import type { Project, Task } from "../../shared/types";
import { requireTestSandbox } from "../../../test-isolation";

const pushed = vi.hoisted(() => [] as [string, unknown][]);
vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../harness-handoff", () => ({ prepareHarnessHandoff: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => (name: string, payload: unknown) => pushed.push([name, payload]) }));
vi.mock("../harness-turn-status", () => ({ applyHarnessTurnChange: vi.fn(async () => {}), reconcileHarnessTask: vi.fn(async () => {}), recoverHarnessTask: vi.fn(async () => {}) }));

import * as data from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { AUTO_ACCOUNT_ID } from "../../shared/agent-accounts";
import { _setHarnessAutoDeps } from "../harness/auto-account";
import { subagentRequest } from "../harness/subagents";
import { saveSharedRoles, SUBAGENT_INSTRUCTIONS_FILE, SUBAGENT_ACCOUNTS_FILE, SUBAGENT_ROLES_FILE } from "../harness/subagent-role-store";
import { DEV3_HOME } from "../paths";
import { _setHarnessConversationDeps } from "../rpc-handlers/harness-conversation";
import { harnessSubagentRoleHandlers as rpc, routedChat, subagentRouting } from "../rpc-handlers/harness-subagent-roles";

let project: Project;
let task: Task;
let main: { projectId: string; taskId: string };
const pick = { model: { provider: "openai", id: "terra" }, thinkingLevel: "high" as const };

beforeEach(async () => {
	requireTestSandbox();
	for (const file of [SUBAGENT_ROLES_FILE, SUBAGENT_ACCOUNTS_FILE, SUBAGENT_INSTRUCTIONS_FILE]) rmSync(join(DEV3_HOME, file), { force: true });
	pushed.length = 0;
	setOwnHarnessEnabled(true);
	const path = mkdtempSync(join(tmpdir(), "dev3-test-roles-"));
	mkdirSync(join(path, ".git"));
	project = { id: path.split(/[\\/]/).pop(), path, name: "roles fixture", defaultBaseBranch: "main" } as Project;
	vi.spyOn(data, "getProject").mockResolvedValue(project);
	task = await data.addTask(project, "Roles", "in-progress", { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_ASK_CHANGES, accountId: "gpt" });
	_setHarnessConversationDeps({
		harnessAccounts: async () => ({ accounts: [{ id: "gpt", label: "Sample", signedIn: true, signIns: [{ provider: "openai", type: "oauth" }] }], activeId: "gpt" }),
		account: async (id) => ({ id, agentDir: path }),
		worker: () => ({ models: async () => [{ provider: "openai", id: "terra", name: "Terra", thinkingLevels: ["low", "high"] }] }) as never,
		liveTask: async () => null, push: () => {}, reconcile: async () => {},
	});
	await data.updateTask(project, task.id, { harnessChats: [{ id: "side", configId: DEV3_MODE_ASK_CHANGES, accountId: "gpt", accountLabel: "Sample" }] });
	main = { projectId: project.id, taskId: task.id };
});

afterEach(() => {
	vi.restoreAllMocks();
	setOwnHarnessEnabled(false);
});

describe("who does a subagent role", () => {
	it("saves \"Same as the chat\" for every chat, and the default only in a chat that sets it over a saved choice", async () => {
		const follow = (scope: "shared" | "chat", how: "inherit" | "lower") => rpc.setHarnessSubagentRole({ ...main, scope, role: "worker", pick: how });
		const saved = () => JSON.parse(readFileSync(join(DEV3_HOME, SUBAGENT_ROLES_FILE), "utf8"));
		expect(await follow("shared", "inherit")).toMatchObject({ settings: { shared: { worker: "inherit" } } });
		expect(saved()).toEqual({ roles: { worker: "inherit" } });
		expect(await follow("chat", "lower")).toMatchObject({ settings: { chat: { worker: "lower" } } });
		await follow("shared", "lower");
		expect(saved()).toEqual({ roles: {} });
		expect(await follow("chat", "lower")).toMatchObject({ settings: { shared: {}, chat: {} } });
		await rpc.setHarnessSubagentRole({ ...main, scope: "chat", role: "worker", pick });
		await follow("chat", "inherit");
		expect((await data.getTask(project, task.id)).harnessSubagentRoles).toEqual({ worker: "inherit" });
	});

	it("keeps old model choices and sends additions only to the intended built-in role", async () => {
		await saveSharedRoles({ worker: "inherit" });
		expect(await rpc.getHarnessSubagentRoles({})).toMatchObject({ shared: { worker: "inherit" }, instructions: {} });
		const text = "Check dates in UTC.";
		await rpc.setHarnessSubagentInstructions({ role: "reviewer", text });
		await rpc.setHarnessSubagentRole({ scope: "shared", role: "reviewer", pick: "lower" });
		expect(await rpc.getHarnessSubagentRoles({})).toMatchObject({ shared: { worker: "inherit", reviewer: "lower" }, instructions: { reviewer: text } });
		const prompt = (role: "reviewer" | "worker") => subagentRequest({ sessionDir: project.path, sessionId: "chat", runId: "run" } as Parameters<typeof subagentRequest>[0], "1", { role, task: "Check" }, undefined).appendSystemPrompt?.[0].text;
		expect(prompt("reviewer")).toContain(text);
		expect(prompt("worker")).not.toContain(text);
		await rpc.setHarnessSubagentInstructions({ role: "reviewer", text: "" });
		expect(prompt("reviewer")).not.toContain(text);
	});

	describe("with several accounts", () => {
		const signIns = (type: "oauth" | "api_key") => [{ provider: "openai", type }];
		const accounts = [
			{ id: "busy", label: "Busy", signedIn: true, signIns: signIns("oauth") },
			{ id: "free", label: "Free", signedIn: true, signIns: signIns("oauth") },
			{ id: "metered", label: "Metered", signedIn: true, signIns: signIns("api_key") },
		];
		const models = async () => [{ provider: "openai", id: "terra", name: "Terra", thinkingLevels: ["low" as const, "high" as const] }];
		/** As an older dev3 saved it. */
		const auto = { ...pick, accountId: AUTO_ACCOUNT_ID, payment: "subscription" as const };
		const prepare = () => subagentRouting.prepare(routedChat(main), { childId: "1", label: "job", role: "worker" });

		async function withUsage(used: Record<string, number>) {
			_setHarnessConversationDeps({ harnessAccounts: async () => ({ accounts, activeId: "busy" }), account: async (id) => ({ id, agentDir: project.path }), worker: () => ({ models }) as never, liveTask: async () => null, push: () => {}, reconcile: async () => {} });
			_setHarnessAutoDeps({
				accounts: async () => ({ accounts }), models,
				reading: (id) => (id in used ? { capturedAt: Date.now(), windows: [{ id: "primary", usedPercent: used[id], resetsAt: Date.now() + 3_600_000, windowMinutes: 300 }] } : null),
			});
			await saveSharedRoles({ worker: auto });
		}
		afterEach(() => _setHarnessAutoDeps({}));

		it("asks once the account kept to is spent, and offers no key beside a subscription", async () => {
			await withUsage({ busy: 100, free: 10 });
			expect(await rpc.setHarnessSubagentAccount({ provider: "openai", accountId: "busy" })).toMatchObject({ settings: { providers: [{ chosen: "busy" }] } });
			const waiting = prepare();
			await vi.waitFor(async () => expect(await rpc.getHarnessSubagentSetup(main)).toMatchObject([{ account: { why: { code: "limit" }, options: [{ accountId: "free" }] } }]));
			await rpc.answerHarnessSubagentSetup({ ...main, answers: [{ key: "account:openai" }], scope: "shared" });
			expect(await waiting).toMatchObject({ ok: false, code: "cancelled" });
		});

		it("refuses an account that is not signed in to the provider", async () => {
			await withUsage({});
			expect(await rpc.setHarnessSubagentAccount({ provider: "openai", accountId: "nobody" })).toEqual({ problem: { code: "removed" } });
			await expect(rpc.setHarnessSubagentAccount({ provider: "openai", accountId: 5 as never })).rejects.toThrow();
		});
	});
});
