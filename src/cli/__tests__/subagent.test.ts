import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CliContext } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { CLI_EXIT_CODE_USAGE_ERROR } from "../../shared/cli-exit-codes";
import { parseArgs } from "../args";
import { handleSubagent } from "../commands/subagent";
import { sendRequest } from "../socket-client";

const context: CliContext = { projectId: "p1", taskId: "t1", socketPath: "/s" };
let stdout = "";

class Exit extends Error {
	constructor(readonly code: unknown) { super(`exit ${String(code)}`); }
}

beforeEach(() => {
	stdout = "";
	vi.stubEnv("DEV3_TASK_ID", "t1");
	vi.stubEnv("DEV3_AGENT_PROOF", "proof");
	vi.stubEnv("DEV3_CHAT_ID", "");
	vi.stubEnv("DEV3_SUBAGENT", "");
	vi.mocked(sendRequest).mockReset().mockResolvedValue({ id: "1", ok: true, data: { name: "Reviewer" } } as never);
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { stdout += String(chunk); return true; });
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code) => { throw new Exit(code); });
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const run = (...argv: string[]) => handleSubagent(argv[0], parseArgs(argv.slice(1)), "/s", context);
const good = ["propose", "--name", "Reviewer", "--when", "Reviews a change."];
const sent = () => vi.mocked(sendRequest).mock.calls[0][2];

it("sends the draft with the chat's proof and says nothing is saved", async () => {
	await run(...good, "--access", "write", "--instructions", "Look.", "--this-project");
	expect(sent()).toEqual({ name: "Reviewer", when: "Reviews a change.", access: "write", instructions: "Look.", thisProject: true, sourceTaskId: "t1", sourceDev3Proof: "proof" });
	expect(stdout).toContain("Nothing is saved yet");
});

it.each([[["propose", "--name", "Reviewer"]], [[...good, "--instructions-file", "/nowhere"]]])("asks for the right call: %j", async (argv) => {
	await expect(run(...argv)).rejects.toMatchObject({ code: CLI_EXIT_CODE_USAGE_ERROR });
	expect(sendRequest).not.toHaveBeenCalled();
});

