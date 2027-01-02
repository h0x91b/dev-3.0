import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV3_AGENT_ID, DEV3_MODE_ASK_CHANGES, dev3ConfigId } from "../../shared/dev3-agent";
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
import { _setHarnessAccountsDeps, harnessAccountsHandlers } from "../rpc-handlers/harness-accounts";
import { defaultHarnessAccountsRoot, harnessAccountDir, harnessKeyPrint, registerHarnessAccount } from "../harness/accounts";
import { _setHarnessAutoDeps } from "../harness/auto-account";
import { subagentRequest } from "../harness/subagents";
import { appendLedger } from "../harness/ledger";
import { acquireRunLock, markDev3HostThread } from "../harness/lock";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { readSubagentAccounts, saveSharedRoles, SUBAGENT_INSTRUCTIONS_FILE, SUBAGENT_ACCOUNTS_FILE, SUBAGENT_ROLES_FILE } from "../harness/subagent-role-store";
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

	describe("a yes to a chat's key, given after the chat changed and before any recheck", () => {
		const CODEX = { provider: "openai-codex", id: "sol" };
		const models = [{ ...pick.model, name: "Terra" }, { ...CODEX, name: "Sol", isDefault: true }];
		const key = { provider: "openai", type: "api_key" as const };
		const plan = { provider: "openai-codex", type: "oauth" as const };
		const config = (model: typeof CODEX | null) => dev3ConfigId(DEV3_MODE_ASK_CHANGES, model);
		const change = (to: Partial<Task>) => data.updateTask(project, task.id, to);
		let accounts: { id: string; label: string; signedIn: boolean; signIns: (typeof key | typeof plan)[] }[];
		let dir: string;
		const at = new Date().toISOString();

		beforeEach(async () => {
			accounts = [{ id: "gpt", label: "Sample", signedIn: true, signIns: [key, plan] }, { id: "other", label: "Other", signedIn: true, signIns: [plan] }];
			_setHarnessConversationDeps({ harnessAccounts: async () => ({ accounts, activeId: "gpt" }), account: async (id) => ({ id, agentDir: project.path }), worker: ({ id }) => ({ models: async () => (id === "gpt" ? models : Promise.reject(new Error("list down"))) }) as never, defaultModel: () => null, liveTask: async () => null, push: () => {}, reconcile: async () => {} });
			await change({ configId: config(pick.model) });
			dir = harnessTaskDataDir(DEV3_HOME, project, task.id);
			mkdirSync(dir, { recursive: true });
			appendLedger(dir, { type: "run-start", at, runId: "1", pid: 1, instance: "qa", route: { accountId: "gpt", model: pick.model, thinkingLevel: null }, payment: "api" });
		});

		/** The card opens, `then` happens, and the user says "always". */
		const answered = async (then: () => unknown) => {
			const job = subagentRouting.prepare(routedChat(main), { childId: "1", label: "job", role: "worker", session: { accountId: "gpt", model: pick.model, thinkingLevel: null, payment: "api" } });
			const shown = () => vi.waitFor(async () => {
				const [card] = await rpc.getHarnessSubagentSetup(main);
				expect(card).toBeDefined();
				return card;
			});
			const { key } = await shown();
			await then();
			await rpc.answerHarnessSubagentSetup({ ...main, answers: [{ key, accountId: "gpt" }], scope: "shared" });
			return { job, shown };
		};

		it.each<[string, () => unknown]>([
			["another account is picked, whose models cannot be read", () => change({ accountId: "other", configId: config(null) })],
			["the account's default is picked, which a subscription pays", () => change({ configId: config(null) })],
		])("is not taken when %s: the card says so", async (_, then) => {
			appendLedger(dir, { type: "run-end", at, runId: "1", outcome: "settled", piVersion: "1" });
			const { shown } = await answered(then);
			expect(readSubagentAccounts()).toEqual({});
			expect((await shown()).account?.why).toMatchObject({ code: "key", moved: true });
			await rpc.answerHarnessSubagentSetup({ ...main, answers: [{ key: (await shown()).key }], scope: "shared" });
		});

		it("is not saved once the account no longer has the key", async () => {
			const { job } = await answered(() => (accounts[0].signIns = [plan]));
			expect(readSubagentAccounts()).toEqual({});
			expect(await job).toMatchObject({ ok: false });
		});

		it("counts while the turn still runs on the key, and not once a crash cut it short", async () => {
			markDev3HostThread();
			const lock = acquireRunLock(dir, "1");
			if (!lock.ok) throw new Error("No lock");
			await change({ accountId: "other", configId: config(CODEX) });
			expect(await routedChat(main).runsOn()).toEqual({ accountId: "gpt", provider: "openai", payment: "api" });
			lock.lock.release();
			expect(await routedChat(main).runsOn()).toEqual({ accountId: "other", provider: "openai-codex", payment: "subscription" });
		});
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
		afterEach(() => {
			_setHarnessAutoDeps({});
			_setHarnessAccountsDeps({});
		});

		it("asks once the account its chat was given is spent, and offers no key beside a subscription", async () => {
			await withUsage({ busy: 100, free: 10 });
			await data.updateTask(project, task.id, { harnessSubscriptions: { openai: { mode: "picked", accountId: "busy" } } });
			const waiting = prepare();
			await vi.waitFor(async () => expect(await rpc.getHarnessSubagentSetup(main)).toMatchObject([{ account: { why: { code: "limit" }, options: [{ accountId: "free" }] } }]));
			await rpc.answerHarnessSubagentSetup({ ...main, answers: [{ key: "account:openai" }], scope: "shared" });
			expect(await waiting).toMatchObject({ ok: false, code: "cancelled" });
		});

		it("pays for every subagent by the key the task started on, also once the user replaced it in dev3, and asks for a key put there past dev3 or once that is taken back", async () => {
			await withUsage({});
			const dir = harnessAccountDir(defaultHarnessAccountsRoot(), "metered");
			mkdirSync(dir, { recursive: true });
			registerHarnessAccount("metered", "Metered");
			const store = (key: string) => writeFileSync(join(dir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key } }));
			store("synthetic-one");
			await data.updateTask(project, task.id, { accountId: "metered", configId: dev3ConfigId(DEV3_MODE_ASK_CHANGES, pick.model), harnessSubscriptions: { openai: { mode: "key", accountId: "metered", helpers: harnessKeyPrint("metered", "openai") ?? "" } } });
			const session = { accountId: "metered", model: pick.model, thinkingLevel: null, payment: "api" as const };
			const start = (asked = {}) => subagentRouting.prepare(routedChat(main), { childId: "1", label: "job", role: "worker", session, ...asked });
			for (const asked of [{}, { asked: { model: pick.model } }]) expect(await start(asked)).toMatchObject({ ok: true, route: { accountId: "metered", payment: "api" } });
			const asks = async () => {
				const waiting = start();
				await vi.waitFor(async () => expect(await rpc.getHarnessSubagentSetup(main)).toMatchObject([{ account: { why: { code: "key" } } }]));
				await rpc.answerHarnessSubagentSetup({ ...main, answers: [{ key: (await rpc.getHarnessSubagentSetup(main))[0].key }], scope: "shared" });
				expect(await waiting).toMatchObject({ ok: false });
				subagentRouting.userSpoke(task.id);
			};
			_setHarnessAccountsDeps({
				worker: () => ({ signInProviders: async () => [{ id: "openai", name: "OpenAI", apiKey: { name: "OpenAI API key" } }], signIn: async () => (store("synthetic-two"), { ok: true }), answerSignIn: () => {}, cancelSignIn: () => {}, terminate: async () => {} }),
				accountsChanged: () => {},
			});
			const replace = async () => {
				const { sessionId } = await harnessAccountsHandlers.openHarnessSignIn({ accountId: "metered" });
				await vi.waitFor(async () => expect(await harnessAccountsHandlers.getHarnessSignIn({ sessionId })).toMatchObject({ phase: "choose" }));
				expect(await harnessAccountsHandlers.startHarnessSignIn({ sessionId, providerId: "openai", method: "api_key" })).toMatchObject({ replacesKey: true });
				await vi.waitFor(async () => expect(await harnessAccountsHandlers.getHarnessSignIn({ sessionId })).toMatchObject({ phase: "succeeded" }));
				await harnessAccountsHandlers.closeHarnessSignIn({ sessionId });
			};
			store("synthetic-outside");
			await asks();
			store("synthetic-one");
			await replace();
			for (const asked of [{}, { asked: { model: pick.model } }]) expect(await start(asked)).toMatchObject({ ok: true });
			store("synthetic-outside");
			await asks();
			await replace();
			await asks();
			store("synthetic-one");
			expect(await start()).toMatchObject({ ok: true });
			expect((await rpc.forgetHarnessChatKey({ ...main, provider: "openai", accountId: "metered" })).settings.chatKeys).toEqual([]);
			await asks();
			await replace();
			await asks();
		});
	});
});
