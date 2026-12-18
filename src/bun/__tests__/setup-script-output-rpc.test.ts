import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(async () => ({ id: "p1" })), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null, isActive: () => false, pushCliAttention: vi.fn(), log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
const taskRoot = mkdtempSync(join(tmpdir(), "setup-output-"));
vi.mock("../git", () => ({ taskDir: () => taskRoot }));

import * as data from "../data";
import { taskLifecycleHandlers } from "../rpc-handlers/task-lifecycle";

beforeEach(() => {
	mkdirSync(join(taskRoot, "logs"), { recursive: true });
	writeFileSync(join(taskRoot, "logs", "setup.log"), "installing\nAPI_TOKEN=abc123\ndone\n");
});

describe("getSetupScriptOutput", () => {
	it("reads a dev3 task's setup log from its folder, secrets redacted", async () => {
		vi.mocked(data.getTask).mockResolvedValue({ id: "t1", agentId: "builtin-dev3" } as never);
		const { tail } = await taskLifecycleHandlers.getSetupScriptOutput({ taskId: "t1", projectId: "p1" });
		expect(tail).toBe("installing\nAPI_TOKEN=[redacted]\ndone");
	});

	it("gives a terminal task nothing: its pane shows the script", async () => {
		vi.mocked(data.getTask).mockResolvedValue({ id: "t1", agentId: "claude" } as never);
		expect(await taskLifecycleHandlers.getSetupScriptOutput({ taskId: "t1", projectId: "p1" })).toEqual({ tail: "" });
	});
});
