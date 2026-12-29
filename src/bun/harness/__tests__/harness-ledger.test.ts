import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendLedger, harnessSessionId, LEDGER_FILE, lastRunHeld, legacyQuestion, pendingApproval, readLedger, unfinishedRuns, latestRun, type LedgerRecord } from "../ledger";
import { discussionThreads } from "../discussions";
import { questionState } from "../questions";
import { stripForeignReplay } from "../account-replay";
import { versionRefusal } from "../versions";

const at = "2026-12-12T00:00:00.000Z";
const start = (runId: string) => ({ type: "run-start" as const, runId, at, pid: 1, instance: "i" });
const end = (runId: string, piVersion: string) => ({ type: "run-end" as const, runId, at, outcome: "settled" as const, piVersion });

describe("runs.jsonl ledger", () => {
	it("round-trips records and skips a torn last line and unknown junk", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-ledger-"));
		appendLedger(dir, start("a"));
		appendLedger(dir, end("a", "1.7.0"));
		appendFileSync(join(dir, LEDGER_FILE), '42\n{"type":"run-start","runId":"b"');
		expect(readLedger(dir)).toEqual([start("a"), end("a", "1.7.0")]);
	});

	it("starts a fresh line after a torn one, so the next record is not lost with it", () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-ledger-"));
		appendFileSync(join(dir, LEDGER_FILE), '{"type":"run-start","runId":"torn"');
		appendLedger(dir, end("a", "1.7.0"));
		appendLedger(dir, end("b", "1.7.0"));
		expect(readLedger(dir)).toEqual([end("a", "1.7.0"), end("b", "1.7.0")]);
	});

	it("finds turns that started and never ended", () => {
		expect(unfinishedRuns([start("a"), end("a", "1.7.0"), start("b"), start("c"), end("c", "1.7.0")])).toEqual(["b"]);
	});

	it("keeps a parked batch waiting until a turn that reached pi starts after it (H4b-2a)", () => {
		const parked = { calls: [{ toolCallId: "c0", name: "bash", argsHash: "h", gated: true, summary: "bash: ls" }], head: "abc", worktree: "/wt" };
		const waiting = [start("a"), { ...end("a", "1.7.0"), at: "2026-12-12T01:00:00.000Z", parked }];
		expect(pendingApproval(waiting)).toEqual({ ...parked, parkedAt: "2026-12-12T01:00:00.000Z" });
		expect(pendingApproval([...waiting, start("b")])).toBeNull();
		expect(pendingApproval([...waiting, start("b"), { ...end("b", ""), promptSent: false }])).toEqual({ ...parked, parkedAt: "2026-12-12T01:00:00.000Z" });
		expect(pendingApproval([start("a"), end("a", "1.7.0")])).toBeNull();
	});
	it("starts each restarted conversation in its own pi session, and leaves nothing of the old one waiting or held", () => {
		const question = { toolCallId: "call-1", question: "Which one?", options: ["A", "B"] };
		const parked = { calls: [], head: "abc", worktree: "/wt" };
		const restart = (generation: number) => ({ type: "new-conversation" as const, at, generation });
		const asked = [start("a"), { ...end("a", "1.7.0"), question }];
		const stopped = [start("a"), { ...end("a", "1.7.0"), stoppedBy: "user" as const }];
		const waiting = [start("a"), { ...end("a", "1.7.0"), parked }];

		expect(harnessSessionId("t1")).toBe("dev3-t1");
		expect(harnessSessionId("t1", [...asked, restart(1)])).toBe("dev3-t1-1");
		expect(harnessSessionId("t1", [restart(1), start("b"), restart(2), start("c")])).toBe("dev3-t1-2");
		expect(legacyQuestion([...asked, restart(1)])).toBeNull();
		expect(pendingApproval([...waiting, restart(1)])).toBeNull();
		const dir = mkdtempSync(join(tmpdir(), "harness-ledger-"));
		expect(lastRunHeld(stopped, dir)).toBe(true);
		expect(lastRunHeld([...stopped, restart(1)], dir)).toBe(false);
		// What the new conversation itself waits on still counts.
		expect(legacyQuestion([...stopped, restart(1), ...asked])).toMatchObject(question);
	});
});

