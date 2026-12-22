import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../data", () => ({ getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));

import { MAX_HISTORY_QUERY_CHARS } from "../../shared/harness-history-search";
import * as data from "../data";
import { HarnessConversations } from "../harness/conversation";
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
	it("passes on the view, the text and the page, and nothing else a client adds", async () => {
		const run = vi.spyOn(HarnessConversations.prototype, "searchHistory").mockResolvedValue({ status: "superseded" });
		await search({ start: 50, limit: 20, dir: "/etc", sessionId: "other" });
		expect(run.mock.calls[0][2]).toEqual({ view: "v1", query: "needle", start: 50, limit: 20 });
	});

	it("cuts a long query and drops a page that is not a whole number", async () => {
		const run = vi.spyOn(HarnessConversations.prototype, "searchHistory").mockResolvedValue({ status: "superseded" });
		await search({ query: "x".repeat(5000), start: -1, limit: 1.5 });
		expect(run.mock.calls[0][2]).toEqual({ view: "v1", query: "x".repeat(MAX_HISTORY_QUERY_CHARS), start: undefined, limit: undefined });
	});

	it.each([{ view: "" }, { view: "x".repeat(201) }, { view: 7 }, { query: null }])("refuses %j", async (params) => {
		await expect(search(params)).rejects.toThrow(/names its view/);
	});

	it("refuses a terminal task", async () => {
		vi.mocked(data.getTask).mockResolvedValue({ id: "t1" } as never);
		await expect(search({})).rejects.toThrow(/Only a harness task/);
	});

	it("refuses while dev3 Agent is off", async () => {
		setOwnHarnessEnabled(false);
		await expect(search({})).rejects.toThrow(/dev3 Agent is off/);
	});
});
