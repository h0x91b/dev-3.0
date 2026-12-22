import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
vi.mock("../context", async (original) => ({ ...await original<typeof import("../context")>(), readTaskDirect: vi.fn(() => ({ id: "t1" })) }));

import { parseArgs } from "../args";
import { handleUserProfile } from "../commands/user-profile";
import { readTaskDirect } from "../context";
import { sendRequest } from "../socket-client";
import { withUserProfile } from "../user-profile-section";
import { emptyUserProfile } from "../../shared/user-profile";

const HOME = `${process.env.DEV3_TEST_ROOT}/cli-user-profile`;
const context: CliContext = { projectId: "p1", taskId: "t1", socketPath: "/s" };
let stdout = "";
let stderr = "";

class Exit extends Error {
	constructor(readonly code: unknown) { super(`exit ${String(code)}`); }
}

beforeEach(() => {
	stdout = "";
	stderr = "";
	vi.mocked(sendRequest).mockReset();
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { stdout += String(chunk); return true; });
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { stderr += String(chunk); return true; });
	vi.spyOn(process, "exit").mockImplementation((code) => { throw new Exit(code); });
});
afterEach(() => vi.restoreAllMocks());

const run = (...argv: string[]) => {
	const [subcommand, ...rest] = argv;
	return handleUserProfile(subcommand, parseArgs(rest), "/s", context);
};
const reply = (response: object) => vi.mocked(sendRequest).mockResolvedValue({ id: "1", ...response } as never);

describe("dev3 user-profile", () => {
	it("sends the level with the calling task, taking an unquoted topic of several words", async () => {
		reply({ ok: true, data: { status: "changed", topic: "web security", level: "newcomer" } });
		await run("set", "web", "security", "newcomer", "--new", "--reason", "asked what CSRF means");
		expect(sendRequest).toHaveBeenCalledWith("/s", "userProfile.set", { topic: "web security", level: "newcomer", reason: "asked what CSRF means", isNew: true, sourceTaskId: "t1" });
		expect(stdout).toContain("Recorded: web security, newcomer");
	});

	it("needs a reason before it asks the app", async () => {
		await expect(run("set", "git", "expert")).rejects.toThrow("exit 3");
		expect(sendRequest).not.toHaveBeenCalled();
	});

	it.each([["user-profile-read-only: no", 60], ["user-profile-refused: no", 61], ["boom", 1]])("maps %s to exit %i", async (error, code) => {
		reply({ ok: false, error });
		await expect(run("set", "git", "expert", "--reason", "r")).rejects.toThrow(`exit ${code}`);
		expect(stderr).not.toContain("user-profile-re");
	});

	it("tells an agent to answer normally when the profile is off", async () => {
		reply({ ok: true, data: { enabled: false, topics: [] } });
		await handleUserProfile(undefined, parseArgs([]), "/s", context);
		expect(stdout).toContain("turned the profile off");
	});
});

describe("the profile a SessionStart hook adds", () => {
	beforeEach(() => {
		rmSync(HOME, { recursive: true, force: true });
		mkdirSync(HOME, { recursive: true });
	});
	const store = (change: object) => writeFileSync(`${HOME}/user-profile.json`, JSON.stringify({ ...emptyUserProfile(), ...change }));

	it("reads the file directly and treats an unknown task as someone else's code", () => {
		store({ preferences: { length: "short", tables: false, note: "private words" } });
		expect(withUserProfile("protocol", context, HOME)).toContain("private words");
		vi.mocked(readTaskDirect).mockReturnValueOnce(null);
		expect(withUserProfile("protocol", context, HOME)).not.toContain("private words");
	});

	it("leaves the protocol alone when the profile is off or unreadable", () => {
		store({ enabled: false });
		expect(withUserProfile("protocol", context, HOME)).toBe("protocol");
		writeFileSync(`${HOME}/user-profile.json`, "{");
		expect(withUserProfile("protocol", context, HOME)).toBe("protocol");
	});
});
