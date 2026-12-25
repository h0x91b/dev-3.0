import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const getProject = vi.fn();
const getTask = vi.fn();
vi.mock("../data", () => ({
	getProject: (...args: unknown[]) => getProject(...args),
	getTask: (...args: unknown[]) => getTask(...args),
}));

const runGitHub = vi.fn();
vi.mock("../github", () => ({
	runGitHub: (...args: unknown[]) => runGitHub(...args),
	resolveGitHubAccount: vi.fn(async () => ({ host: "github.com", login: "me", active: true })),
	getGitHubCliStatus: vi.fn(async () => ({ accounts: [] })),
}));

const sendMessageImmediately = vi.fn();
vi.mock("../scheduled-message-scheduler", () => ({
	sendMessageImmediately: (...args: unknown[]) => sendMessageImmediately(...args),
}));

const taskDirRoot = `/tmp/dev3-pr-comments-test-${process.pid}`;
vi.mock("../git", () => ({
	taskDir: () => taskDirRoot,
}));

import { _resetPrCommentsCache, prCommentsHandlers } from "../rpc-handlers/pr-comments";

const project = { id: "p1", path: "/tmp/proj" };
const task = {
	id: "t1",
	prNumber: 42,
	prUrl: "https://github.com/acme/widget/pull/42",
	worktreePath: "/tmp/wt/t1",
	status: "in-progress",
};

function commentNode(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "c1",
		body: "Please rename this.",
		createdAt: "2026-07-18T10:00:00Z",
		url: "https://github.com/acme/widget/pull/42#discussion_r1",
		author: { login: "alice", __typename: "User" },
		...overrides,
	};
}

function threadNode(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "th1",
		path: "src/app.ts",
		line: 10,
		originalLine: 8,
		startLine: null,
		diffSide: "RIGHT",
		isResolved: false,
		isOutdated: false,
		comments: { nodes: [commentNode()] },
		...overrides,
	};
}

function graphqlResponse(field: "reviewThreads" | "comments", nodes: unknown[], hasNextPage = false, endCursor: string | null = null) {
	return {
		ok: true,
		code: 0,
		stderr: "",
		stdout: JSON.stringify({
			data: {
				repository: {
					pullRequest: {
						[field]: { nodes, pageInfo: { hasNextPage, endCursor } },
					},
				},
			},
		}),
	};
}

/** Route the mocked gh calls by which GraphQL query they carry. */
function mockGraphQL(handlers: {
	reviewThreads: Array<ReturnType<typeof graphqlResponse>>;
	comments: Array<ReturnType<typeof graphqlResponse>>;
}) {
	const remaining = {
		reviewThreads: [...handlers.reviewThreads],
		comments: [...handlers.comments],
	};
	runGitHub.mockImplementation(async (_project: unknown, _cwd: unknown, args: string[]) => {
		const query = args.find((arg) => arg.startsWith("query="));
		const field = query?.includes("reviewThreads(") ? "reviewThreads" : "comments";
		const next = remaining[field].shift();
		if (!next) throw new Error(`unexpected extra ${field} page request`);
		return next;
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetPrCommentsCache();
	getProject.mockResolvedValue(project);
	getTask.mockResolvedValue(task);
});

describe("getTaskPrComments", () => {
	it("fetches threads and conversation and assembles the payload", async () => {
		mockGraphQL({
			reviewThreads: [graphqlResponse("reviewThreads", [threadNode()])],
			comments: [graphqlResponse("comments", [commentNode({ id: "ic1", body: "LGTM but…" })])],
		});

		const result = await prCommentsHandlers.getTaskPrComments({ taskId: "t1", projectId: "p1" });
		expect(result?.prNumber).toBe(42);
		expect(result?.prUrl).toBe(task.prUrl);
		expect(result?.threads).toHaveLength(1);
		expect(result?.threads[0].comments[0].author).toBe("alice");
		expect(result?.conversation).toHaveLength(1);
		expect(result?.conversation[0].body).toBe("LGTM but…");
		expect(runGitHub).toHaveBeenCalledTimes(2);
	});

	it("throws when GraphQL reports errors or the gh command fails", async () => {
		const cases: Array<[response: object, error: RegExp]> = [
			[{ ok: true, code: 0, stderr: "", stdout: JSON.stringify({ errors: [{ message: "Field 'reviewThreads' is broken" }] }) }, /broken/],
			[{ ok: false, code: 1, stderr: "gh: not authenticated", stdout: "" }, /not authenticated/],
		];
		for (const [response, error] of cases) {
			_resetPrCommentsCache();
			runGitHub.mockResolvedValue(response);
			await expect(prCommentsHandlers.getTaskPrComments({ taskId: "t1", projectId: "p1" }), String(error)).rejects.toThrow(error);
		}
	});
});

// The spill itself lives in agent-message-spill.ts and is covered there; this
// handler only hands the review over whole and reports back where it landed.
describe("sendAgentMessageNow", () => {
	// The user clicked the button and is watching the terminal: a held message would
	// type nothing at all, which is exactly what "the button does nothing" looked like.
	it("delivers the text to the task's live agent, never held, reporting no spill path for text", async () => {
		sendMessageImmediately.mockResolvedValue({ status: "delivered", spilledPath: null });
		const result = await prCommentsHandlers.sendAgentMessageNow({ taskId: "t1", projectId: "p1", text: "fix it" });
		expect(sendMessageImmediately).toHaveBeenCalledWith(task, "fix it", null, null, { hold: false, origin: "user" });
		expect(result).toEqual({ spilledPath: null, status: "delivered" });
	});
});
