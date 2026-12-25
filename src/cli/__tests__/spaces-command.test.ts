import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleSpaces } from "../commands/spaces";
import { parseArgs } from "../args";
import type { CliContext } from "../context";
import type { CliResponse } from "../../shared/types";
import { type ProjectSpacesChangeResult } from "../../shared/project-registration";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const PROJECT_ID = "a1b2c3d4-1111-2222-3333-444444444444";
const CTX: CliContext = { projectId: PROJECT_ID, taskId: "aaaaaaaa-1111-2222-3333-444444444444", socketPath: SOCKET };

let stdout: string;

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function changed(spaces: Array<{ id: string; name: string }>, deletedSpaces: Array<{ id: string; name: string }> = []): ProjectSpacesChangeResult {
	return {
		project: { id: PROJECT_ID, name: "side-project", path: "/Users/dev/side-project", kind: "git", defaultBaseBranch: "main", gitWorkflow: true, spaces },
		deletedSpaces,
	};
}

const run = (argv: string[], context: CliContext | null = CTX) =>
	handleSpaces(argv[0], parseArgs(argv.slice(1)), SOCKET, context);

beforeEach(() => {
	stdout = "";
	vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdout += String(chunk);
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("spaces set / add / remove", () => {
	it("set sends the refs for the current project and prints the new membership", async () => {
		mockSend.mockResolvedValue(okResp(changed([{ id: "sp_1", name: "Work / Side" }], [{ id: "sp_2", name: "Old" }])));

		await run(["set", "Work / Side"]);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "spaces.change", { projectId: PROJECT_ID, mode: "set", spaces: ["Work / Side"] });
		expect(stdout).toContain('Project a1b2c3d4 "side-project" is now in: Work / Side');
		expect(stdout).toContain('Space "Old" had no projects left and was deleted.');
	});
});
