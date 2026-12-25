import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));

import * as data from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessConversationHandlers } from "../rpc-handlers/harness-conversation";

const ids = { projectId: "p1", taskId: "t1" };
const search = (params: Record<string, unknown>) => harnessConversationHandlers.searchHarnessHistory({ ...ids, view: "v1", query: "needle", ...params } as never);

beforeEach(() => {
	vi.mocked(data.getProject).mockResolvedValue({ id: "p1", path: "/projects/app" } as never);
	vi.mocked(data.getTask).mockResolvedValue({ id: "t1", agentId: "builtin-dev3" } as never);
	setOwnHarnessEnabled(true);
});
afterEach(() => {
	setOwnHarnessEnabled(false);
	vi.restoreAllMocks();
});

describe("searchHarnessHistory", () => {
	it("refuses while dev3 Agent is off", async () => {
		setOwnHarnessEnabled(false);
		await expect(search({})).rejects.toThrow(/dev3 Agent is off/);
	});
});
