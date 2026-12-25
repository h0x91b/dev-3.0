import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Project, Task } from "../../shared/types";

const { home } = vi.hoisted(() => ({ home: `${process.env.DEV3_TEST_ROOT}/board-processes` }));
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));

import { _resetDataCaches, loadTasks, updateTaskWith } from "../data";

const project = { id: "p1", name: "shared", path: "/tmp/board-processes", defaultBaseBranch: "main", labels: [], customColumns: [] } as unknown as Project;
const dir = `${home}/data/tmp-board-processes`;
const file = `${dir}/tasks.json`;
const writer = fileURLToPath(new URL("./fixtures/board-writer-process.ts", import.meta.url));
const ROUNDS = 25;

const description = async () => (await loadTasks(project)).find((task) => task.id === "shared")?.description ?? "";
const append = (token: string) =>
	updateTaskWith(project, "shared", (task) => ({ updates: { description: `${task.description} ${token}` }, result: null }));

let running: ChildProcess | null = null;

function otherProcess(mode: "alternate" | "concurrent", rounds = ROUNDS): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn("bun", [writer, JSON.stringify(project), "shared", String(rounds), mode], {
			env: { ...process.env, DEV3_HOME: home },
			stdio: ["ignore", "ignore", "pipe"],
		});
		running = child;
		let stderr = "";
		child.stderr.on("data", (chunk) => { stderr += chunk; });
		child.on("error", reject);
		child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`writer exited ${code}: ${stderr.slice(-2000)}`))));
	});
}

const tokens = (prefix: string) => Array.from({ length: ROUNDS }, (_, i) => `${prefix}${i}`);

beforeEach(() => {
	rmSync(home, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	// Large enough to be cloned: on a Mac the other process, a real Bun, clones it, and this one cannot, as an older version.
	writeFileSync(file, JSON.stringify([
		{ id: "other", seq: 1, title: "other", description: "x".repeat(1_500_000), status: "todo" },
		{ id: "shared", seq: 2, title: "shared", description: "start", status: "todo" },
	]));
	_resetDataCaches();
});
// A failed test must not leave its writer waiting for a turn that never comes.
afterEach(() => { running?.kill(); });
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("two processes writing one board", () => {
	it("loses no update when they take turns", async () => {
		const child = otherProcess("alternate");
		let failed: unknown;
		child.catch((error) => { failed = error; });
		for (let i = 0; i < ROUNDS; i++) {
			await append(`P${i}`);
			while (!(await description()).endsWith(`C${i}`)) {
				if (failed) throw failed;
				await new Promise((resolve) => setTimeout(resolve, 2));
			}
		}
		await child;
		const expected = ["start", ...tokens("P").flatMap((token, i) => [token, `C${i}`])].join(" ");
		expect((JSON.parse(readFileSync(file, "utf8")) as Task[])[1].description).toBe(expected);
		expect(await description()).toBe(expected);
	}, 60_000);

	it("loses no update when they write at the same time", async () => {
		const child = otherProcess("concurrent");
		await Promise.all([child, (async () => { for (const token of tokens("P")) await append(token); })()]);
		const written = (JSON.parse(readFileSync(file, "utf8")) as Task[])[1].description.split(" ");
		expect([...written].sort()).toEqual(["start", ...tokens("P"), ...tokens("C")].sort());
		// Each writer's own changes also keep their order.
		expect(written.filter((token) => token.startsWith("P"))).toEqual(tokens("P"));
		expect(written.filter((token) => token.startsWith("C"))).toEqual(tokens("C"));
	}, 60_000);

	it("leaves a whole board however suddenly a writer is killed", async () => {
		for (let round = 0; round < 6; round++) {
			const child = otherProcess("concurrent", 100_000);
			child.catch(() => {});
			// Taken before the child has started, so nothing of it is in there.
			const from = await description();
			while ((await description()) === from) await new Promise((resolve) => setTimeout(resolve, 2));
			await new Promise((resolve) => setTimeout(resolve, 7 * round));
			running!.kill("SIGKILL");
			await expect(child).rejects.toThrow("writer exited null");
			const [other, shared] = JSON.parse(readFileSync(file, "utf8")) as Task[];
			expect(other.description).toHaveLength(1_500_000);
			// Its changes are there in order and without a gap, up to where it died.
			const written = shared.description.slice(from.length).trim().split(" ");
			expect(shared.description.startsWith(from)).toBe(true);
			expect(written).toEqual(written.map((_, i) => `C${i}`));
			// The dead writer's lock would only be waited for.
			rmSync(`${file}.lock`, { recursive: true, force: true });
			await append(`R${round}`);
			expect((await description()).endsWith(`R${round}`)).toBe(true);
		}
	}, 60_000);
});
