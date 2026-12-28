import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { FirstStart } from "../../shared/first-start";
import { projectStorageKey } from "../../shared/project-storage-key";
import type { GlobalSettings } from "../../shared/types";
import { type Board, createBoard, makeProject, makeTask } from "./board-operations-harness";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("bun:ffi", () => ({ dlopen: vi.fn(), FFIType: {} }));

const originalHome = process.env.HOME;
let board: Board;
let needed: (projects: string) => Promise<boolean>;

beforeAll(async () => {
	board = await createBoard();
	(await import("../harness-visibility")).setOwnHarnessEnabled(true);
	const { readFirstStart } = await import("../first-start");
	const settings = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-default" } as GlobalSettings;
	needed = async (projects) => {
		writeFileSync(join(board.home, ".dev3.0", "projects.json"), projects);
		const start: FirstStart = await readFirstStart(settings, async () => ({ harnesses: [], usable: [], noneInstalled: true }));
		return start.needed;
	};
});
afterAll(() => {
	board.cleanup();
	process.env.HOME = originalHome;
});

// Somebody with work here must never open dev3 and find their board gone behind a newcomer's screen.
it("shows only where nobody has worked: no project ever, no task on any board, and a list it could read", async () => {
	expect(await needed("[]")).toBe(true);
	expect(await needed(JSON.stringify([{ ...makeProject(), deleted: true }]))).toBe(false);
	expect(await needed("{ half a file")).toBe(false);

	const ops = { ...makeProject(), id: "ops", name: "Operations", path: join(board.home, ".dev3.0", "ops", "operations"), kind: "virtual", builtin: true };
	writeFileSync(join(board.home, ".dev3.0", "virtual-projects.json"), JSON.stringify([ops]));
	expect(await needed("[]")).toBe(true);
	const boardDir = join(board.home, ".dev3.0", "data", projectStorageKey(ops.path));
	mkdirSync(boardDir, { recursive: true });
	writeFileSync(join(boardDir, "tasks.json"), JSON.stringify([makeTask({ projectId: "ops", status: "completed" })]));
	expect(await needed("[]")).toBe(false);
});

// "The agent works on these very files" must never mean everything they have.
it("refuses the home folder, what holds it and dev3's own data, and takes a folder inside", async () => {
	const { inspectPickedFolder } = await import("../first-start");
	const quotes = join(board.home, "Quotes");
	mkdirSync(quotes);
	writeFileSync(join(quotes, "offer.txt"), "410 EUR");

	expect(await inspectPickedFolder(board.home)).toEqual({ ok: false, reason: "too-wide" });
	expect(await inspectPickedFolder(join(board.home, ".."))).toEqual({ ok: false, reason: "too-wide" });
	expect(await inspectPickedFolder(join(board.home, ".dev3.0", "data"))).toEqual({ ok: false, reason: "dev3-data" });
	expect(await inspectPickedFolder(quotes)).toMatchObject({ ok: true, kind: "folder", files: ["offer.txt"] });
	rmSync(quotes, { recursive: true });
});

// It writes into the user's own home folder: nothing there may be overwritten, not even by a second click.
it("makes the sample files beside whatever is there, and uses the ones it made before", async () => {
	const { makeSampleFolder } = await import("../first-start");
	const taken = join(homedir(), "dev3 example");
	mkdirSync(taken);
	writeFileSync(join(taken, "offer-alder.txt"), "mine");
	const make = (name = "dev3 example") => makeSampleFolder({ name, texts: ["a", "b", "c"] });

	const made = await make();
	expect(made).toMatchObject({ ok: true, name: "dev3 example 2", files: ["offer-alder.txt", "offer-birch.txt", "offer-cedar.txt"] });
	expect(await make()).toEqual(made);
	expect(readFileSync(join(taken, "offer-alder.txt"), "utf8")).toBe("mine");
	expect(await make("../../outside")).toMatchObject({ path: join(homedir(), "outside") });
});
