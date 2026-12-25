import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolve } from "node:path";
import { handleProjects } from "../commands/projects";
import { parseArgs } from "../args";
import type { Project, CliResponse, SpacesFile } from "../../shared/types";
import { type ProjectRegistrationResult } from "../../shared/project-registration";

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

const PROJECTS: Project[] = [
	{
		id: "proj-aaaa-bbbb-cccc-dddddddddddd",
		name: "My App",
		path: "/Users/dev/my-app",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2026-03-01T10:00:00Z",
	},
	{
		id: "proj-1111-2222-3333-444444444444",
		name: "Backend API",
		path: "/Users/dev/backend",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "develop",
		createdAt: "2026-03-01T11:00:00Z",
	},
];

const SPACES: SpacesFile = {
	version: 1,
	spaces: [{ id: "sp_99999999-0000-0000-0000-000000000000", name: "Work / Side", parentId: null, projectIds: [PROJECTS[0].id], createdAt: 1 }],
	order: [],
};

/** Answer `projects.list` and `spaces.list` the way the app does. */
function answerLists(projects: Project[] = PROJECTS, spaces: SpacesFile = SPACES) {
	mockSend.mockImplementation(async (_socket, method) =>
		method === "spaces.list" ? okResp(spaces) : okResp(projects));
}

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function errResp(error: string): CliResponse {
	return { id: "test-id", ok: false, error };
}

beforeEach(() => {
	stdoutOutput = "";
	stderrOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
		stderrOutput += String(chunk);
		return true;
	});
	exitSpy = vi.spyOn(process, "exit").mockImplementation((_code?: string | number | null) => {
		throw new Error(`EXIT_${_code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("projects list", () => {
	it("lists projects in a table with their spaces and short ids, as the default subcommand", async () => {
		answerLists();

		await handleProjects(undefined, { positional: [], flags: {} }, SOCKET);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "projects.list");
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "spaces.list");
		expect(stdoutOutput).toContain("ID");
		expect(stdoutOutput).toContain("NAME");
		expect(stdoutOutput).toContain("SPACES");
		expect(stdoutOutput).toContain("PATH");
		expect(stdoutOutput).toMatch(/My App\s+Work \/ Side\s+\/Users\/dev\/my-app/);
		expect(stdoutOutput).toMatch(/Backend API\s+-\s+\/Users\/dev\/backend/);
		expect(stdoutOutput).toContain("proj-aaa");
		expect(stdoutOutput).not.toContain("proj-aaaa-bbbb");
	});
});

function added(outcome: ProjectRegistrationResult["outcome"] = "added", gitWorkflow = true): ProjectRegistrationResult {
	return {
		outcome,
		project: {
			id: "a1b2c3d4-0000-0000-0000-000000000000",
			name: "side-project",
			path: "/Users/dev/side-project",
			kind: "git",
			defaultBaseBranch: "main",
			gitWorkflow,
			spaces: [{ id: "sp_99999999-0000-0000-0000-000000000000", name: "Work / Side" }],
		},
		createdSpaces: [],
	};
}

const run = (argv: string[]) => handleProjects(argv[0], parseArgs(argv.slice(1)), SOCKET);

describe("projects add", () => {
	it("sends the absolute path and every space flag", async () => {
		mockSend.mockResolvedValue(okResp(added()));

		await run(["add", "/Users/dev/side-project", "--space", "Work / Side", "--space", "sp_12345678", "--new-space", "Side", "--name", "Side Project"]);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "projects.add", {
			path: "/Users/dev/side-project",
			name: "Side Project",
			init: false,
			noGitWorkflow: false,
			spaces: ["Work / Side", "sp_12345678"],
			newSpaces: ["Side"],
			noSpace: false,
		}, expect.objectContaining({ timeoutMs: expect.any(Number) }));
		expect(stdoutOutput).toContain('Added project a1b2c3d4 "side-project"');
		expect(stdoutOutput).toContain("Spaces: Work / Side");
	});
});

describe("projects clone", () => {
	it("sends the URL as-is and resolves --dir", async () => {
		mockSend.mockResolvedValue(okResp(added()));

		await run(["clone", "git@example.com:group/app.git", "--dir", "clones", "--space", "Work / Side"]);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "projects.clone", {
			url: "git@example.com:group/app.git",
			dir: resolve("clones"),
			name: undefined,
			spaces: ["Work / Side"],
			newSpaces: [],
			noSpace: false,
		}, expect.objectContaining({ timeoutMs: expect.any(Number) }));

		await run(["clone", "https://example.com/group/app.git"]);
		expect(mockSend.mock.calls[1][2], "no --dir leaves the folder to the app").toMatchObject({ dir: undefined });
	});
});

describe("projects get|set", () => {
	const PROJECT_ID = PROJECTS[0].id;
	const TASK_CTX = { projectId: PROJECT_ID, taskId: "task-aaaa-bbbb-cccc-dddddddddddd", socketPath: SOCKET };
	const runIn = (argv: string[], context: Parameters<typeof handleProjects>[3] = null) =>
		handleProjects(argv[0], parseArgs(argv.slice(1)), SOCKET, context);

	it("sends a typed value and prints the change", async () => {
		mockSend.mockResolvedValue(okResp({ key: "gitWorkflow", previous: true, value: false }));
		await runIn(["set", "gitWorkflow", "off", "--project", PROJECT_ID]);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "projects.settings.set", { projectId: PROJECT_ID, key: "gitWorkflow", value: false }, expect.anything());
		expect(stdoutOutput).toBe("gitWorkflow: on -> off\n");
	});

	it("exits 49 when the app refuses the calling task, and 50 when the project cannot take the value", async () => {
		mockSend.mockResolvedValue(errResp("project-setting-forbidden: Only the user or a coordinator task can change gitWorkflow."));
		await expect(runIn(["set", "gitWorkflow", "off"], TASK_CTX)).rejects.toThrow("EXIT_49");
		expect(mockSend.mock.calls[0]![2]).toMatchObject({ sourceTaskId: TASK_CTX.taskId });
		expect(stderrOutput).toContain("Only the user or a coordinator task can change gitWorkflow.");
		expect(stderrOutput).not.toContain("project-setting-forbidden");
		mockSend.mockResolvedValue(errResp("project-setting-unavailable: boardCopyMessages needs boardCopy. Turn boardCopy on first: dev3 projects set boardCopy on"));
		await expect(runIn(["set", "boardCopyMessages", "on", "--project", PROJECT_ID])).rejects.toThrow("EXIT_50");
		expect(stderrOutput).toContain("Turn boardCopy on first");
		expect(stderrOutput).not.toContain("project-setting-unavailable");
	});
});
