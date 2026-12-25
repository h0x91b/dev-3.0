import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleConfig } from "../commands/config";
import type { CliContext } from "../context";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

let stdoutOutput: string;
let stderrOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const SOCKET = "/tmp/test.sock";

const CTX: CliContext = {
	projectId: "proj-001",
	taskId: "aaaaaaaa-1111-2222-3333-444444444444",
	socketPath: SOCKET,
};

const CTX_WITH_WT: CliContext = {
	...CTX,
	worktreePath: "/tmp/worktrees/proj/aaaaaaaa/worktree",
};

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

const EMPTY_ARGS: ParsedArgs = { positional: [], flags: {} };

beforeEach(() => {
	stdoutOutput = "";
	stderrOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		stderrOutput += String(chunk);
		return true;
	});
	exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
		throw new Error("process.exit");
	});
	mockSend.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("config show", () => {
	it("passes worktreePath when context has it and displays 'exists' for a repo config", async () => {
		mockSend.mockResolvedValue(okResp({
			settings: { setupScript: "bun install" },
			sources: { setupScript: "repo" },
			hasRepoConfig: true,
		}));

		await handleConfig("show", EMPTY_ARGS, SOCKET, CTX_WITH_WT);

		expect(mockSend).toHaveBeenCalledWith(
			SOCKET,
			"config.show",
			expect.objectContaining({
				projectId: "proj-001",
				worktreePath: "/tmp/worktrees/proj/aaaaaaaa/worktree",
			}),
		);
		expect(stdoutOutput).toContain("exists");
	});
});

describe("config set", () => {
	it("sends the value parsed against the schema", async () => {
		mockSend.mockResolvedValue(okResp({ file: "/w/.dev3/config.json", previous: undefined, value: ["a", "b"] }));
		await handleConfig("set", EMPTY_ARGS, SOCKET, CTX_WITH_WT, ["clonePaths", "a,b", "--local"]);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "config.set", expect.objectContaining({
			key: "clonePaths", value: ["a", "b"], local: true, main: false,
		}));
		expect(stdoutOutput).toContain('Set clonePaths = ["a","b"]');
	});

	it("rejects an invalid value with exit 47 and never calls the app, naming the closest key for a typo", async () => {
		await expect(handleConfig("set", EMPTY_ARGS, SOCKET, CTX, ["peerReviewEnabled", "maybe"])).rejects.toThrow("process.exit");
		expect(exitSpy).toHaveBeenCalledWith(47);
		expect(mockSend).not.toHaveBeenCalled();
		// A typo names the closest key.
		await expect(handleConfig("set", EMPTY_ARGS, SOCKET, CTX, ["portcont", "2"])).rejects.toThrow("process.exit");
		expect(stderrOutput).toContain('Did you mean "portCount"');
	});
});

