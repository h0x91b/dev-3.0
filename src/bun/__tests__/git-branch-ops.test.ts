import { describe, it, expect, vi, beforeEach } from "vitest";
import { startManualClock } from "../../../test-auto-clock";

const { spawnMock } = vi.hoisted(() => ({
	spawnMock: vi.fn(),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

// Queue of canned responses for spawn() calls
let spawnResponses: Array<{ exitCode: number; stdout: string; stderr: string }> = [];

/** Enqueue a canned response for the next spawn() call. */
function queueResponse(exitCode: number, stdout: string, stderr = "") {
	spawnResponses.push({ exitCode, stdout, stderr });
}

vi.mock("../spawn", () => ({
	spawn: spawnMock,
}));

function makeFakeProc(stdout: string, stderr: string, exitCode: number) {
	const encoder = new TextEncoder();
	return {
		exited: Promise.resolve(exitCode),
		stdout: new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(stdout));
				controller.close();
			},
		}),
		stderr: new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(stderr));
				controller.close();
			},
		}),
	};
}

spawnMock.mockImplementation(() => {
		const response = spawnResponses.shift() ?? { exitCode: 1, stdout: "", stderr: "no response queued" };
		return makeFakeProc(response.stdout, response.stderr, response.exitCode);
});

import { fetchFork, getTaskDiff, detectDefaultCompareRef, isForeignBranchRef, _resetFetchState, _resetCompareRefCache } from "../git";

beforeEach(() => {
	spawnResponses = [];
	_resetFetchState();
	_resetCompareRefCache();
	spawnMock.mockClear();
	spawnMock.mockImplementation(() => {
		const response = spawnResponses.shift() ?? { exitCode: 1, stdout: "", stderr: "no response queued" };
		return makeFakeProc(response.stdout, response.stderr, response.exitCode);
	});
});

// ─── getCurrentBranch ────────────────────────────────────────────────────────

// ─── pullOrigin ──────────────────────────────────────────────────────────────

// ─── isWorktreeDirty ────────────────────────────────────────────────────────

// ─── getUnpushedCount ────────────────────────────────────────────────────────

// ─── getBehindOriginCount ────────────────────────────────────────────────────

// ─── getBranchStatus ─────────────────────────────────────────────────────────

// ─── canRebaseCleanly ────────────────────────────────────────────────────────

// ─── getUncommittedChanges ───────────────────────────────────────────────────

// ─── getTaskDiff ─────────────────────────────────────────────────────────────

describe("getTaskDiff", () => {
	// Content is read via the `git cat-file` batch protocol: --batch-check emits
	// "<oid> blob <size>" per requested path, --batch emits that header followed
	// by <size> raw bytes and a trailing newline. These helpers mint matching
	// canned responses with a fixed (valid-shaped) object id.
	const OID = "0123456789abcdef0123456789abcdef01234567";
	const enc = new TextEncoder();
	const catCheck = (size: number) => `${OID} blob ${size}\n`;
	const catBlob = (content: string) => `${OID} blob ${enc.encode(content).length}\n${content}\n`;

	it("diffs unpushed mode against the merge-base, not the upstream tip (three-dot)", async () => {
		// Regression: when the upstream has diverged from HEAD (rebase / force-push /
		// upstream tracks an advancing base), a two-dot `upstream..HEAD` diff leaks
		// the upstream's independent commits in reverse. Comparing against the
		// merge-base shows only what HEAD added.
		const MERGE_BASE = "abcabcabcabcabcabcabcabcabcabcabcabcabca";
		queueResponse(0, "origin/dev3/feature\n");   // getUpstreamRef (@{upstream})
		queueResponse(0, `${MERGE_BASE}\n`);          // git merge-base origin/dev3/feature HEAD
		queueResponse(0, "M\0src/app.ts\0");          // listDiffEntries (name-status)
		queueResponse(0, "1\t1\tsrc/app.ts\n");       // getDiffShortStat
		queueResponse(0, "1\t1\tsrc/app.ts\0");       // getNumstat
		queueResponse(0, catCheck(13));               // old ref (merge-base) batch-check
		queueResponse(0, catBlob("const a = 1;\n"));  // old ref batch
		queueResponse(0, catCheck(13));               // new ref (HEAD) batch-check
		queueResponse(0, catBlob("const a = 2;\n"));  // new ref batch

		const result = await getTaskDiff("/repo", "unpushed", {
			baseBranch: "main",
			compareRef: "origin/main",
			compareLabel: "origin/main",
		});

		// Upstream is resolved via merge-base before diffing.
		const cmds = spawnMock.mock.calls.map((c) => (c[0] as string[]).join(" "));
		expect(cmds.some((c) => c.includes("merge-base origin/dev3/feature HEAD"))).toBe(true);
		// Every diff endpoint is the merge-base SHA, never the bare upstream tip.
		const diffCmds = cmds.filter((c) => c.includes(" diff "));
		expect(diffCmds.length).toBeGreaterThan(0);
		for (const c of diffCmds) {
			expect(c).toContain(MERGE_BASE);
			expect(c).not.toContain("origin/dev3/feature");
		}
		// Label still reports the upstream the user is comparing against.
		expect(result.fallbackReason).toBeNull();
		expect(result.compareRef).toBe("origin/dev3/feature");
		expect(result.files[0]).toEqual(expect.objectContaining({
			displayPath: "src/app.ts",
			oldContent: "const a = 1;\n",
			newContent: "const a = 2;\n",
		}));
	});
});

