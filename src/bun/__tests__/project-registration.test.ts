import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import type { Project } from "../../shared/types";
import { SPACE_REF_INVALID_PREFIX } from "../../shared/project-registration";

const ROOT = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/project-registration`);
const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/project-registration/home`);

const mocks = vi.hoisted(() => ({
	projects: [] as Project[],
	virtualProjects: [] as Project[],
	cloneBaseDirectory: undefined as string | undefined,
	push: vi.fn(),
	addProject: vi.fn(),
	initAndAddProject: vi.fn(),
	cloneAndAddProject: vi.fn(),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME, OPS_DIR: `${DEV3_HOME}/ops` }));
vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => mocks.projects.filter((p) => !p.deleted)),
	loadVirtualProjects: vi.fn(async () => mocks.virtualProjects),
}));
vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ cloneBaseDirectory: mocks.cloneBaseDirectory })),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => mocks.push }));
vi.mock("../rpc-handlers/app-handlers", () => ({
	appHandlers: {
		addProject: mocks.addProject,
		initAndAddProject: mocks.initAndAddProject,
		cloneAndAddProject: mocks.cloneAndAddProject,
	},
}));
// The real handlers only add a push on top of spaces-data; the data layer is what matters here.
vi.mock("../rpc-handlers/spaces", async () => {
	const spacesData = await import("../spaces-data");
	return {
		spacesHandlers: {
			getSpaces: () => spacesData.loadSpacesFile(),
			createSpace: (p: { name: string; projectIds: string[] }) => spacesData.createSpace(p.name, p.projectIds),
			setProjectSpaces: (p: { projectId: string; spaceIds: string[] }) => spacesData.setProjectSpaces(p.projectId, p.spaceIds),
		},
	};
});

import { changeProjectSpaces, cloneProject, registerProject } from "../project-registration";
import { _resetSpacesCache, createSpace, loadSpacesFile } from "../spaces-data";

const REPO = `${ROOT}/repos/app`;
const CLONES = `${ROOT}/clones`;

function project(id: string, path: string, extra: Partial<Project> = {}): Project {
	return {
		id,
		name: path.split("/").pop() ?? id,
		path,
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2026-10-18T00:00:00Z",
		...extra,
	};
}

/** The app's addProject: registers the folder and hands the record back. */
function addSucceeds(id = "new-project-id") {
	mocks.addProject.mockImplementation(async ({ path, name }: { path: string; name?: string }) => {
		const added = project(id, path, name ? { name } : {});
		mocks.projects.push(added);
		return { ok: true, project: added };
	});
}

async function spaceNamesOf(projectId: string): Promise<string[]> {
	const file = await loadSpacesFile();
	return file.spaces.filter((s) => !s.deleted && s.projectIds.includes(projectId)).map((s) => s.name);
}

beforeEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
	mkdirSync(DEV3_HOME, { recursive: true });
	mkdirSync(REPO, { recursive: true });
	mkdirSync(CLONES, { recursive: true });
	_resetSpacesCache();
	mocks.projects = [project("other-1", `${ROOT}/repos/other`)];
	mocks.virtualProjects = [];
	mocks.cloneBaseDirectory = undefined;
	mocks.push.mockReset();
	mocks.addProject.mockReset();
	mocks.initAndAddProject.mockReset();
	mocks.cloneAndAddProject.mockReset();
});

describe("registerProject", () => {
	it("adds the folder through the app's handler and joins an existing space by name", async () => {
		const work = await createSpace("Work / Side", ["other-1"]);
		addSucceeds();

		const result = await registerProject({ path: REPO, spaces: ["work / side"] });

		expect(mocks.addProject).toHaveBeenCalledWith({ path: REPO, name: undefined });
		expect(result.outcome).toBe("added");
		expect(result.project.spaces).toEqual([{ id: work.id, name: "Work / Side" }]);
		expect(await spaceNamesOf("new-project-id")).toEqual(["Work / Side"]);
		expect(await spaceNamesOf("other-1")).toEqual(["Work / Side"]);
		expect(mocks.push).toHaveBeenCalledWith("projectAdded", { project: expect.objectContaining({ id: "new-project-id" }) });
	});

	it("refuses an unknown space, or --new-space naming an existing one, BEFORE anything is added", async () => {
		await createSpace("Personal", ["other-1"]);
		addSucceeds();

		const attempt = registerProject({ path: REPO, spaces: ["Work / Side"] });

		await expect(attempt).rejects.toThrow(SPACE_REF_INVALID_PREFIX);
		await expect(attempt).rejects.toThrow(/Spaces: "Personal"/);
		await expect(registerProject({ path: REPO, newSpaces: ["personal"] })).rejects.toThrow(/already exists/);
		expect(mocks.addProject).not.toHaveBeenCalled();
	});

	it("refuses an already-registered folder without touching it or its spaces", async () => {
		mocks.projects.push(project("app-1", `${REPO}/`));
		await createSpace("Personal", ["app-1"]);
		await createSpace("Work / Side", ["other-1"]);

		const result = await registerProject({ path: REPO, spaces: ["Work / Side"] });

		expect(result.outcome).toBe("exists");
		expect(result.project.id).toBe("app-1");
		expect(result.project.spaces.map((s) => s.name)).toEqual(["Personal"]);
		expect(mocks.addProject).not.toHaveBeenCalled();
		expect(await spaceNamesOf("app-1")).toEqual(["Personal"]);
	});
});

describe("cloneProject", () => {
	const URL = "https://example.com/group/app.git";

	function cloneSucceeds() {
		mocks.cloneAndAddProject.mockImplementation(async ({ baseDir, repoName }: { baseDir: string; repoName: string }) => ({
			ok: true,
			project: project("clone-1", `${baseDir}/${repoName}`),
		}));
	}

	it("clones into the app's clone folder by default, naming it from the URL", async () => {
		mocks.cloneBaseDirectory = CLONES;
		cloneSucceeds();

		const result = await cloneProject({ url: URL });

		expect(mocks.cloneAndAddProject).toHaveBeenCalledWith({ url: URL, baseDir: CLONES, repoName: "app" });
		expect(result.project.path).toBe(`${CLONES}/app`);
	});
});

describe("changeProjectSpaces", () => {
	beforeEach(() => {
		mocks.projects.push(project("p1", `${ROOT}/repos/p1`));
	});

	it("set replaces the whole membership and reports a space it emptied", async () => {
		await createSpace("Old", ["p1"]);
		await createSpace("Shared", ["other-1", "p1"]);
		await createSpace("New", ["other-1"]);

		const result = await changeProjectSpaces({ projectId: "p1", mode: "set", spaces: ["New"] });

		expect(result.project.spaces.map((s) => s.name)).toEqual(["New"]);
		expect(result.deletedSpaces.map((s) => s.name)).toEqual(["Old"]);
		expect(await spaceNamesOf("other-1")).toEqual(["Shared", "New"]);
	});
});

