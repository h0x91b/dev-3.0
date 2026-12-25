import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-logretention-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => undefined }));

import type { Project } from "../../shared/types";
import { pruneAllLogs } from "../log-retention";
import { messageLogDir } from "../agent-message-log";
import { notificationLogDir } from "../notification-log";

const projects = [
	{ id: "a", name: "A", path: "/Users/x/repo-a" },
	{ id: "b", name: "B", path: "/Users/x/repo-b" },
] as unknown as Project[];

function write(dir: string, day: string, bytes: number) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(`${dir}/${day}.jsonl`, "x".repeat(bytes));
}

beforeEach(() => {
	rmSync(notificationLogDir(), { recursive: true, force: true });
	for (const project of projects) rmSync(messageLogDir(project), { recursive: true, force: true });
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("pruneAllLogs", () => {
	it("applies the retention to the notification log and every project, and deletes nothing for forever", () => {
		const now = new Date(2026, 10, 15);
		for (const dir of [notificationLogDir(), messageLogDir(projects[0]), messageLogDir(projects[1])]) {
			write(dir, "2026-11-14", 1);
			write(dir, "2026-01-01", 1);
		}
		pruneAllLogs(projects, 30, now);
		for (const dir of [notificationLogDir(), messageLogDir(projects[0]), messageLogDir(projects[1])]) {
			expect(readdirSync(dir)).toEqual(["2026-11-14.jsonl"]);
		}

		// A forever retention deletes nothing.
		write(notificationLogDir(), "2001-01-01", 1);
		write(messageLogDir(projects[0]), "2001-01-01", 1);
		pruneAllLogs(projects, null, now);
		expect(readdirSync(notificationLogDir())).toHaveLength(2);
		expect(readdirSync(messageLogDir(projects[0]))).toHaveLength(2);
	});
});