describe("what a read of the ledger keeps in memory", () => {
	const chat = () => mkdtempSync(join(tmpdir(), "harness-ledger-"));
	const record = (type: string, more: object = {}) => ({ type, at, ...more }) as unknown as LedgerRecord;
	const run = (runId: string, more: object = {}) => ({ ...start(runId), ...more }) as LedgerRecord;
	const over = (runId: string, more: object = {}) => ({ ...end(runId, "1.7.0"), ...more }) as LedgerRecord;
	const opened = (id: string, more: object = {}) => record("topic-opened", { id, runId: "r1", toolCallId: `c-${id}`, ...more });
	const asked = (id: string, topicId: string) => record("question-asked", { id, toolCallId: `c-${id}`, question: `${id}?`, options: [], topicId });
	const answered = (id: string) => record("question-answered", { id, text: "Yes", notice: `n-${id}` });
	const words = (id: string, more: object = {}) => ({ id, text: `About ${id}`, ...more });
	const heard = (id: string, message: string) => record("topic-heard", { id, runId: "r1", toolCallId: `h-${message}`, message, text: `About ${message}` });
	const mark = (type: string, runId: string) => record(type, { runId, state: "partial", point: { entryId: "e", leaf: "l", file: "f", worktree: "w", steers: [] } });

	it("drops the marks of runs that are over, keeps the newest run's", () => {
		const dir = chat();
		const marks = (runId: string) => ["continuation-point", "recovery", "run-pulse", "planned-restart", "restart-resumed"].map((type) => mark(type, runId));
		for (const each of [run("a"), ...marks("a")]) appendLedger(dir, each);
		const first = readLedger(dir);
		expect(first).toEqual([run("a"), ...marks("a")]);
		for (const each of [over("a"), run("b"), ...marks("b"), ...marks("a")]) appendLedger(dir, each);
		const second = readLedger(dir);
		expect(second).toEqual([run("a"), over("a"), run("b"), ...marks("b")]);
		expect(second[0]).toBe(first[0]);
		expect(first).toHaveLength(6);
		appendLedger(dir, run("c"));
		const third = readLedger(dir);
		expect(third).toEqual([run("a"), over("a"), run("b"), run("c")]);
		third.slice(0, 3).forEach((each, index) => expect(each).toBe(second[index]));
		expect(readFileSync(join(dir, LEDGER_FILE), "utf8").match(/"run-pulse"/g)).toHaveLength(3);
	});

	it("notices a file rewritten in place before it grew", () => {
		const dir = chat();
		appendLedger(dir, record("discussion-opened", { id: "d-1", anchor: {}, anchorAt: at, text: "secret words", notice: "n-1" }));
		// Far enough from the end that the bytes a grown file is checked by stay the same.
		for (const runId of ["a", "b", "c", "d"]) appendLedger(dir, run(runId, { instance: "i".repeat(200) }));
		const before = readLedger(dir);
		const path = join(dir, LEDGER_FILE);
		writeFileSync(path, readFileSync(path, "utf8").replace("secret words", "************"));
		appendLedger(dir, record("discussions-erased", { ids: ["d-1"] }));
		const after = readLedger(dir);
		expect(JSON.stringify(after)).not.toContain("secret words");
		expect(after).toHaveLength(6);
		before.forEach((each, index) => expect(after[index]).not.toBe(each));
	});

	const scripts: [string, LedgerRecord[]][] = [
		["an edit", [
			run("r1", { topics: [words("d-1")], said: [words("w-1")] }), mark("run-pulse", "r1"), mark("continuation-point", "r1"), opened("d-2", { text: "News" }), heard("d-2", "w-1"), asked("q-1", "d-2"), over("r1"),
			run("r2", { droppedQuestions: ["q-1"], droppedDiscussions: ["d-2"] }), mark("run-pulse", "r2"), over("r2"),
		]],
		["a refused run and a requeued prompt", [
			run("r1", { inbox: ["i-1"], topics: [words("d-1", { inbox: "i-1" })] }), mark("recovery", "r1"), over("r1", { outcome: "refused" }),
			record("input-requeued", { runId: "r1" }), mark("recovery", "r1"),
			run("r2", { inbox: ["i-1"], topics: [words("d-1", { inbox: "i-1" })] }), over("r2", { promptSent: false }),
			run("r3", { inbox: ["i-1"], topics: [words("d-1", { inbox: "i-1" })] }), mark("run-pulse", "r3"), mark("run-pulse", "r1"), over("r3"),
		]],
		["a merge and an undelivered steer", [
			run("r1", { topics: [words("d-1")] }), opened("d-2", { text: "News" }), asked("q-1", "d-1"),
			record("steer", { runId: "r1", inbox: "s-1", topic: words("d-3") }), mark("run-pulse", "r1"), record("steer", { runId: "r1", inbox: "s-2", said: words("w-2") }), heard("d-2", "w-2"), record("topic-merged", { id: "d-1", into: "d-2" }), answered("q-1"),
			over("r1", { steersUndelivered: ["s-1"] }),
		]],
		["a restart", [
			run("r1", { topics: [words("d-1")] }), mark("planned-restart", "r1"), mark("restart-resumed", "r1"), asked("q-1", "d-1"),
			record("new-conversation", { generation: 1 }), mark("run-pulse", "r1"),
			run("r2", { topics: [words("d-5")] }), mark("planned-restart", "r2"), mark("run-pulse", "r1"), answered("q-1"),
		]],
	];

	// `marked` is a function, new in every result: its answers are compared.
	const plainRun = (records: readonly LedgerRecord[]) => {
		const run = latestRun(records);
		if (!run) return run;
		const { marked, ...rest } = run;
		return { ...rest, states: (["partial", "completed", "cancelled", "shutdown", "blocked", "failed", "waiting", "attempt"] as const).map((state) => marked(state)) };
	};

	it.each(scripts)("gives the same state through the cache as from the raw file, at every record: %s", (_name, script) => {
		const dir = chat();
		for (const each of script) {
			appendLedger(dir, each);
			const cached = readLedger(dir);
			const raw = readFileSync(join(dir, LEDGER_FILE), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as LedgerRecord);
			expect(questionState(cached)).toEqual(questionState(raw));
			expect(discussionThreads(cached)).toEqual(discussionThreads(raw));
			expect(plainRun(cached)).toEqual(plainRun(raw));
		}
	});
});

