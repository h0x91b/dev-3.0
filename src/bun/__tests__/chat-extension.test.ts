import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";

const DEV3_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/chat-extension`);
const board = vi.hoisted(() => ({ tasks: [] as unknown[] }));
vi.mock("../paths", () => ({ DEV3_HOME, OPS_DIR: `${DEV3_HOME}/ops` }));
vi.mock("../file-lock", () => ({ withFileLock: async <T>(_path: string, fn: () => Promise<T>): Promise<T> => fn() }));
vi.mock("../data", () => ({ loadProjects: async () => [{ id: "p" }], loadVirtualProjects: async () => [], loadTasksUnfiltered: async () => board.tasks }));

import { chatExtension } from "../chat-extension";
import { installExtensionFromFolder } from "../extensions";

const OWN = `${DEV3_HOME}-own`;
const REVIEW = `${DEV3_HOME}-review`;
const own = { worktreePath: OWN };

function write(dir: string, code = "export default {};"): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(`${dir}/dev3-extension.json`, JSON.stringify({ id: "focus-list", name: "Focus list", version: "1.0.0", publisher: "Me", engines: { dev3: "^1.0.0" }, contributes: { boardViews: [{ id: "focus", label: "Focus" }] } }));
	writeFileSync(`${dir}/index.js`, code);
}

beforeEach(() => {
	for (const dir of [DEV3_HOME, OWN, REVIEW]) rmSync(dir, { recursive: true, force: true });
	for (const dir of [DEV3_HOME, OWN, REVIEW]) mkdirSync(dir, { recursive: true });
	board.tasks = [];
});

describe("the folder a chat offers as an extension", () => {
	it("offers nothing on someone else's code, also when a chat on its own code reaches it through a link", async () => {
		write(`${REVIEW}/ext`);
		symlinkSync(`${REVIEW}/ext`, `${OWN}/looks-mine`);
		expect(await chatExtension({ worktreePath: REVIEW, foreignCode: true }, "ext")).toEqual({ state: "foreign" });
		expect(await chatExtension({ worktreePath: REVIEW, taskType: "pr-review" }, "ext")).toEqual({ state: "foreign" });
		board.tasks = [{ worktreePath: REVIEW, foreignCode: true }];
		expect(await chatExtension(own, `${OWN}/looks-mine`)).toEqual({ state: "foreign" });
	});

	it("names the real folder behind a link, and refuses one that is gone, not an extension or on the network", async () => {
		write(`${OWN}/real`);
		symlinkSync(`${OWN}/real`, `${OWN}/link`);
		expect(await chatExtension(own, `${OWN}/link`)).toMatchObject({ state: "offered", inspection: { sourcePath: realpathSync(`${OWN}/real`), alreadyTrusted: false } });
		expect(await chatExtension(own, `${OWN}/gone`)).toEqual({ state: "unusable", reason: "missing" });
		expect(await chatExtension(own, OWN)).toMatchObject({ state: "unusable", reason: "invalid" });
		expect(await chatExtension(own, "\\\\server\\share")).toEqual({ state: "unusable", reason: "path" });
	});

	it("installs nothing by itself, then tells the same code from changed code", async () => {
		write(`${OWN}/ext`);
		const offer = await chatExtension(own, `${OWN}/ext`);
		expect(existsSync(`${DEV3_HOME}/extensions`)).toBe(false);
		if (offer.state !== "offered") throw new Error(offer.state);
		await installExtensionFromFolder(offer.inspection.sourcePath, true, offer.inspection.codeHash);
		expect(await chatExtension(own, `${OWN}/ext`)).toMatchObject({ state: "installed", off: false });
		write(`${OWN}/ext`, "export default { changed: true };");
		expect(await chatExtension(own, `${OWN}/ext`)).toMatchObject({ state: "offered", replaces: "1.0.0", inspection: { alreadyTrusted: false } });
	});
});
