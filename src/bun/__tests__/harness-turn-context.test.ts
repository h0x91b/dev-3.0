import { beforeEach, describe, expect, it, vi } from "vitest";
import { COORDINATOR_PROMPT, type Project, type Task } from "../../shared/types";

vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../user-profile-store", () => ({ loadTurnProfile: vi.fn(async () => ({ section: "", topics: [] })) }));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({ coordinatorQuestions: "both" })) }));
vi.mock("../harness-task-env", () => ({ dev3TaskEnv: vi.fn(async () => ({ DEV3_TASK_ID: "t1", DEV3_PORT0: "4100" })), harnessClaudeDir: vi.fn(async () => "/pinned-claude") }));

vi.mock("../harness/subagent-kind-store", () => ({ readSubagentKinds: vi.fn(() => ({ status: "ok", kinds: [], unknown: [] })) }));

import * as data from "../data";
import { dev3TaskEnv } from "../harness-task-env";
import { loadSettings } from "../settings";
import { harnessTurnContext } from "../harness-turn-context";
import { harnessSkillBodyFor } from "../../shared/agent-skill-content";
import { harnessConversationKey } from "../../shared/harness-chats";
import { primarySender } from "../harness-sender";
import { setOwnHarnessEnabled } from "../harness-visibility";

const project = { id: "p1", path: "/repo", kind: undefined } as unknown as Project;
const task = { id: "t1", worktreePath: "/wt", branchName: "feat/x", notes: [] } as unknown as Task;
const ids = { projectId: "p1", taskId: "t1" };

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(data.getProject).mockResolvedValue(project);
	vi.mocked(data.getTask).mockResolvedValue(task);
});

describe("a dev3 harness turn's context", () => {
	it("carries the task's env and the harness protocol, with no notes block when there are none", async () => {
		const context = await harnessTurnContext(ids);
		expect(dev3TaskEnv).toHaveBeenCalledWith(project, task, "/wt", "feat/x");
		expect(context.taskEnv).toEqual({ DEV3_TASK_ID: "t1", DEV3_PORT0: "4100" });
		expect(context.appendSystemPrompt).toEqual([{ part: "protocol", text: harnessSkillBodyFor("worktree") }]);
	});

	it("hands a dev3 task's own conversation the proof its coordinator commands need, and nothing else gets it", async () => {
		const dev3 = { ...task, agentId: "builtin-dev3", taskType: "coordinator" } as unknown as Task;
		vi.mocked(data.getTask).mockResolvedValue(dev3);
		const proof = (await harnessTurnContext(ids)).taskEnv?.DEV3_AGENT_PROOF;
		expect(proof).toMatch(/^[a-f0-9]{64}$/);
		expect(await primarySender(dev3, { sourceDev3Proof: proof })).toBe(true);
		vi.mocked(data.getTask).mockResolvedValue(task);
		expect((await harnessTurnContext(ids)).taskEnv).not.toHaveProperty("DEV3_AGENT_PROOF");
	});

	it("lets a turn offer messages to other tasks, never one on somebody else's code", async () => {
		expect((await harnessTurnContext(ids)).messageOffers).toBeDefined();
		vi.mocked(data.getTask).mockResolvedValue({ ...task, foreignCode: true } as unknown as Task);
		expect(await harnessTurnContext(ids)).not.toHaveProperty("messageOffers");
	});

	it("gives no topics while the user keeps a coordinator's questions in the chat", async () => {
		vi.mocked(loadSettings).mockResolvedValueOnce({} as never);
		vi.mocked(data.getTask).mockResolvedValue({ ...task, agentId: "builtin-dev3", taskType: "coordinator" } as unknown as Task);
		expect(await harnessTurnContext(ids)).not.toHaveProperty("topics");
	});

	it("gives topics to a coordinator's primary conversation only, never an added chat or somebody else's code", async () => {
		setOwnHarnessEnabled(true);
		const chat = { id: "c1", configId: "cfg", accountId: "a", accountLabel: "A" };
		const topicsOf = async (over: Record<string, unknown>, chatId?: string) => {
			vi.mocked(data.getTask).mockResolvedValue({ ...task, ...over } as unknown as Task);
			return (await harnessTurnContext(chatId ? { ...ids, taskId: harnessConversationKey("t1", chatId) } : ids)).topics;
		};
		expect(await topicsOf({ agentId: "builtin-dev3", taskType: "coordinator" })).toBe(true);
		expect(await topicsOf({ taskType: "coordinator", harnessChats: [chat], primaryChatId: "c1" }, "c1")).toBe(true);
		expect(await topicsOf({ agentId: "builtin-dev3", taskType: "coordinator", harnessChats: [chat] }, "c1")).toBeUndefined();
		expect(await topicsOf({ agentId: "builtin-dev3", taskType: "coordinator", foreignCode: true })).toBeUndefined();
		expect(await topicsOf({})).toBeUndefined();
	});

	describe("a coordinator's own rules", () => {
		const chat = { id: "c1", configId: "cfg", accountId: "a", accountLabel: "A" };
		const protocolOf = async (over: Record<string, unknown>, chatId?: string) => {
			vi.mocked(data.getTask).mockResolvedValue({ ...task, ...over } as unknown as Task);
			return (await harnessTurnContext(chatId ? { ...ids, taskId: harnessConversationKey("t1", chatId) } : ids)).appendSystemPrompt?.[0]?.text ?? "";
		};
		const plain = harnessSkillBodyFor("worktree");

		it("never reach a chat that does not speak for the coordinator, or any other task", async () => {
			setOwnHarnessEnabled(true);
			expect(await protocolOf({ taskType: "coordinator", harnessChats: [chat, { ...chat, id: "c2" }], primaryChatId: "c2" }, "c1")).toBe(plain);
			for (const taskType of [undefined, "pr-review", "board-cleanup"]) expect(await protocolOf({ agentId: "builtin-dev3", taskType })).toBe(plain);
		});

		// The conversation holds the brief only until a compaction or a move to another chat drops it.
		it("carry the whole brief in force on every turn, however the task became a coordinator", async () => {
			const coordinator = { agentId: "builtin-dev3", taskType: "coordinator", description: "Lead the release" };
			const text = await protocolOf(coordinator);
			expect(text).toContain(COORDINATOR_PROMPT);
			expect(text.split("== PRIORITY ==")).toHaveLength(2);
			vi.mocked(data.getProject).mockResolvedValue({ ...project, coordinatorPrompt: "Mine." });
			const own = await protocolOf(coordinator);
			expect(own).toContain("Mine.");
			expect(own).not.toContain("== PRIORITY ==");
		});
	});
});

