/** What the user wrote for a terminal agent, when dev3 or the pane dies before it is typed: real store, hold and files. */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/held-copies`);
vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../paths", async (original) => ({ ...(await original<object>()), DEV3_HOME: TEST_HOME, OPS_DIR: `${TEST_HOME}/ops` }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => undefined, pushCliToast: vi.fn() }));

import { requireTestSandbox } from "../../../test-isolation";
import { agentMessageHoldKey, flushHeldAgentMessagesForTask, holdAgentMessage, type HeldDeliveryResult, resetAgentMessageHolds } from "../agent-message-hold";
import * as data from "../data";
import { heldCopyFate, returnHeldCopies } from "../held-copies";

const project = { id: "p1", name: "app", path: "/tmp/held-copies", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2026-01-01T00:00:00Z" } as unknown as Project;
const board = `${TEST_HOME}/data/tmp-held-copies/tasks.json`;
const copies = () => readdirSync(`${TEST_HOME}/held-messages`);
const draft = async () => (await data.getTask(project, "t1")).messageDraft;

function hold(text: string, result: HeldDeliveryResult = "landed"): void {
	const fate = heldCopyFate({ id: "t1", projectId: "p1" } as Task, text);
	holdAgentMessage(agentMessageHoldKey("tmux", "t1", "%1"), { text, bytes: text.length, deliver: () => result, submit: () => "landed", fate }, {});
}

/** The dev3 that held these is gone: pid 2^30 is above every system's limit. */
function killDev3(): void {
	resetAgentMessageHolds();
	for (const name of copies()) {
		const path = `${TEST_HOME}/held-messages/${name}`;
		writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), pid: 2 ** 30 }));
	}
}

beforeEach(() => {
	requireTestSandbox();
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(board.replace("/tasks.json", ""), { recursive: true });
	writeFileSync(`${TEST_HOME}/projects.json`, JSON.stringify([project]));
	writeFileSync(board, JSON.stringify([{
		id: "t1", seq: 1, projectId: "p1", title: "T", description: "d", status: "in-progress", baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: project.createdAt, updatedAt: project.createdAt, labelIds: [], messageDraft: { text: "half a thought", sendOnStop: true, updatedAt: "t0" },
	}]));
	data._resetDataCaches();
});
afterEach(() => resetAgentMessageHolds());

it("brings a held message back beside the saved draft, disarmed, once, after dev3 died", async () => {
	hold("please rename the flag");
	await returnHeldCopies();
	expect((await draft())?.text, "a live dev3 still holds it").toBe("half a thought");

	killDev3();
	await Promise.all([returnHeldCopies(), returnHeldCopies()]);
	expect(await draft()).toEqual({ text: "half a thought\n\nplease rename the flag", notSent: true, updatedAt: expect.any(String) });
	expect(copies()).toEqual([]);
});

it("brings nothing back once the message was typed and submitted", async () => {
	hold("please rename the flag");
	flushHeldAgentMessagesForTask("t1");
	await vi.waitFor(() => expect(copies()).toEqual([]));
	await returnHeldCopies();
	expect((await draft())?.text).toBe("half a thought");
});

it("brings a message back at once when its pane died first", async () => {
	hold("please rename the flag", "failed");
	flushHeldAgentMessagesForTask("t1");
	await vi.waitFor(async () => expect((await draft())?.text).toContain("please rename the flag"));
});
