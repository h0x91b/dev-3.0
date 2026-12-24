import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingAgent } from "../../shared/types";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/user-profile-safety`);
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../paths", async (original) => ({ ...await original<typeof import("../paths")>(), DEV3_HOME }));

import { resolveAgentCommand } from "../agents";
import { editUserProfile, loadProfileSection, loadUserProfile, recordAgentLevel } from "../user-profile-store";

const level = (topic: string, value: string, taskSeq = 1) => recordAgentLevel({ topic, level: value, reason: `from ${taskSeq}`, isNew: true, taskSeq }, true);

beforeEach(() => {
	rmSync(DEV3_HOME, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
});

describe("several writers at once, through the real file lock", () => {
	it("keeps every record two agents add", async () => {
		await Promise.all(Array.from({ length: 12 }, (_, i) => level(`topic${i}`, "working", i % 2)));
		expect((await loadUserProfile()).topics).toHaveLength(12);
	});

	it("lets one of two disagreeing agents win and refuses the other", async () => {
		const results = await Promise.all([level("sql", "newcomer", 1), level("sql", "working", 2)]);
		expect(results.map(({ outcome }) => outcome.status).sort()).toEqual(["changed", "refused"]);
		const winner = results.find(({ outcome }) => outcome.status === "changed")!.outcome;
		expect((await loadUserProfile()).topics).toEqual([winner.topic]);
	});

	it("keeps the person's level whichever side of it an agent lands on", async () => {
		await level("sql", "newcomer");
		const [{ id }] = (await loadUserProfile()).topics;
		await Promise.all([level("sql", "working", 2), editUserProfile({ type: "setLevel", id, level: "expert" }), level("sql", "newcomer", 3)]);
		expect((await loadUserProfile()).topics[0]).toMatchObject({ level: "expert", setBy: "person" });
	});
});

describe.skipIf(process.platform === "win32")("a note with shell syntax in it", () => {
	const note = "$(touch pwned) `touch pwned` \"$HOME\" 'q' ; touch pwned & \\ %s";

	it.each(["claude", "codex", "agent", "opencode", "gemini", "pi", "omp", "some-custom-agent"])("reaches %s as plain text", async (baseCommand) => {
		await editUserProfile({ type: "preferences", preferences: { note } });
		const agent = { id: "a", name: "A", baseCommand, configurations: [] } as unknown as CodingAgent;
		const ctx = { taskTitle: "T", taskDescription: "Fix it", projectName: "p", projectPath: "/p", worktreePath: "/w" };
		const command = await resolveAgentCommand(agent, undefined, ctx, { userProfile: await loadProfileSection(false) });
		const cwd = `${DEV3_HOME}/cwd`;
		mkdirSync(cwd);
		const { stdout, status } = spawnSync("/bin/sh", ["-c", `set -- ${command}\nprintf '%s\\0' "$@"`], { cwd, encoding: "utf8" });
		expect(status).toBe(0);
		expect(readdirSync(cwd)).toEqual([]);
		const prompts = `${DEV3_HOME}/data/agent-prompts`;
		const file = ["claude", "pi", "omp"].includes(baseCommand) ? readFileSync(`${prompts}/${baseCommand}-profile.md`, "utf8") : "";
		// Codex takes the block as a TOML string, so quotes and backslashes arrive escaped once more.
		const received = baseCommand === "codex" ? stdout.replace(/\\(["\\])/g, "$1") : stdout;
		expect(received + file).toContain(note.replaceAll('"', "'"));
		expect((received + file).split("Before every reply to the user, silently check it against this profile.")).toHaveLength(2);
	});
});

it("adds no double quote to a launch line, since an odd one splits the argument on Windows", async () => {
	await editUserProfile({ type: "preferences", preferences: { length: "short", tables: true, note: 'my 24" screen' } });
	await level("sql", "expert");
	for (const foreign of [false, true]) expect(await loadProfileSection(foreign)).not.toContain('"');
	expect((await loadUserProfile()).preferences.note).toBe('my 24" screen');
});

it("no agent can make the person's edits: only the app's window has them", () => {
	const root = `${import.meta.dirname}/..`;
	for (const file of ["cli-socket-server.ts", "cli-socket/user-profile-commands.ts", "../cli/commands/user-profile.ts"]) {
		expect(readFileSync(`${root}/${file}`, "utf8")).not.toMatch(/editUserProfile|setAnswerLevel|restoreTopic|answerLabels/);
	}
});

it("no code of the profile talks to telemetry", () => {
	const root = `${import.meta.dirname}/../..`;
	for (const file of [
		"shared/user-profile.ts",
		"shared/harness-answer-topics.ts",
		"bun/harness/level-notes.ts",
		"mainview/harness/AnswerTopics.tsx",
		"mainview/user-profile-live.ts",
		"bun/user-profile-store.ts",
		"bun/rpc-handlers/user-profile.ts",
		"bun/cli-socket/user-profile-commands.ts",
		"mainview/user-profile-toast.tsx",
		"mainview/components/UserProfileNoticeContent.tsx",
		"mainview/components/global-settings/UserProfileSettingsSection.tsx",
	]) expect(readFileSync(`${root}/${file}`, "utf8")).not.toMatch(/analytics|posthog|telemetry|trackEvent/i);
});