// ─── listBranches ────────────────────────────────────────────────────────────

// ─── detectDefaultCompareRef ────────────────────────────────────────────────

describe("detectDefaultCompareRef", () => {
	it("prefers origin/main even when a single committer owns the repo", async () => {
		queueResponse(0, "origin\n"); // remotes
		queueResponse(0, "abc123\n"); // rev-parse --verify origin/main
		queueResponse(0, "abc123\n"); // rev-parse --verify main
		queueResponse(0, ""); // branch --set-upstream-to origin/main main

		const ref = await detectDefaultCompareRef("/repo", "main");

		expect(ref).toBe("origin/main");
	});
});

// ─── getOriginUrl ────────────────────────────────────────────────────────────

// ─── deriveForkUrl ───────────────────────────────────────────────────────────

it("stops a stalled fork fetch without prompting or accepting a stale ref", async () => {
	startManualClock();
	vi.stubEnv("GIT_SSH", "");
	vi.stubEnv("GIT_SSH_COMMAND", "");
	const kill = vi.fn();
	spawnMock.mockImplementation((cmd: string[]) => {
		if (cmd.includes("fetch")) return { ...makeFakeProc("", "", 0), exited: new Promise(() => {}), kill };
		if (cmd.includes("core.sshCommand")) return makeFakeProc("", "", 1);
		const owner = cmd.includes("origin") ? "upstream" : "contributor";
		return makeFakeProc(`git@github.com:${owner}/repo.git`, "", 0);
	});
	try {
		const result = fetchFork("/repo", "contributor", "fix/bug");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(kill).toHaveBeenCalled();
		expect(await result).toBe(false);
		const fetch = spawnMock.mock.calls.find(([cmd]) => cmd.includes("fetch"));
		expect(fetch?.[1].env).toMatchObject({
			GIT_TERMINAL_PROMPT: "0",
			GIT_ASKPASS: "",
			GCM_INTERACTIVE: "Never",
			GIT_SSH_COMMAND: expect.stringContaining("BatchMode=yes"),
		});
	} finally {
		vi.unstubAllEnvs();
	}
});

// ─── isForeignBranchRef ──────────────────────────────────────────────────────

describe("isForeignBranchRef", () => {
	// The whole reason this asks for remotes instead of `rev-parse refs/remotes/...`:
	// a merged pull request's branch is deleted upstream, and the ref check would
	// then quietly hand the task back its own trust.
	it("origin, fork-remote and refs/remotes/ refs → foreign, even after the upstream branch was deleted", async () => {
		queueResponse(0, "origin\n");
		expect(await isForeignBranchRef("/repo", "origin/feat/x")).toBe(true);
		queueResponse(0, "origin\nyanive\n");
		expect(await isForeignBranchRef("/repo", "yanive/feat/x")).toBe(true);
		queueResponse(0, "origin\n");
		expect(await isForeignBranchRef("/repo", "refs/remotes/origin/feat/x")).toBe(true);
		queueResponse(0, "origin\nyanive\n"); // remote survives, branch does not
		expect(await isForeignBranchRef("/repo", "yanive/merged-and-deleted")).toBe(true);
	});

	it("git failure → foreign, never trusted", async () => {
		queueResponse(1, "", "fatal: not a git repository");
		expect(await isForeignBranchRef("/not-a-repo", "origin/feat/x")).toBe(true);
	});
});

// ─── localBranchNameForRef / refAuthorAndSubject ─────────────────────────────

