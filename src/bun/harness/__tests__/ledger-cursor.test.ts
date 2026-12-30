import { describe, expect, it } from "vitest";
import { type DiscussionLive, discussionNotices, discussionThreads, shownDiscussions, withoutUnheardWords, writtenInChat } from "../discussions";
import { currentConversation, type LedgerRecord } from "../ledger";
import { ledgerCursor, requireFullFold } from "../ledger-cursor";
import { questionState } from "../questions";

function seeded(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
	};
}

const stamped = (record: object, index: number) => ({ ...record, at: new Date(Date.UTC(2026, 11, 25) + index * 1_000).toISOString() }) as LedgerRecord;
/** Who has a task's question before the user does. */
const holder = { projectId: "p1", taskId: "t1", seq: 3, title: "Coordinator", until: "2027-01-01T00:00:00.000Z" };

/** A ledger that grows as a conversation does: references mostly name what is there, runs mostly the newest one. */
function ledger(seed: number, length: number): LedgerRecord[] {
	const random = seeded(seed);
	const chance = (odds: number) => random() < odds;
	const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
	const maybe = (odds: number, fields: object) => (chance(odds) ? fields : {});
	const records: LedgerRecord[] = [];
	const runs: string[] = [];
	const questions = ["q-none"];
	const topics = ["d-none"];
	const notices = ["n-none"];
	const steers = ["in-none"];
	const said: { id: string; messageId: string }[] = [{ id: "d-none", messageId: "n-none" }];
	const chat = ["w-none"];
	const event = () => ({ projectId: "p1", taskId: "t1", id: pick(["e1", "e2"]), version: "1" });
	let made = 0;
	const fresh = (list: string[], prefix: string) => {
		list.push(`${prefix}-${++made}`);
		return list[list.length - 1];
	};
	const run = () => (chance(0.9) ? runs[runs.length - 1] : pick(runs));
	const topic = () => pick(topics);
	const next = () => maybe(0.4, { next: pick(["user", "agent", "none"]) });
	const words = () => pick(["yes please", "no thanks", "ship it"]);
	// One record of an old dev3 turns the cursor off for its conversation, so only a few seeds hold any.
	const legacy = seed % 8 === 0;
	const older = () => ({ toolCallId: pick(questions), question: "Older?", options: ["Yes"] });
	/** A message whose words are another's, or came in pieces. */
	const wording = () => ({ ...maybe(0.15, { quoted: true }), ...maybe(0.2, { pieces: [words(), words()] }) });
	const say = (id: string, messageId: string) => said.push({ id, messageId });
	const some = <T>(odds: number, make: () => T) => (chance(odds) ? [make()] : []);
	const start = () => {
		const taken = [...(chance(0.5) ? [pick(notices)] : []), ...some(0.2, () => fresh(steers, "in"))];
		const heard = some(0.5, () => ({ id: chance(0.8) ? fresh(chat, "w") : pick(chat), text: words(), ...wording(), ...maybe(0.3, { inbox: pick(steers) }) }));
		const opened = some(0.5, () => {
			const id = chance(0.7) ? fresh(topics, "d") : topic();
			say(id, `chat:${id}`);
			return { id, text: words(), ...wording(), ...maybe(0.3, { inbox: pick(steers) }) };
		});
		return {
			type: "run-start", runId: fresh(runs, "r"), pid: 1, instance: "i", inbox: taken, topics: opened, said: heard,
			...maybe(0.2, { told: [pick(notices)] }),
			...maybe(0.3, { checkpoint: { inputHash: "h", binding: "b", origin: pick(["o1", "o2", "o3"]) } }),
			...maybe(0.15, { longRetry: { attempt: 1, origin: pick(["o1", "o2"]) } }),
			...maybe(0.04, { droppedDiscussions: [topic()] }),
			...maybe(0.04, { droppedQuestions: [pick(questions)] }),
			...(legacy ? maybe(0.15, pick([{ question: older() }, { dismissalTold: pick(questions) }])) : {}),
		};
	};
	const end = () => ({
		type: "run-end", runId: run(), piVersion: "1.7.0", outcome: "settled",
		...pick([{}, {}, { outcome: "error", error: "boom" }, { outcome: "refused" }, { outcome: "error", promptSent: false }, { steersUndelivered: [pick(steers)] }, { parked: { calls: [], head: null, worktree: "/w" } }, { outcome: "aborted", stoppedBy: "user" }]),
		...(legacy ? maybe(0.2, pick([{ question: older() }, { questionWithdrawn: { toolCallId: pick(questions), reason: "moot" } }])) : {}),
	});
	const message = () => {
		const id = topic();
		const notice = fresh(notices, "n");
		say(id, notice);
		return { type: "discussion-message", id, text: words(), notice };
	};
	const makers: (() => object)[] = [
		start, start, start, end, end, end, message, message,
		() => ({ type: "steer", runId: run(), inbox: fresh(steers, "in"), ...maybe(0.7, { topic: { id: chance(0.5) ? fresh(topics, "d") : topic(), text: words(), ...wording() } }), ...maybe(0.5, { said: { id: fresh(chat, "w"), text: words(), ...wording() } }) }),
		() => ({ type: "steers-returned", runId: run(), inbox: [pick(steers)] }),
		() => ({ type: "input-requeued", runId: run() }),
		() => ({ type: "question-asked", runId: run(), id: chance(0.9) ? fresh(questions, "q") : pick(questions), toolCallId: `c-${made}`, question: "Open the PR?", options: ["Yes"], ...maybe(0.6, { topicId: topic() }), ...maybe(0.3, { deadline: "2027-01-01T00:00:00.000Z" }), ...maybe(0.4, { coordinator: holder }) }),
		() => ({ type: "question-fronted", id: pick(questions), asked: pick(questions) }),
		() => ({ type: "question-passed", id: pick(questions), why: pick(["late", "gone", "returned"]) }),
		() => ({ type: "answer-handed-over", id: pick(questions) }),
		() => ({ type: "question-answered", id: pick(questions), text: words(), notice: fresh(notices, "n"), ...maybe(0.2, { fromChat: true }), ...maybe(0.3, { quotedFrom: chance(0.5) ? pick(said).messageId : pick(chat) }), ...maybe(0.2, { option: 0 }), ...pick([{}, {}, { held: true }, { beside: [words()] }]) }),
		() => ({ type: "question-closed", id: pick(questions), by: pick(["user", "agent"]), ...maybe(0.7, { notice: fresh(notices, "n") }) }),
		() => ({ type: "question-timeout", id: pick(questions), notice: fresh(notices, "n") }),
		() => ({ type: "question-notice", id: pick(questions), notice: fresh(notices, "n") }),
		() => ({ type: "question-told", notice: pick(notices) }),
		() => ({ type: "question-wait-over", id: pick(questions) }),
		...(legacy ? [() => ({ type: "question-dismissed", toolCallId: pick(questions), question: "Older?" })] : []),
		() => ({ type: "topic-opened", id: chance(0.8) ? fresh(topics, "d") : topic(), runId: run(), toolCallId: `c-${++made}`, ...maybe(0.5, { title: "Build" }), ...maybe(0.6, { text: words() }), ...next() }),
		() => ({ type: "topic-said", ids: [topic(), ...some(0.3, topic)], runId: run(), text: words(), messageId: `said-${++made}` }),
		() => ({ type: "topic-post", id: topic(), runId: run(), toolCallId: `c-${++made}`, text: words(), ...next() }),
		() => ({ type: "topic-next", id: topic(), runId: run(), next: pick(["user", "agent", "none"]) }),
		() => ({ type: "topic-named", id: topic(), ...maybe(0.7, { title: words() }), ...maybe(0.4, { taskSeq: 7 }) }),
		() => ({ type: "topic-merged", id: topic(), into: topic() }),
		() => ({ type: "topic-heard", id: topic(), runId: run(), toolCallId: chance(0.5) ? `c-${made}` : `c-${++made}`, message: pick(chat), text: words(), ...next() }),
		() => ({ type: "topic-action", id: topic(), runId: run(), toolCallId: `c-${++made}`, reason: "It waits", where: "A terminal", todo: "Answer", ...maybe(0.5, { event: event() }) }),
		() => {
			const id = fresh(topics, "d");
			const notice = fresh(notices, "n");
			say(id, notice);
			return { type: "discussion-opened", id, anchor: { entryId: "a1", quote: "this", before: "", after: "", nth: 0 }, anchorAt: "2026-12-25T00:00:00.000Z", text: words(), notice };
		},
		() => ({ type: "discussion-notice", ...pick(said), notice: fresh(notices, "n") }),
		() => {
			const { id, messageId } = pick(said);
			return { type: "discussion-replied", id, runId: run(), toolCallId: `c-${++made}`, text: words(), answers: [messageId], ...next() };
		},
		() => ({ type: "discussion-read", id: topic(), to: new Date(Date.UTC(2026, 11, 25) + Math.floor(random() * length) * 1_000).toISOString() }),
		() => ({ type: "discussion-resolved", id: topic(), ...pick([{ resolved: true }, { resolved: true, by: "agent" }, { resolved: true, by: "dev3", event: event() }, { resolved: false }, { resolved: false, undo: true }, { resolved: false, forQuestion: pick(questions) }]) }),
		() => (chance(0.2) ? { type: "discussion-removed", id: topic() } : chance(0.1) ? { type: "new-conversation", generation: ++made } : message()),
	];
	for (let index = 0; index < length; index++) {
		const record = index ? pick(makers)() : start();
		records.push(stamped(record, index));
	}
	return records;
}

