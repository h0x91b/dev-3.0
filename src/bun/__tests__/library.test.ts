import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, SharedArtifact, SharedImage, Task } from "../../shared/types";

vi.mock("node:fs", () => ({ existsSync: vi.fn(() => true) }));
vi.mock("../data", () => ({ loadProjects: vi.fn(), loadVirtualProjects: vi.fn(), loadTasks: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { existsSync } from "node:fs";
import * as data from "../data";
import { getLibrary } from "../rpc-handlers/library";
import { applyLibraryPresence, filterLibraryItems, isLibraryItemDeletable, libraryDeleteGroups, taskLibraryItems, type LibraryItem } from "../../shared/library";

const mockData = data as unknown as Record<"loadProjects" | "loadVirtualProjects" | "loadTasks", ReturnType<typeof vi.fn>>;
const mockExists = existsSync as unknown as ReturnType<typeof vi.fn>;

const project = { id: "p1", name: "video-edit", path: "/repo" } as Project;

function media(over: Partial<SharedImage>): SharedImage {
	return { id: "m1", storedPath: "/pool/m1.png", originalPath: "/tmp/m1.png", name: "m1.png", mime: "image/png", bytes: 100, createdAt: 1000, ...over };
}

function artifact(over: Partial<SharedArtifact>): SharedArtifact {
	return { id: "a1", kind: "html", title: "Audit", name: "index.html", storedPath: "/pool/a1/index.html", originalPath: "/r/index.html", bytes: 10, createdAt: 2000, assets: [], ...over };
}

function task(over: Partial<Task>): Task {
	return { id: "t1", seq: 7, title: "Render promo", description: "", status: "completed", agentId: "claude", ...over } as Task;
}

describe("getLibrary", () => {
	beforeEach(() => {
		mockData.loadProjects.mockResolvedValue([project]);
		mockData.loadVirtualProjects.mockResolvedValue([{ id: "ops", name: "Operations", path: "" } as Project]);
		mockExists.mockReset();
		mockExists.mockReturnValue(true);
	});

	it("walks every project and task status, and flags records whose file is gone", async () => {
		mockData.loadTasks.mockImplementation(async (p: Project) =>
			p.id === "p1"
				? [task({ status: "in-progress", sharedImages: [media({ id: "gone", storedPath: "/pool/gone.png" })] }), task({ id: "t2", sharedArtifacts: [artifact({})] })]
				: [task({ id: "t3", sharedVideos: [media({ id: "v", mime: "video/mp4" })] })],
		);
		mockExists.mockImplementation((path: string) => path !== "/pool/gone.png");
		const report = await getLibrary();
		expect(report.items.map((i) => [i.projectId, i.taskId, i.missing])).toEqual([
			["p1", "t1", true],
			["p1", "t2", false],
			["ops", "t3", false],
		]);
	});
});

function item(over: Partial<LibraryItem>): LibraryItem {
	return {
		key: over.key ?? `k-${Math.random()}`, kind: "image", projectId: "p1", projectName: "dev-3.0", taskId: "t1", taskSeq: 1, taskTitle: "Fix login",
		taskStatus: "completed", agentId: "claude", title: "Shot", name: "shot.png", createdAt: 0, bytes: 0, versions: 1, unread: false,
		missing: false, goneBytes: 0, live: false, order: 0, ...over,
	};
}

describe("library renderer helpers", () => {
	const items = [
		item({ key: "a", kind: "report", title: "Race audit", bytes: 50, createdAt: 30, unread: true, order: 1 }),
		item({ key: "b", kind: "video", title: "Promo cut", caption: "final mix", bytes: 900, createdAt: 10, projectId: "p2", projectName: "video-edit", taskId: "t9" }),
		item({ key: "c", kind: "report", title: "Old audit", bytes: 5, createdAt: 20, order: 0 }),
	];
	const all = { query: "", kind: "all" as const, projectId: null, unseenOnly: false };

	it("never matches search text inside a privacy-locked project", () => {
		expect(filterLibraryItems(items, { ...all, query: "promo", isLocked: (id) => id === "p2" })).toEqual([]);
		expect(filterLibraryItems(items, { ...all, isLocked: (id) => id === "p2" }).length).toBe(3);
	});

	it("lists a clip the user deleted as a tombstone: no bytes, not missing, never deletable again", () => {
		const clip = media({ id: "v1", mime: "video/mp4", name: "cut.mp4", bytes: 50, removedAt: 5000, removedBytes: 50 });
		const [item] = taskLibraryItems(project, task({ sharedVideos: [clip] }));
		mockExists.mockReturnValue(false);
		const checked = applyLibraryPresence(item, existsSync);
		expect(checked).toMatchObject({ removedAt: 5000, bytes: 0, goneBytes: 0, missing: false });
		expect(isLibraryItemDeletable(checked)).toBe(false);
		mockExists.mockReturnValue(true);
	});

	it("groups only deletable clips per task for the delete call", () => {
		const items = [
			...taskLibraryItems(project, task({ id: "t1", sharedVideos: [media({ id: "v1", mime: "video/mp4" })], sharedImages: [media({ id: "i1" })] })),
			...taskLibraryItems(project, task({ id: "t2", sharedAudio: [media({ id: "a1", mime: "audio/mpeg" }), media({ id: "a2", mime: "audio/mpeg", removedAt: 1 })] })),
		];
		expect(libraryDeleteGroups(items).map((g) => [g.taskId, g.items.map((i) => i.id)])).toEqual([["t1", ["v1"]], ["t2", ["a1"]]]);
	});
});