describe("version refusal", () => {
	it("refuses when a newer pi ended a turn here", () => {
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3, newestLedgerPiVersion: "1.8.0" })).toMatch(
			/pi 1\.8\.0, newer than this dev3's pi 1\.7\.0\. Update dev3 to continue\.$/,
		);
	});

	it("refuses a session header newer than this pi reads", () => {
		expect(versionRefusal({ piVersion: "1.7.0", sessionVersion: 3, sessionHeaderVersion: 4 })).toMatch(/session format 4/);
	});
});

describe("replay across an account switch", () => {

	it("strips signed reasoning and signatures from older replies only, keeping their visible text and tool calls", () => {
		const reply = (timestamp: number) => ({
			role: "assistant", timestamp, provider: "openai", model: "gpt-a",
			content: [
				{ type: "thinking", thinking: "", thinkingSignature: "enc", redacted: true },
				{ type: "text", text: "Done", textSignature: "msg_1" },
				{ type: "toolCall", id: "c1", name: "bash", arguments: {}, thoughtSignature: "sig" },
			],
		});
		const user = { role: "user", timestamp: 1, content: "hi" };
		const [kept, old, recent] = stripForeignReplay([user, reply(10), reply(30)], 20);
		expect(kept).toBe(user);
		expect(old.content).toEqual([{ type: "text", text: "Done" }, { type: "toolCall", id: "c1", name: "bash", arguments: {} }]);
		expect(old).toMatchObject({ provider: "openai", model: "gpt-a", timestamp: 10 });
		expect(recent).toEqual(reply(30));
	});
});
