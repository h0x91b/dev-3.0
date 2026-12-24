import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES } from "../../shared/dev3-agent";
import { harnessConversationKey } from "../../shared/harness-chats";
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
import { SUBAGENT_ROLES_FILE } from "../harness/subagent-role-store";
import { DEV3_HOME } from "../paths";
import { _setHarnessConversationDeps } from "../rpc-handlers/harness-conversation";
import { harnessSubagentRoleHandlers as rpc, routedChat, subagentRouting } from "../rpc-handlers/harness-subagent-roles";

let project: Project;
let task: Task;
let main: { projectId: string; taskId: string };
let side: { projectId: string; taskId: string };
const pick = { accountId: "gpt", model: { provider: "openai", id: "terra" }, thinkingLevel: "high" as const };

beforeEach(async () => {
	requireTestSandbox();
	rmSync(join(DEV3_HOME, SUBAGENT_ROLES_FILE), { force: true });
	pushed.length = 0;
	setOwnHarnessEnabled(true);
	const path = mkdtempSync(join(tmpdir(), "dev3-test-roles-"));
	mkdirSync(join(path, ".git"));
	project = { id: path.split(/[\\/]/).pop(), path, name: "roles fixture", defaultBaseBranch: "main" } as Project;
	vi.spyOn(data, "getProject").mockResolvedValue(project);
	task = await data.addTask(project, "Roles", "in-progress", { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_ASK_CHANGES, accountId: "gpt" });
	_setHarnessConversationDeps({
		harnessAccounts: async () => ({ accounts: [{ id: "gpt", label: "Sample", signedIn: true, email: null, signIns: [{ provider: "openai", type: "oauth" }] }], activeId: "gpt" }),
		account: async (id) => ({ id, agentDir: path }),
		worker: () => ({ models: async () => [{ provider: "openai", id: "terra", name: "Terra", thinkingLevels: ["low", "high"] }] }) as never,
		liveTask: async () => null, push: () => {}, reconcile: async () => {},
	});
	await data.updateTask(project, task.id, { harnessChats: [{ id: "side", configId: DEV3_MODE_ASK_CHANGES, accountId: "gpt", accountLabel: "Sample" }] });
	main = { projectId: project.id, taskId: task.id };
	side = { projectId: project.id, taskId: harnessConversationKey(task.id, "side") };
});

afterEach(() => {
	vi.restoreAllMocks();
	setOwnHarnessEnabled(false);
});

describe("who does a subagent role", () => {
	it("is shared by every chat until one has its own", async () => {
		await rpc.setHarnessSubagentRole({ scope: "shared", role: "worker", pick });
		await rpc.setHarnessSubagentRole({ ...side, scope: "chat", role: "worker", pick: { ...pick, thinkingLevel: "low" } });
		expect((await rpc.getHarnessSubagentRoles(main)).chat).toEqual({});
		expect(await rpc.getHarnessSubagentRoles(side)).toMatchObject({ shared: { worker: { thinkingLevel: "high", payment: "subscription" } }, chat: { worker: { thinkingLevel: "low" } } });
	});

	it("goes back to the shared choice, and keeps the chat's other roles", async () => {
		for (const role of ["worker", "scout"] as const) await rpc.setHarnessSubagentRole({ ...main, scope: "chat", role, pick });
		await rpc.setHarnessSubagentRole({ ...main, scope: "chat", role: "worker", pick: null });
		expect(Object.keys((await rpc.getHarnessSubagentRoles(main)).chat)).toEqual(["scout"]);
	});

	it("is not saved when the account cannot do it", async () => {
		expect(await rpc.setHarnessSubagentRole({ scope: "shared", role: "vision", pick })).toEqual({ problem: { code: "images", model: "Terra" } });
		expect((await rpc.getHarnessSubagentRoles({})).shared).toEqual({});
	});

	it("is asked for in the chat whose subagent waits, and that chat alone answers it", async () => {
		const waiting = subagentRouting.prepare(routedChat(main), { childId: "1", label: "job", role: "scout" });
		await vi.waitFor(() => expect(pushed).toContainEqual(["harnessSubagentSetupChanged", expect.objectContaining({ taskId: main.taskId })]));
		expect(await rpc.getHarnessSubagentSetup(side)).toEqual([]);
		await rpc.answerHarnessSubagentSetup({ ...side, answers: [{ key: "role:scout", pick: null }], scope: "chat" });
		await rpc.answerHarnessSubagentSetup({ ...main, answers: [{ key: "role:scout", pick }], scope: "chat" });
		expect(await waiting).toMatchObject({ ok: true, route: { from: "chat" } });
	});

	describe("on Auto", () => {
		const signIns = (type: "oauth" | "api_key") => [{ provider: "openai", type }];
		const accounts = [
			{ id: "busy", label: "Busy", signedIn: true, email: null, signIns: signIns("oauth") },
			{ id: "free", label: "Free", signedIn: true, email: null, signIns: signIns("oauth") },
			{ id: "metered", label: "Metered", signedIn: true, email: null, signIns: signIns("api_key") },
		];
		const models = async () => [{ provider: "openai", id: "terra", name: "Terra", thinkingLevels: ["low" as const, "high" as const] }];
		const auto = { ...pick, accountId: AUTO_ACCOUNT_ID };
		const prepare = () => subagentRouting.prepare(routedChat(main), { childId: "1", label: "job", role: "worker" });

		async function withUsage(used: Record<string, number>) {
			_setHarnessConversationDeps({ harnessAccounts: async () => ({ accounts, activeId: "busy" }), account: async (id) => ({ id, agentDir: project.path }), worker: () => ({ models }) as never, liveTask: async () => null, push: () => {}, reconcile: async () => {} });
			_setHarnessAutoDeps({
				accounts: async () => ({ accounts }), models,
				reading: (id) => (id in used ? { capturedAt: Date.now(), windows: [{ id: "primary", usedPercent: used[id], resetsAt: Date.now() + 3_600_000, windowMinutes: 300 }] } : null),
			});
			await rpc.setHarnessSubagentRole({ scope: "shared", role: "worker", pick: auto });
		}
		afterEach(() => _setHarnessAutoDeps({}));

		it("runs on the subscription with the most measured room", async () => {
			await withUsage({ busy: 90, free: 10 });
			expect(await prepare()).toMatchObject({ ok: true, route: { accountId: "free", auto: true, payment: "subscription" } });
		});

		it("fails with nothing measured instead of guessing", async () => {
			await withUsage({});
			expect(await prepare()).toMatchObject({ ok: false, code: "unavailable", problem: { code: "auto-no-data" } });
		});

		it("never falls back to an account that pays by API key", async () => {
			await withUsage({ busy: 100, free: 100 });
			expect(await prepare()).toMatchObject({ ok: false, code: "unavailable", problem: { code: "auto-limits" } });
		});
	});

	it("refuses malformed choices", async () => {
		await expect(rpc.setHarnessSubagentRole({ scope: "shared", role: "painter" as never, pick })).rejects.toThrow();
		await expect(rpc.setHarnessSubagentRole({ scope: "chat", role: "worker", pick })).rejects.toThrow();
		await expect(rpc.setHarnessSubagentRole({ scope: "shared", role: "worker", pick: { ...pick, thinkingLevel: "huge" as never } })).rejects.toThrow();
	});
});
