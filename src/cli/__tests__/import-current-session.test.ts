/**
 * `dev3 import` resolves its project from the working directory, so the
 * boundary rule is the whole safety story: a conversation belongs to the project
 * that owns the directory it ran in, and to no other.
 *
 * Two properties are as load-bearing as the boundary itself and are asserted
 * here rather than assumed. The comparison happens on a NORMALISED path, because
 * `process.cwd()` is physical while a stored project path need not be; and the
 * record still comes back with its path UNTOUCHED, because that exact string is
 * what names the project's data directory on disk.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolveDev3Home } from "../../shared/dev3-home";
import { projectOwningCwd } from "../context";
import { resolveImportTarget } from "../commands/conversations";
import { requireTestSandbox } from "../../../test-isolation";

// beforeEach deletes these store files, so the data root must be a sandbox.
requireTestSandbox();

const PROJECTS_FILE = `${resolveDev3Home()}/projects.json`;
const VIRTUAL_PROJECTS_FILE = `${resolveDev3Home()}/virtual-projects.json`;

function seedProjects(projects: Array<Record<string, unknown>>): void {
	mkdirSync(resolveDev3Home(), { recursive: true });
	writeFileSync(PROJECTS_FILE, JSON.stringify(projects));
}

beforeEach(() => {
	rmSync(PROJECTS_FILE, { force: true });
	rmSync(VIRTUAL_PROJECTS_FILE, { force: true });
});

afterEach(() => {
	rmSync(PROJECTS_FILE, { force: true });
	rmSync(VIRTUAL_PROJECTS_FILE, { force: true });
});

describe("projectOwningCwd", () => {
	it("refuses a sibling sharing a name prefix, the project's parent, and anything with no project registered", () => {
		// The real near-miss: `…/app` must not claim `…/app-scratch`.
		seedProjects([{ id: "p1", name: "App", path: "/code/app" }]);
		expect(projectOwningCwd("/code/app-scratch")).toBeNull();
		// Measured on a real board: the project is `…/playground/dev-3.0` while
		// conversations ran in `…/playground`. Those belong to no project.
		seedProjects([{ id: "p1", name: "App", path: "/code/playground/dev-3.0" }]);
		expect(projectOwningCwd("/code/playground")).toBeNull();
		seedProjects([]);
		expect(projectOwningCwd("/code/app")).toBeNull();
	});

	it("prefers the deepest project when two nest", () => {
		seedProjects([
			{ id: "outer", name: "Outer", path: "/code" },
			{ id: "inner", name: "Inner", path: "/code/app" },
		]);
		expect(projectOwningCwd("/code/app/src")?.id).toBe("inner");
	});
});

describe("resolveImportTarget", () => {
	let stderr = "";
	const previousSessionId = process.env.CLAUDE_CODE_SESSION_ID;

	beforeEach(() => {
		stderr = "";
		vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
			stderr += String(chunk);
			return true;
		});
		vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
			throw new Error(`EXIT_${code ?? 0}`);
		}) as never);
		process.env.CLAUDE_CODE_SESSION_ID = "session-1";
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (previousSessionId === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
		else process.env.CLAUDE_CODE_SESSION_ID = previousSessionId;
	});

	it("answers with the session id and the owning project", () => {
		seedProjects([{ id: "p1", name: "App", path: "/code/app" }]);
		const target = resolveImportTarget("/code/app/src");
		expect(target.sessionId).toBe("session-1");
		expect(target.project.id).toBe("p1");
	});

	it("tells a dev3 worktree that its conversation is already the task", () => {
		// "Add this repository to dev3" is wrong advice in the one directory an
		// agent is most likely to be standing in.
		seedProjects([{ id: "p1", name: "App", path: "/code/app" }]);
		const worktree = `${resolveDev3Home()}/worktrees/code-app/abcd1234/worktree`;
		expect(() => resolveImportTarget(worktree)).toThrow("EXIT_20");
		expect(stderr).toContain("already the task");
		expect(stderr).not.toContain("Add project");

		// A virtual board is told it has no repository to import into.
		expect(() => resolveImportTarget(`${resolveDev3Home()}/ops/notes/abcd1234`)).toThrow("EXIT_20");
		expect(stderr).toContain("no repository");
		expect(stderr).not.toContain("Add project");
	});
});
