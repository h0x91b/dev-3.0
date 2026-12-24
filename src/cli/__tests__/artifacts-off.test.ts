import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliContext, ProjectDirect } from "../context";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn(async () => ({ id: "1", ok: true, data: { delivered: true, stored: 1, taskId: "task-1" } })) }));
vi.mock("../context", async (importOriginal) => ({
	...(await importOriginal<typeof import("../context")>()),
	detectContext: vi.fn(),
	readProjectDirect: vi.fn(() => null),
	readTaskDirect: vi.fn(() => null),
}));

import { skillBodyFor } from "../../shared/agent-skill-content";
import { ARTIFACTS_OFF_HINT, projectArtifactsOff } from "../artifacts-off";
import { handleAgyHook } from "../commands/agy-hook";
import { handleCopilotHook } from "../commands/copilot-hook";
import { handleCurrent } from "../commands/current";
import { handleShowArtifact } from "../commands/show-artifact";
import { detectContext, readProjectDirect, readTaskDirect } from "../context";
import { sendRequest } from "../socket-client";

const CONTEXT: CliContext = { projectId: "project-1", taskId: "task-1", socketPath: "/tmp/test.sock" };
const project = (artifactTemplate?: string) => ({ id: "project-1", name: "P", path: "/p", artifactTemplate }) as unknown as ProjectDirect;

let home: string;
let stdout = "";

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-artifacts-off-"));
	stdout = "";
	vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdout += String(chunk);
		return true;
	});
	vi.mocked(readProjectDirect).mockReset().mockReturnValue(project("disabled"));
	vi.mocked(sendRequest).mockClear();
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(home, { recursive: true, force: true });
});

describe("projectArtifactsOff", () => {
	it("follows the global setting unless the project chose, and reads as on when anything is unreadable", () => {
		vi.mocked(readProjectDirect).mockReturnValue(project());
		expect(projectArtifactsOff("project-1", home)).toBe(false);
		writeFileSync(join(home, "settings.json"), JSON.stringify({ artifactTemplate: "disabled" }));
		expect(projectArtifactsOff("project-1", home)).toBe(true);
		vi.mocked(readProjectDirect).mockReturnValue(project("on"));
		expect(projectArtifactsOff("project-1", home)).toBe(false);

		writeFileSync(join(home, "settings.json"), "{torn");
		vi.mocked(readProjectDirect).mockReturnValue(project("disabled"));
		expect(projectArtifactsOff("project-1", home)).toBe(true);
		vi.mocked(readProjectDirect).mockImplementation(() => { throw new Error("corrupt projects.json"); });
		expect(projectArtifactsOff("project-1", home)).toBe(false);
		expect(projectArtifactsOff(undefined, home)).toBe(false);
	});
});

describe("commands in a project with dev3 artifacts off", () => {
	it("Copilot and Antigravity get the off protocol from their session hook", async () => {
		await handleCopilotHook("sessionStart", "{}", null, CONTEXT);
		expect(JSON.parse(stdout)).toEqual({ additionalContext: skillBodyFor("generic", "worktree", true) });
		stdout = "";
		await handleAgyHook("SessionStart", "{}", null, CONTEXT);
		expect(JSON.parse(stdout).injectSteps[0].systemMessage.systemMessage).toBe(skillBodyFor("agy", "worktree", true));
	});

	it("show-artifact still publishes, then says the project has them off; an ordinary project hears nothing", async () => {
		const page = join(home, "report.html");
		writeFileSync(page, "<!doctype html><h1>Report</h1>");
		await handleShowArtifact([page], "/tmp/test.sock", CONTEXT);
		expect(sendRequest).toHaveBeenCalledWith("/tmp/test.sock", "ui.show-artifact", expect.objectContaining({ htmlPath: page }));
		expect(stdout).toContain("Note: the user turned dev3 artifacts off for this project.");

		stdout = "";
		vi.mocked(readProjectDirect).mockReturnValue(project("on"));
		await handleShowArtifact([page], "/tmp/test.sock", CONTEXT);
		expect(stdout).not.toContain("turned dev3 artifacts off");
	});

	it("dev3 current names the setting only when it is off", async () => {
		vi.mocked(detectContext).mockReturnValue(CONTEXT);
		vi.mocked(readTaskDirect).mockReturnValue({ id: "task-1", seq: 7, title: "T", status: "in-progress", branchName: "b", worktreePath: "/wt" });
		await handleCurrent(null);
		expect(stdout).toContain(ARTIFACTS_OFF_HINT);

		stdout = "";
		vi.mocked(readProjectDirect).mockReturnValue(project("off"));
		await handleCurrent(null);
		expect(stdout).not.toContain("dev3 artifacts:");
	});
});
