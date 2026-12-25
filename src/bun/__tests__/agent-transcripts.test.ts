import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveResumableSessionIds } from "../agent-transcripts";
import { claudeEncodePath } from "../../shared/conversation-search-core";

const WORKTREE = "/Users/dev/.dev3.0/ops/operations/7d8312c0/work";

let home: string;

function transcriptDir(): string {
	return join(home, ".claude", "projects", claudeEncodePath(WORKTREE));
}

/** Seed a claude transcript; `ageSeconds` back-dates it so ordering is explicit. */
function seedTranscript(sessionId: string, ageSeconds: number): void {
	const dir = transcriptDir();
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `${sessionId}.jsonl`);
	writeFileSync(file, `${JSON.stringify({ type: "assistant", sessionId })}\n`);
	const when = new Date(Date.UTC(2026, 6, 27) - ageSeconds * 1000);
	utimesSync(file, when, when);
}

/** Seed a transcript for an arbitrary working directory — a conversation's origin store. */
function seedTranscriptFor(cwd: string, sessionId: string): void {
	const dir = join(home, ".claude", "projects", claudeEncodePath(cwd));
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${sessionId}.jsonl`), `${JSON.stringify({ type: "assistant", cwd, sessionId })}\n`);
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "agent-transcripts-"));
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

/** Resolve a single main pane — the one-pane task every older caller had. */
function resolveOne(agentCmd: string, sessionId: string | null, originCwd?: string) {
	return resolveResumableSessionIds(WORKTREE, [{ agentCmd, sessionId, sessionOriginCwd: originCwd, adoptsOrphan: true }], home)[0];
}

/** A main pane followed by extra panes, as resumeTask passes them. */
function claudePanes(...sessionIds: (string | null)[]) {
	return sessionIds.map((sessionId, i) => ({ agentCmd: "claude", sessionId, adoptsOrphan: i === 0 }));
}

describe("resolveResumableSessionIds — one pane", () => {
	it("keeps a stored id that still has a transcript", () => {
		seedTranscript("1160218f-85f5-4a45-8032-ced3af5a532b", 0);

		expect(resolveOne("claude", "1160218f-85f5-4a45-8032-ced3af5a532b")).toEqual({
			sessionId: "1160218f-85f5-4a45-8032-ced3af5a532b",
			substituted: false,
			startFresh: false,
			verified: true,
		});
	});

	it("substitutes the newest transcript when the stored id has none", () => {
		// The real failure: dev3 persisted the live runtime id, but the agent kept
		// appending to the conversation it was resumed from.
		seedTranscript("1160218f-85f5-4a45-8032-ced3af5a532b", 0);
		seedTranscript("aefa0626-853c-49c9-97bf-bd0e88ed89e7", 3600);

		expect(resolveOne("claude", "125a4c8c-b567-4d24-991b-8732e82878c8")).toEqual({
			sessionId: "1160218f-85f5-4a45-8032-ced3af5a532b",
			substituted: true,
			startFresh: false,
			verified: true,
		});
	});

	it("does not let a later local session hijack an id from the origin store", () => {
		const origin = "/Users/dev/code/my-app";
		seedTranscript("local-session", 10);
		seedTranscriptFor(origin, "elsewhere-1");

		expect(resolveOne("claude", "elsewhere-1", origin)).toEqual({ sessionId: "elsewhere-1", substituted: false, startFresh: false, verified: true });
	});
});

describe("resolveResumableSessionIds — several panes (#1950)", () => {
	it("never hands two stale panes the same newest transcript", () => {
		// Healing each pane on its own gave every stale pane "newest", so they
		// reopened one conversation side by side.
		seedTranscript("pane-a", 30);
		seedTranscript("newest", 0);

		const targets = resolveResumableSessionIds(WORKTREE, claudePanes("dead-main", "pane-a", "dead-extra"), home);

		expect(targets.map((t) => t.sessionId)).toEqual(["newest", "pane-a", null]);
		expect(targets[2].startFresh).toBe(true);
	});
});

// A store that exists but cannot be listed looks empty; healing from it moved panes off their conversations.
describe.skipIf(process.getuid?.() === 0)("resolveResumableSessionIds — a history that cannot be read", () => {
	afterEach(() => chmodSync(transcriptDir(), 0o755));

	it("keeps every stored id, reports the dir and the error code, and heals nothing", () => {
		seedTranscript("other-conversation", 10);
		chmodSync(transcriptDir(), 0o000);
		const targets = resolveResumableSessionIds(WORKTREE, claudePanes("stored-main", "stored-extra", null), home);

		expect(targets.map((target) => target.sessionId)).toEqual(["stored-main", "stored-extra", null]);
		for (const target of targets) {
			expect(target).toMatchObject({ substituted: false, startFresh: false, verified: false, unreadable: { dir: transcriptDir(), code: "EACCES" } });
		}
	});
});
