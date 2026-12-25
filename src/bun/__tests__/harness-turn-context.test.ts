import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../user-profile-store", () => ({ loadTurnProfile: vi.fn(async () => ({ section: "", topics: [] })) }));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({})) }));
vi.mock("../harness-task-env", () => ({ dev3TaskEnv: vi.fn(async () => ({ DEV3_TASK_ID: "t1", DEV3_PORT0: "4100" })), harnessClaudeDir: vi.fn(async () => "/pinned-claude") }));

vi.mock("../harness/subagent-kind-store", () => ({ readSubagentKinds: vi.fn(() => ({ status: "ok", kinds: [], unknown: [] })) }));

import * as data from "../data";
import { loadTurnProfile } from "../user-profile-store";
import { readSubagentKinds } from "../harness/subagent-kind-store";
import { dev3TaskEnv, harnessClaudeDir } from "../harness-task-env";
import { harnessTurnContext } from "../harness-turn-context";
import { BALANCED_PROGRESS } from "../../shared/harness-progress";
import { harnessSkillBodyFor } from "../../shared/agent-skill-content";
import { harnessConversationKey } from "../../shared/harness-chats";
import { loadSettings } from "../settings";
import { primarySender } from "../harness-sender";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { COORDINATOR_DIGGING_RULES, COORDINATOR_PRIORITY_RULES, type GlobalSettings } from "../../shared/types";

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

	it("drops dev3 artifacts from the next turn once the project or the global setting turns them off", async () => {
		const protocol = async () => (await harnessTurnContext(ids)).appendSystemPrompt?.[0]?.text;
		vi.mocked(data.getProject).mockResolvedValue({ ...project, artifactTemplate: "disabled" } as Project);
		expect(await protocol()).toBe(harnessSkillBodyFor("worktree", true));
		vi.mocked(data.getProject).mockResolvedValue(project);
		expect(await protocol()).toBe(harnessSkillBodyFor("worktree"));
		vi.mocked(loadSettings).mockResolvedValueOnce({ artifactTemplate: "disabled" } as GlobalSettings);
		expect(await protocol()).toBe(harnessSkillBodyFor("worktree", true));
	});

	it("carries the user profile, read fresh for whose code the task runs", async () => {
		const topics = [{ id: "a", name: "Backend", level: "expert" as const, setBy: "person" as const, levelAt: 1 }];
		vi.mocked(loadTurnProfile).mockImplementation(async (foreign) => ({ section: foreign ? "levels only" : "levels and note", topics }));
		const own = await harnessTurnContext(ids);
		expect(own.appendSystemPrompt?.[1]).toEqual({ part: "profile", text: "levels and note" });
		expect(own.profileTopics).toEqual(topics);
		vi.mocked(data.getTask).mockResolvedValue({ ...task, foreignCode: true } as unknown as Task);
		expect((await harnessTurnContext(ids)).appendSystemPrompt?.[1]).toEqual({ part: "profile", text: "levels only" });
		vi.mocked(loadTurnProfile).mockResolvedValue({ section: "", topics: [] });
	});

	it("names the user's own subagents of this project outside the system prompt, and says nothing while they cannot be read", async () => {
		const kind = { id: "k", name: "Reviewer", when: "Reviews a change.", access: "read" as const, instructions: "SECRET", choice: null, projectId: null, revision: 1, updatedAt: "" };
		vi.mocked(readSubagentKinds).mockReturnValueOnce({ status: "ok", kinds: [kind, { ...kind, id: "o", name: "Elsewhere", projectId: "p2" }], unknown: [] });
		const context = await harnessTurnContext(ids);
		expect(context.subagentKinds).toContain("Reviewer");
		expect(context.subagentKinds).not.toMatch(/Elsewhere|SECRET/);
		expect(JSON.stringify(context.appendSystemPrompt)).not.toContain("Reviewer");
		vi.mocked(readSubagentKinds).mockReturnValueOnce({ status: "damaged" });
		expect(await harnessTurnContext(ids)).not.toHaveProperty("subagentKinds");
	});

	it("hands the turn the Claude folder the /skill: list reads, resolved on the host (review 2828)", async () => {
		const context = await harnessTurnContext(ids);
		expect(harnessClaudeDir).toHaveBeenCalledWith(project, task, "/wt");
		expect(context.claudeDir).toBe("/pinned-claude");
	});

	it("adds the task's recent notes as their own block", async () => {
		const note = { id: "n1", content: "Root cause: the lock is taken twice", createdAt: "2026-12-12T10:00:00.000Z", source: "agent" };
		vi.mocked(data.getTask).mockResolvedValue({ ...task, notes: [note] } as unknown as Task);
		const context = await harnessTurnContext(ids);
		expect(context.appendSystemPrompt).toHaveLength(2);
		expect(context.appendSystemPrompt?.[1]).toMatchObject({ part: "notes" });
		expect(context.appendSystemPrompt?.[1]?.text).toContain("## Recent dev3 notes on this task");
		expect(context.appendSystemPrompt?.[1]?.text).toContain("the lock is taken twice");
	});

	it("reads the response style fresh each turn, Balanced when none is stored, and leaves the system prompt alone", async () => {
		expect((await harnessTurnContext(ids)).responseStyle).toBe("balanced");
		const prompts = [];
		for (const level of ["minimal", "rich"] as const) {
			vi.mocked(loadSettings).mockResolvedValueOnce({ harnessResponseStyle: level } as GlobalSettings);
			const context = await harnessTurnContext(ids);
			expect(context.responseStyle).toBe(level);
			prompts.push(context.appendSystemPrompt);
		}
		expect(prompts[0]).toEqual(prompts[1]);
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

	it("asks for working updates in an ordinary task's chats, extra ones too, and in no coordinator, review, audit or foreign code", async () => {
		expect((await harnessTurnContext(ids)).progress).toEqual(BALANCED_PROGRESS);
		vi.mocked(data.getTask).mockResolvedValue({ ...task, harnessChats: [{ id: "c1" }] } as unknown as Task);
		expect((await harnessTurnContext({ ...ids, taskId: harnessConversationKey("t1", "c1") })).progress).toEqual(BALANCED_PROGRESS);
		for (const over of [{ taskType: "coordinator" }, { taskType: "pr-review" }, { taskType: "board-cleanup" }, { foreignCode: true }]) {
			vi.mocked(data.getTask).mockResolvedValue({ ...task, ...over } as unknown as Task);
			expect(await harnessTurnContext(ids)).not.toHaveProperty("progress");
		}
	});

	it("lets a turn offer messages to other tasks, never one on somebody else's code", async () => {
		expect((await harnessTurnContext(ids)).messageOffers).toBeDefined();
		vi.mocked(data.getTask).mockResolvedValue({ ...task, foreignCode: true } as unknown as Task);
		expect(await harnessTurnContext(ids)).not.toHaveProperty("messageOffers");
	});

	describe("a coordinator's own rules", () => {
		const chat = { id: "c1", configId: "cfg", accountId: "a", accountLabel: "A" };
		const protocolOf = async (over: Record<string, unknown>, chatId?: string) => {
			vi.mocked(data.getTask).mockResolvedValue({ ...task, ...over } as unknown as Task);
			return (await harnessTurnContext(chatId ? { ...ids, taskId: harnessConversationKey("t1", chatId) } : ids)).appendSystemPrompt?.[0]?.text ?? "";
		};
		const plain = harnessSkillBodyFor("worktree");
		const withRules = `${plain}\n\n${COORDINATOR_PRIORITY_RULES}\n\n${COORDINATOR_DIGGING_RULES}`;

		it("are in the system text of a fresh dev3 coordinator and of the primary one was migrated to, whatever its saved brief says", async () => {
			setOwnHarnessEnabled(true);
			expect(await protocolOf({ agentId: "builtin-dev3", taskType: "coordinator", description: "an old brief" })).toBe(withRules);
			expect(await protocolOf({ taskType: "coordinator", harnessChats: [chat], primaryChatId: "c1" }, "c1")).toBe(withRules);
		});

		it("never reach a chat that does not speak for the coordinator, or any other task", async () => {
			setOwnHarnessEnabled(true);
			expect(await protocolOf({ taskType: "coordinator", harnessChats: [chat, { ...chat, id: "c2" }], primaryChatId: "c2" }, "c1")).toBe(plain);
			for (const taskType of [undefined, "pr-review", "board-cleanup"]) expect(await protocolOf({ agentId: "builtin-dev3", taskType })).toBe(plain);
		});

		it("add nothing to a brief the user wrote, in the project or in Settings", async () => {
			vi.mocked(loadSettings).mockResolvedValueOnce({ coordinatorPrompt: "My way." } as GlobalSettings);
			expect(await protocolOf({ agentId: "builtin-dev3", taskType: "coordinator" })).toBe(plain);
			vi.mocked(data.getProject).mockResolvedValue({ ...project, coordinatorPrompt: "Our way." } as Project);
			expect(await protocolOf({ agentId: "builtin-dev3", taskType: "coordinator" })).toBe(plain);
		});
	});

	it("gives a task with no folder yet nothing", async () => {
		vi.mocked(data.getTask).mockResolvedValue({ ...task, worktreePath: null } as unknown as Task);
		expect(await harnessTurnContext(ids)).toEqual({});
		expect(dev3TaskEnv).not.toHaveBeenCalled();
	});
});

describe("the harness protocol body", () => {
	const body = harnessSkillBodyFor("worktree");
	it("leaves out what a terminal-less agent cannot do and says its turns own the status", () => {
		expect(body).toContain("dev3's own harness");
		expect(body).toContain("ask_user");
		expect(body).not.toContain("dev3 pane run");
		expect(body).not.toContain("dev3 peek");
		// Each of these would start a tmux session or point at a pane a dev3 task does not have.
		expect(body).not.toContain("dev3 dev-server");
		expect(body).not.toContain("dev3 agent spawn");
		expect(body).not.toContain("dev3 pane");
		expect(body).not.toContain("your CLI quits");
		expect(harnessSkillBodyFor("shared-folder")).not.toContain("terminal session");
	});

	it("keeps the lifecycle duties every dev3 agent has", () => {
		for (const section of ["## Overview (MANDATORY)", "## Notes", "## Getting the user's attention", "### Completing a task"]) {
			expect(body).toContain(section);
		}
	});
});
