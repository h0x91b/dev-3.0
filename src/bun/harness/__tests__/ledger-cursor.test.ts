import { describe, expect, it } from "vitest";
import { type DiscussionLive, discussionNotices, discussionThreads, shownDiscussions, withoutSteerTopics } from "../discussions";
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
		const opened = some(0.5, () => {
			const id = chance(0.7) ? fresh(topics, "d") : topic();
			say(id, `chat:${id}`);
			return { id, text: words(), ...wording(), ...maybe(0.3, { inbox: pick(steers) }) };
		});
		return {
			type: "run-start", runId: fresh(runs, "r"), pid: 1, instance: "i", inbox: taken, topics: opened,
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
		() => ({ type: "steer", runId: run(), inbox: fresh(steers, "in"), ...maybe(0.7, { topic: { id: chance(0.5) ? fresh(topics, "d") : topic(), text: words(), ...wording() } }) }),
		() => ({ type: "steers-returned", runId: run(), inbox: [pick(steers)] }),
		() => ({ type: "input-requeued", runId: run() }),
		() => ({ type: "question-asked", runId: run(), id: chance(0.9) ? fresh(questions, "q") : pick(questions), toolCallId: `c-${made}`, question: "Open the PR?", options: ["Yes"], ...maybe(0.6, { topicId: topic() }), ...maybe(0.3, { deadline: "2027-01-01T00:00:00.000Z" }) }),
		() => ({ type: "question-answered", id: pick(questions), text: words(), notice: fresh(notices, "n"), ...maybe(0.2, { fromChat: true }), ...maybe(0.3, { quotedFrom: pick(said).messageId }) }),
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
		() => ({ type: "discussion-resolved", id: topic(), resolved: chance(0.7), ...maybe(0.3, { by: "agent" }) }),
		() => (chance(0.2) ? { type: "discussion-removed", id: topic() } : chance(0.1) ? { type: "new-conversation", generation: ++made } : message()),
	];
	for (let index = 0; index < length; index++) {
		const record = index ? pick(makers)() : start();
		records.push({ ...record, at: new Date(Date.UTC(2026, 11, 25) + index * 1_000).toISOString() } as LedgerRecord);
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
	return { questions: questionState(records), threads: discussionThreads(records), notices: discussionNotices(records), shown: lives.map((live) => shownDiscussions(records, live, true)) };
}

/** A question an old dev3 left on a run that a later one followed: random seeds do not surely hold this. */
const oldQuestion = [
	{ type: "run-start", runId: "r1", at: "2026-12-25T00:00:00.000Z", pid: 1, instance: "i" },
	{ type: "run-end", runId: "r1", at: "2026-12-25T00:00:01.000Z", outcome: "settled", piVersion: "1.7.0", question: { toolCallId: "c-1", question: "Older?", options: [] } },
	{ type: "run-start", runId: "r2", at: "2026-12-25T00:00:02.000Z", pid: 1, instance: "i" },
] as LedgerRecord[];

describe("folding a ledger from the state before its newest run", () => {
	it("reads as a full replay does as the ledger grows, and leaves earlier results alone", () => {
		const ledgers = [oldQuestion, ...Array.from({ length: 40 }, (_, index) => ledger(index + 1, 60))];
		for (const [seed, all] of ledgers.entries()) {
			// Some are read only now and then, so that several runs start between two reads.
			const stride = seed % 4 === 1 ? 12 : 1;
			let earlier: { result: unknown; copy: unknown } | null = null;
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
				earlier = { result, copy: structuredClone(result) };
				const steered = records.flatMap((record) => (record.type === "steer" && record.topic ? [record.inbox] : []));
				const unheard = (inbox: string) => inbox === steered[step % steered.length];
				const hidden = read(withoutSteerTopics([...records], unheard), lives);
				expect(hidden, `${where}: differs with a steer hidden`).toEqual(read(replayed(withoutSteerTopics(records, unheard)), lives));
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
