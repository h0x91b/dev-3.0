import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { guardFsPromises, type FsRootGuard } from "./helpers/fs-root-guard";

// Real store discovery runs here: any path outside the fixture fails the test.
const fsGuard = vi.hoisted((): FsRootGuard => ({ roots: null, violations: [] }));
vi.mock("node:fs/promises", async (actual) => guardFsPromises(await actual<Record<string, unknown>>(), fsGuard));
import { resolveCodexResumeHome, selectCodexConversations, type CodexPaneSnapshot, type CodexSelectionInput } from "../codex-resume-home";

const ID = "00000000-0000-4000-8000-0000c0de1083";
const OTHER = "00000000-0000-4000-8000-0000c0de2704";
let home: string;
const account = (id: string) => join(home, ".dev3.0", "agent-accounts", "codex", id);

function rollout(root: string, id = ID, archived = false, headerId = id): string {
	const path = join(root, archived ? "archived_sessions" : "sessions", "2026", "09", "14", `rollout-2026-09-14T12-00-00-${id}.jsonl`);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify({ type: "session_meta", payload: { id: headerId } })}\nThis body must never be parsed.\n`);
	return path;
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "codex-resume-home-"));
	fsGuard.violations = [];
	fsGuard.roots = [home, realpathSync(home)];
});
afterEach(() => {
	fsGuard.roots = null;
	rmSync(home, { recursive: true, force: true });
	expect(fsGuard.violations).toEqual([]);
});

describe("resolveCodexResumeHome", () => {
	it("finds account B by exact session id even when account A is preferred", async () => {
		writeFileSync(rollout(account("a"), OTHER), "An unrelated transcript need not be readable as JSON.\n");
		rollout(account("b"));
		expect(await resolveCodexResumeHome(ID, [account("a")], home)).toBe(realpathSync(account("b")));
	});

	it("rejects a missing exact conversation instead of selecting a newer one", async () => {
		rollout(account("a"), OTHER);
		await expect(resolveCodexResumeHome(ID, [], home)).rejects.toThrow(/not found/i);
	});
});

describe("selectCodexConversations", () => {
	const WT = "/Users/me/.dev3.0/worktrees/proj/5a354452/worktree";
	const THIRD = "00000000-0000-4000-8000-0000c0de3ead";
	const RUN_START = Date.parse("2026-09-12T07:00:00.000Z");
	let clock = RUN_START / 1000 + 3600;

	/** A rollout started `startMin` minutes after the run began, last written after every earlier one. */
	function conversation(root: string, id: string, payload: Record<string, unknown> = {}, startMin = 10): string {
		const path = join(root, "sessions", "2026", "09", "12", `rollout-2026-09-12T10-24-23-${id}.jsonl`);
		mkdirSync(dirname(path), { recursive: true });
		// Real headers carry a large instructions blob after the fields we need.
		const header = { timestamp: "2026-09-12T07:24:44.487Z", type: "session_meta", payload: { session_id: id, id, timestamp: new Date(RUN_START + startMin * 60_000).toISOString(), cwd: WT, source: "cli", thread_source: "user", originator: "codex-tui", ...payload, base_instructions: "x".repeat(20_000) } };
		writeFileSync(path, `${JSON.stringify(header)}\nconversation body\n`);
		clock += 60;
		utimesSync(path, clock, clock);
		return path;
	}
	const touch = (path: string) => { clock += 60; utimesSync(path, clock, clock); };
	const pane = (overrides: Partial<CodexPaneSnapshot> = {}): CodexPaneSnapshot => ({ sessionId: null, live: false, resumeNow: true, ...overrides });
	function select(overrides: Partial<CodexSelectionInput> = {}) {
		return selectCodexConversations({
			intent: "explicit-resume",
			scanWorktree: WT,
			panes: [pane()],
			runBoundary: { lifecycleStartedAt: new Date(RUN_START).toISOString(), worktreeBirthMs: RUN_START, floorAt: null },
			additionalHomes: [],
			home,
			...overrides,
		});
	}
	const picked = async (overrides: Partial<CodexSelectionInput> = {}) => (await select(overrides)).map((s) => (s.kind === "selected" ? s.sessionId : s.kind));

	describe("never another task's conversation (#1847)", () => {
		it("takes this worktree's conversation even when a sibling worktree has a newer one", async () => {
			conversation(join(home, ".codex"), ID);
			conversation(join(home, ".codex"), OTHER, { cwd: "/Users/me/.dev3.0/worktrees/proj/aaaaaaaa/worktree" });
			expect(await picked()).toEqual([ID]);
		});

		it("refuses with none, never --last, when nothing of this worktree exists", async () => {
			conversation(join(home, ".codex"), OTHER, { cwd: "/elsewhere" });
			const [result] = await select();
			expect(result).toMatchObject({ kind: "none" });
		});
	});

	describe("explicit-resume", () => {
		it("refuses when another Codex pane is live, even bound to a newer conversation of its own (F5, no contest)", async () => {
			conversation(account("a"), ID);
			expect(await picked({ panes: [pane(), pane({ live: true, resumeNow: false })] })).toEqual(["ambiguous", "not-requested"]);
			conversation(account("a"), THIRD);
			const live = { sessionId: THIRD, resumeNow: false };
			expect(await picked({ panes: [pane(), pane({ ...live, live: true })] })).toEqual(["ambiguous", "not-requested"]);
			expect(await picked({ panes: [pane(), pane({ ...live, live: false })] })).toEqual([ID, "not-requested"]);
		});
	});

	describe("run boundary", () => {
		const boundary = (lifecycleStartedAt: string | null, worktreeBirthMs: number | null, floorAt: string | null = null) => ({ lifecycleStartedAt, worktreeBirthMs, floorAt });
		const minutes = (m: number) => RUN_START + m * 60_000;

		it("rejects a discarded run's conversation after a reset, even written again: the start decides, not the mtime", async () => {
			const old = conversation(account("a"), ID, {}, -120);
			const afterReset = boundary(new Date(minutes(0)).toISOString(), minutes(0));
			expect(await picked({ runBoundary: afterReset })).toEqual(["none"]);
			touch(old);
			expect(await picked({ runBoundary: afterReset })).toEqual(["none"]);
		});
	});
});