/** New record objects, folded from the start: what every incremental read must equal. */
function replayed(records: readonly LedgerRecord[]): readonly LedgerRecord[] {
	const copy = structuredClone(records);
	requireFullFold(currentConversation(copy));
	return copy;
}

function read(records: readonly LedgerRecord[], lives: readonly DiscussionLive[]) {
	return { questions: questionState(records), threads: discussionThreads(records), notices: discussionNotices(records), chat: writtenInChat(records), shown: lives.map((live) => shownDiscussions(records, live, true)) };
}

const runStart = (runId: string) => ({ type: "run-start", runId, pid: 1, instance: "i" });
const asked = (id: string, more: object = {}) => ({ type: "question-asked", id, toolCallId: id, question: "Open the PR?", options: ["Yes"], ...more });

/** What random seeds do not surely hold. */
const cases: object[][] = [
	// A question an old dev3 left on a run that a later one followed: nothing before the newest run is kept.
	[runStart("r1"), { type: "run-end", runId: "r1", outcome: "settled", piVersion: "1.7.0", question: { toolCallId: "c-1", question: "Older?", options: [] } }, runStart("r2")],
	// An older run's steer goes back to the queue: its topic was never opened.
	[runStart("r1"), { type: "steer", runId: "r1", inbox: "in-1", topic: { id: "d-1", text: "ship it" } }, runStart("r2"), { type: "steers-returned", runId: "r1", inbox: ["in-1"] }],
	// An old dev3's dismissal of a question that has a record of its own: that record still wins.
	[runStart("r1"), asked("c-1"), runStart("r2"), { type: "question-dismissed", toolCallId: "c-1", question: "Open the PR?" }],
	// The coordinator's questions move in a later run: the state kept from before it stays as it was.
	[runStart("r1"), asked("q-1", { coordinator: holder }), asked("q-2", { coordinator: holder }), runStart("r2"), { type: "question-fronted", id: "q-1", asked: "q-3" }, { type: "question-passed", id: "q-2", why: "late" }],
];
const fixed = cases.map((records) => records.map(stamped));

