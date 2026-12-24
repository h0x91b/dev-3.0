import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/user-profile`);
const push = vi.hoisted(() => vi.fn());
const callers = vi.hoisted(() => new Map<string, { project: { id: string; name?: string }; task: Record<string, unknown> }>());

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../paths", async (original) => ({ ...await original<typeof import("../paths")>(), DEV3_HOME }));
vi.mock("../file-lock", () => ({ withFileLock: async <T>(_path: string, fn: () => Promise<T>): Promise<T> => fn() }));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({})) }));
vi.mock("../rpc-handlers", () => ({
	getPushMessage: () => push,
	isProjectSilenced: () => false,
	setFocusMode: vi.fn(),
	pushUserProfileNotice: (payload: unknown) => push("userProfileNotice", payload),
}));
const chat = vi.hoisted(() => ({ callingRun: vi.fn((): unknown => null), showLevelGuess: vi.fn(async (..._args: unknown[]) => true) }));
vi.mock("../rpc-handlers/harness-conversation", () => chat);
vi.mock("../cli-socket/task-resolution", () => ({ resolveTaskAcrossProjects: async (ref: string) => callers.get(ref) ?? null }));

import { userProfileCommandHandlers as commands } from "../cli-socket/user-profile-commands";
import { ensureAgentSystemPromptFile, profilePromptFileName } from "../agent-system-prompt-file";
import { editUserProfile, loadProfileSection, loadUserProfile } from "../user-profile-store";
import { profilePromptSection, PROFILE_SECTION_HEADING } from "../../shared/user-profile";

const FILE = `${DEV3_HOME}/user-profile.json`;
const PROMPTS = `${DEV3_HOME}/data/agent-prompts`;
const set = (params: Record<string, unknown>) => commands["userProfile.set"]({ topic: "databases", level: "expert", reason: "tuned vacuum by hand", isNew: true, sourceTaskId: "own", ...params });
const origin = { taskId: "t1", taskSeq: 7, taskTitle: "Tune", projectId: "p1", projectName: "Demo" };
const notices = () => push.mock.calls.filter(([name]) => name === "userProfileNotice").map(([, payload]) => payload);

beforeEach(() => {
	rmSync(DEV3_HOME, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
	push.mockClear();
	chat.callingRun.mockReset().mockReturnValue(null);
	chat.showLevelGuess.mockReset().mockResolvedValue(true);
	callers.clear();
	callers.set("own", { project: { id: "p1", name: "Demo" }, task: { id: "t1", seq: 7, title: "Tune" } });
	callers.set("foreign", { project: { id: "p1" }, task: { id: "t2", seq: 8, foreignCode: true } });
});

describe("dev3 user-profile over the socket", () => {
	it("records, notifies once per change, and explains the profile only the first time", async () => {
		expect(await set({})).toEqual({ status: "changed", topic: "databases", level: "expert" });
		await set({ topic: "git" });
		await set({ topic: "git" });
		expect(notices()).toEqual([
			{ topic: "databases", level: "expert", reason: "tuned vacuum by hand", first: true, ...origin },
			{ topic: "git", level: "expert", reason: "tuned vacuum by hand", first: false, ...origin },
		]);
		expect((await loadUserProfile()).topics.map((topic) => topic.taskSeq)).toEqual([7, 7]);
	});

	it("sends the level a change replaced", async () => {
		await set({ level: "working" });
		const stored = JSON.parse(readFileSync(FILE, "utf8"));
		stored.topics[0].levelAt = 0;
		writeFileSync(FILE, JSON.stringify(stored));
		await set({ level: "expert" });
		expect(notices()[1]).toMatchObject({ level: "expert", previous: "working", first: false });
	});

	it("shows a dev3 Agent chat's record under its answer and sends no notification", async () => {
		chat.callingRun.mockReturnValue({ taskId: "t1_chat_c1", runId: "r1" });
		await set({ isNew: false, level: "working" });
		await set({ topic: "git" });
		const [first, second] = (await loadUserProfile()).topics;
		expect(chat.showLevelGuess.mock.calls).toEqual([
			[{ projectId: "p1", taskId: "t1_chat_c1" }, { runId: "r1", topicId: first.id, first: true }],
			[{ projectId: "p1", taskId: "t1_chat_c1" }, { runId: "r1", topicId: second.id }],
		]);
		expect(notices()).toEqual([]);
	});

	it("notifies instead when the labels are off, or the chat cannot keep it", async () => {
		chat.callingRun.mockReturnValue({ taskId: "t1", runId: "r1" });
		chat.showLevelGuess.mockResolvedValueOnce(false);
		await set({});
		await editUserProfile({ type: "answerLabels", shown: false });
		await set({ topic: "git" });
		expect(notices()).toHaveLength(2);
		expect(chat.showLevelGuess).toHaveBeenCalledTimes(1);
	});

	it("tells the agent to leave a topic the person removed alone", async () => {
		await set({});
		await editUserProfile({ type: "deleteTopic", id: (await loadUserProfile()).topics[0].id });
		await expect(set({ topic: "Data-bases" })).rejects.toThrow(/^user-profile-refused: The user removed this topic/);
	});

	it.each(["foreign", "nobody", ""])("refuses a write from %s and leaves no file", async (sourceTaskId) => {
		await expect(set({ sourceTaskId })).rejects.toThrow(/^user-profile-read-only: /);
		expect(existsSync(FILE)).toBe(false);
		expect(push).not.toHaveBeenCalled();
	});

	it("cannot be talked into marking a record as the person's own", async () => {
		await set({ setBy: "person", edit: { type: "erase" } });
		expect((await loadUserProfile()).topics[0].setBy).toBe("agent");
		expect(Object.keys(commands).sort()).toEqual(["userProfile.set", "userProfile.show"]);
	});

	it("names the known topics when it refuses an unknown one", async () => {
		for (const topic of ["databases", "git", "css", "docker", "react"]) await set({ topic });
		await expect(set({ topic: "postgres", isNew: false })).rejects.toThrow(/^user-profile-refused: .*Known topics: databases, git, css, docker, react\./);
	});

	it("hides the free-text note from someone else's code", async () => {
		await editUserProfile({ type: "preferences", preferences: { length: "short", tables: false, note: "I am dyslexic" } });
		expect(await commands["userProfile.show"]({ sourceTaskId: "own" })).toMatchObject({ preferences: { note: "I am dyslexic" } });
		expect(await commands["userProfile.show"]({ sourceTaskId: "foreign" })).toMatchObject({ preferences: { length: "short", note: "" } });
		expect(await loadProfileSection(true)).not.toContain("dyslexic");
	});

	it("stops everything when turned off", async () => {
		await set({});
		push.mockClear();
		await editUserProfile({ type: "enable", enabled: false });
		await expect(set({ topic: "git" })).rejects.toThrow(/^user-profile-refused: /);
		expect(await commands["userProfile.show"]({ sourceTaskId: "own" })).toEqual({ enabled: false, topics: [] });
		expect(await loadProfileSection(false)).toBe("");
		expect(notices()).toEqual([]);
		expect((await loadUserProfile()).topics).toHaveLength(1);
	});
});

it("an unreadable profile never stops a launch", async () => {
	writeFileSync(FILE, "{broken");
	expect(await loadProfileSection(false)).toBe("");
	expect(readFileSync(FILE, "utf8")).toBe("{broken");
});

it("erasing also cleans the prompt files dev3 already wrote", async () => {
	await set({});
	const section = profilePromptSection(await loadUserProfile(), { foreignCode: false });
	for (const foreign of [false, true]) ensureAgentSystemPromptFile(profilePromptFileName("claude", foreign), `protocol\n\n${section}`);
	ensureAgentSystemPromptFile("claude", "protocol");
	await editUserProfile({ type: "erase" });
	expect(readdirSync(PROMPTS).sort()).toEqual(["claude-profile-foreign.md", "claude-profile.md", "claude.md"]);
	for (const file of readdirSync(PROMPTS)) expect(readFileSync(`${PROMPTS}/${file}`, "utf8")).toBe("protocol");
	expect(section).toContain(PROFILE_SECTION_HEADING);
});
