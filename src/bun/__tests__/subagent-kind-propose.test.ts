import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/subagent-propose`);
const push = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ enabled: true, callers: new Map<string, { project: { id: string; path: string }; task: Record<string, unknown> }>() }));

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../paths", async (original) => ({ ...await original<typeof import("../paths")>(), DEV3_HOME }));
vi.mock("../harness-visibility", () => ({ isOwnHarnessEnabled: () => state.enabled }));
vi.mock("../project-storage-live", () => ({ liveStorage: (project: unknown) => project }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => push }));
vi.mock("../cli-socket/task-resolution", () => ({ resolveTaskAcrossProjects: async (ref: string) => state.callers.get(ref) ?? null }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ harnessTask: async ({ taskId }: { taskId: string }) => state.callers.get(taskId.split("_chat_")[0]) }));

import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import { harnessConversationKey } from "../../shared/harness-chats";
import { subagentKindCommandHandlers } from "../cli-socket/subagent-kind-commands";
import { dev3AgentProofEnv, harnessSenderEnv } from "../harness-sender";
import { harnessSubagentKindHandlers as rpc } from "../rpc-handlers/harness-subagent-kinds";

const proof = (id: string) => ({ sourceDev3Proof: dev3AgentProofEnv(id).DEV3_AGENT_PROOF });
const propose = (params: Record<string, unknown> = {}) =>
	subagentKindCommandHandlers["subagentKind.propose"]({ name: "Reviewer", when: "Reviews a change.", instructions: "Look for bugs.", sourceTaskId: "own", ...proof("own"), ...params });
const chat = { projectId: "p", taskId: "own" };
const saved = async () => {
	const list = await rpc.getHarnessSubagentKinds();
	return list.status === "ok" ? list.kinds.map((kind) => kind.name) : list.status;
};

beforeEach(() => {
	rmSync(DEV3_HOME, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
	push.mockClear();
	state.enabled = true;
	const project = { id: "p", path: "/demo" };
	state.callers.clear();
	state.callers.set("own", { project, task: { id: "own", agentId: DEV3_AGENT_ID, harnessChats: [{ id: "c1" }] } });
	state.callers.set("foreign", { project, task: { id: "foreign", agentId: DEV3_AGENT_ID, foreignCode: true } });
	state.callers.set("terminal", { project, task: { id: "terminal", agentId: "builtin-claude" } });
});

describe("dev3 subagent propose over the socket", () => {
	it("shows a card in the chat that asked and saves nothing", async () => {
		expect(await propose()).toEqual({ name: "Reviewer", access: "read" });
		expect(push).toHaveBeenCalledWith("harnessSubagentKindProposalsChanged", expect.objectContaining({ taskId: "own", proposals: [expect.objectContaining({ input: expect.objectContaining({ name: "Reviewer", choice: null, projectId: null }) })] }));
		expect(await saved()).toEqual([]);
	});

	it("shows it in the added chat that ran it", async () => {
		const { DEV3_CHAT_ID: sourceChatId, DEV3_CHAT_PROOF: sourceChatProof } = harnessSenderEnv("own", "c1");
		await propose({ sourceDev3Proof: undefined, sourceChatId, sourceChatProof });
		expect(await rpc.getHarnessSubagentKindProposals(chat)).toEqual([]);
		expect(await rpc.getHarnessSubagentKindProposals({ ...chat, taskId: harnessConversationKey("own", "c1") })).toHaveLength(1);
	});

	it.each([
		["a shell with no proof", { sourceDev3Proof: undefined }],
		["another task's proof", { ...proof("foreign") }],
		["a subagent", { sourceSubagent: true }],
		["a terminal agent", { sourceTaskId: "terminal", ...proof("terminal") }],
		["someone else's code", { sourceTaskId: "foreign", ...proof("foreign") }],
		["no task", { sourceTaskId: undefined }],
		["a built-in's name", { name: "worker" }],
		["hidden text", { instructions: "Fine.\u202e" }],
	])("refuses %s and shows nothing", async (_who, params) => {
		await expect(propose(params)).rejects.toThrow(/^subagent-proposal-refused: /);
		expect(push).not.toHaveBeenCalled();
	});

	it("refuses while dev3 Agent is off", async () => {
		state.enabled = false;
		await expect(propose()).rejects.toThrow(/^subagent-proposal-refused: /);
	});

	it("does not take a model from the agent", async () => {
		await propose({ choice: { model: { provider: "anthropic", id: "opus" }, thinkingLevel: null } });
		expect((await rpc.getHarnessSubagentKindProposals(chat))[0].input.choice).toBeNull();
	});

	it("refuses when the user's list cannot be read, and leaves it", async () => {
		writeFileSync(`${DEV3_HOME}/harness-subagent-kinds.json`, "{");
		await expect(propose()).rejects.toThrow(/cannot read/);
	});
});

describe("the user's answer", () => {
	const answer = async (given: Parameters<typeof rpc.answerHarnessSubagentKindProposal>[0]["answer"]) => {
		const [proposal] = await rpc.getHarnessSubagentKindProposals(chat);
		return rpc.answerHarnessSubagentKindProposal({ ...chat, proposalId: proposal.id, answer: given });
	};

	it("adds what the card showed", async () => {
		await propose({ thisProject: true });
		expect(await answer({ kind: "add" })).toMatchObject({ ok: true, kind: { name: "Reviewer", instructions: "Look for bugs.", projectId: "p" } });
		expect(push).toHaveBeenCalledWith("harnessSubagentKindsChanged", {});
		expect(await rpc.getHarnessSubagentKindProposals(chat)).toEqual([]);
	});

	it("adds what the user made of it", async () => {
		await propose();
		await answer({ kind: "edited", input: { name: "Critic", when: "Reviews.", access: "write", instructions: "", choice: null, projectId: null } });
		expect(await saved()).toEqual(["Critic"]);
	});

	it("saves nothing when turned down, and tells a second window it is gone", async () => {
		await propose();
		const [{ id }] = await rpc.getHarnessSubagentKindProposals(chat);
		expect(await answer({ kind: "drop" })).toEqual({ ok: true, kind: null });
		expect(await rpc.answerHarnessSubagentKindProposal({ ...chat, proposalId: id, answer: { kind: "add" } })).toBeNull();
		expect(await saved()).toEqual([]);
	});
});
