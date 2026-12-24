import { describe, expect, it } from "vitest";
import type { KnowledgeLevel, ProfileTopic } from "../../../shared/user-profile";
import { type LedgerRecord, runTopics } from "../ledger";
import { levelNote, untoldLevels } from "../level-notes";

const at = "2026-12-24T10:00:00.000Z";
const set = (id: string, topicId: string, level: KnowledgeLevel, more: object = {}) => ({ type: "level-set", at, id, topicId, level, ...more }) as LedgerRecord;
const start = (runId: string, levels?: string[]) => ({ type: "run-start", runId, at, pid: 1, instance: "i", ...(levels ? { levels } : {}) }) as LedgerRecord;
const end = (runId: string, more: object = {}) => ({ type: "run-end", runId, at, outcome: "settled", piVersion: "1.7.0", ...more }) as LedgerRecord;
const steer = (runId: string, inbox: string, levels: string[]) => ({ type: "steer", runId, at, inbox, levels }) as LedgerRecord;
const waiting = (records: LedgerRecord[], resent?: string) => untoldLevels(records, resent).map((each) => each.id);
const topic = (id: string, name: string, level: KnowledgeLevel): ProfileTopic => ({ id, name, level, setBy: "person", levelAt: 1 });

describe("a level changed under an answer", () => {
	it("is told once, the newest change of each topic only", () => {
		const records = [set("1", "be", "expert"), set("2", "sql", "newcomer"), set("3", "be", "newcomer")];
		expect(waiting(records).sort()).toEqual(["2", "3"]);
		expect(waiting([...records, start("r1", ["2", "3"]), end("r1")])).toEqual([]);
	});

	it("is told again when its message never reached the model, or goes again", () => {
		const sent = [set("1", "be", "expert"), start("r1", ["1"])];
		expect(waiting([...sent, end("r1", { promptSent: false })])).toEqual(["1"]);
		expect(waiting([...sent, end("r1", { outcome: "error" })])).toEqual([]);
		expect(waiting([...sent, end("r1", { outcome: "error" })], "r1")).toEqual(["1"]);
		const steered = [set("1", "be", "expert"), start("r1"), steer("r1", "m1", ["1"])];
		expect(waiting(steered)).toEqual([]);
		expect(waiting([...steered, end("r1", { steersUndelivered: ["m1"] })])).toEqual(["1"]);
	});

	it("says nothing of a change undone before the agent heard it, and takes back one it did", () => {
		const undone = set("2", "be", "working", { undo: true });
		expect(waiting([set("1", "be", "expert"), undone])).toEqual([]);
		const heard = [set("1", "be", "expert"), start("r1", ["1"]), end("r1")];
		expect(waiting([...heard, undone])).toEqual(["2"]);
		expect(waiting([...heard, set("3", "be", "newcomer"), undone])).toEqual(["2"]);
		expect(waiting([...heard, undone, start("r2", ["2"]), end("r2"), set("4", "be", "expert"), { ...undone, id: "5" } as LedgerRecord])).toEqual([]);
	});

	it("dies with a restarted conversation: the new one starts from the profile", () => {
		expect(waiting([set("1", "be", "expert"), { type: "new-conversation", at, generation: 1 }])).toEqual([]);
	});

	it("names only the changed topics, from the profile of now, with what to do", () => {
		const records = [set("1", "be", "expert", { written: "working" }), set("2", "sql", "newcomer", { written: "newcomer" }), set("3", "gone", "expert")];
		const topics = [topic("be", "Backend", "expert"), topic("sql", "SQL", "newcomer"), topic("css", "CSS", "working")];
		const note = levelNote(records, topics, { fresh: true });
		expect(note?.told).toEqual(["1", "2"]);
		expect(note?.text).toContain("- Backend: now expert (that answer was written for working). Use terms without defining them");
		expect(note?.text).toContain("- SQL: now newcomer. Start with one or two lines of background");
		expect(note?.text).not.toMatch(/CSS|gone/);
		// Changed again in Settings since: the profile in the prompt already says it.
		expect(levelNote([records[0]], [topic("be", "Backend", "newcomer")], { fresh: true })).toBeUndefined();
		expect(levelNote(records, [])).toBeUndefined();
	});
});

describe("a level the agent recorded during a run", () => {
	const guess = (runId: string, topicId: string, more: object = {}) => ({ type: "level-guess", runId, at, topicId, ...more }) as LedgerRecord;

	it("comes first among the topics of that run's answer, a stopped one's too", () => {
		const records = [start("r1"), guess("r1", "css", { first: true }), guess("r1", "be", { previous: "newcomer" }), end("r1", { topics: [{ id: "sql", level: "expert" }, { id: "be", level: "newcomer" }] }), start("r2"), guess("r2", "git"), end("r2", { outcome: "aborted" }), start("r3"), end("r3")];
		expect(runTopics(records)).toEqual({
			r1: [{ id: "css", guess: { first: true } }, { id: "be", level: "newcomer", guess: { previous: "newcomer" } }, { id: "sql", level: "expert" }],
			r2: [{ id: "git", guess: {} }],
		});
	});
});