describe("folding a ledger from the state before its newest run", () => {
	it("reads as a full replay does as the ledger grows, and leaves earlier results and states alone", () => {
		const ledgers = [...fixed, ...Array.from({ length: 40 }, (_, index) => ledger(index + 1, 60))];
		for (const [index, all] of ledgers.entries()) {
			const seed = index - fixed.length + 1;
			// Some are read only now and then, so that several runs start between two reads.
			const stride = seed > 0 && seed % 4 === 1 ? 12 : 1;
			let earlier: { result: unknown; copy: unknown; lives: DiscussionLive[] } | null = null;
			for (let step = stride; step <= all.length; step += stride) {
				const records = all.slice(0, step);
				const where = `seed ${seed} step ${step}`;
				let runId: string | null = null;
				let notice = "";
				for (const record of records) {
					if (record.type === "run-start") runId = record.runId;
					if (record.type === "discussion-message") notice = record.notice;
				}
				const lives = [{ runId: null, pending: new Set<string>() }, { runId, pending: new Set<string>() }, { runId, pending: new Set([notice]) }];
				const result = read(records, lives);
				expect(result, `${where}: differs from a full replay`).toEqual(read(replayed(records), lives));
				if (earlier) expect(earlier.result, `${where}: changed the result before it`).toEqual(earlier.copy);
				const copy = structuredClone(result);
				const steered = records.flatMap((record) => (record.type === "steer" && (record.topic || record.said) ? [record.inbox] : []));
				const unheard = (inbox: string) => inbox === steered[step % steered.length];
				const hidden = read(withoutUnheardWords([...records], unheard), lives);
				expect(hidden, `${where}: differs with a steer hidden`).toEqual(read(replayed(withoutUnheardWords(records, unheard)), lives));
				// A new array of the step before reads from the kept state, which the reads above must have left alone.
				if (earlier) expect(read(all.slice(0, step - stride), earlier.lives), `${where}: changed the kept state`).toEqual(earlier.copy);
				earlier = { result, copy, lives };
			}
		}
	}, 60_000);

	it("folds only what is new, until a late end of an older run", () => {
		const folded: [kept: boolean, records: number][] = [];
		const cursor = ledgerCursor<true>((base, records) => {
			folded.push([base !== null, records.length]);
			return true;
		});
		const record = (type: "run-start" | "run-pulse" | "run-end", runId: string) => ({ type, runId }) as LedgerRecord;
		const records = [record("run-start", "r1"), record("run-pulse", "r1"), record("run-start", "r2")];
		const grow = (...added: LedgerRecord[]) => {
			records.push(...added);
			folded.length = 0;
			cursor([...records]);
			return folded;
		};
		grow();
		expect(grow(record("run-pulse", "r2"))).toEqual([[true, 2]]);
		expect(grow(record("run-end", "r2"), record("run-start", "r3"))).toEqual([[true, 3], [true, 1]]);
		expect(grow(record("run-end", "r1"))).toEqual([[false, 7]]);
	});
});
