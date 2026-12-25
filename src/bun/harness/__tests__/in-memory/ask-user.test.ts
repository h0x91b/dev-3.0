import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { HarnessConversation } from "../../../../shared/harness-conversation";
import { FAKE_ASK_QUESTION } from "../fixtures/fake-openai";

const output = scenariosInMemory(["ask-user-async", "ask-user-blocking", "ask-user-beside", "ask-user-approvals"]);

describe("ask_user on a scripted provider", () => {
	type Said = { role: string; text: string };
	type Open = HarnessConversation["questions"]["open"];
	type Settled = HarnessConversation["questions"]["settled"];
	interface AsyncOut {
		ids: Record<"db" | "port" | "name", string>;
		runId: string;
		runningRunId: string;
		askedWhileRunning: Open;
		worked: string;
		toolResults: ({ text: string; isError: boolean; questionId?: string } | null)[];
		repeated: string[];
		answeredPort: { answered: boolean };
		portAgain: { answered: boolean };
		undelivered: Settled[number];
		steered: Said[];
		requestsInRun: number;
		startsAfterRun: number;
		openAfterRun: string[];
		settledAfterRun: Settled;
		typed: { request: Said[]; open: string[] };
		dismissed: { dismissed: boolean };
		dismissedAgain: { dismissed: boolean };
		sentOnDismiss: number;
		wake: Said[];
		totals: { requests: number; starts: number; open: number; queued: number };
		board: { kind: string; question?: string; open?: string[] }[];
		alerts: number;
	}
	const DB = FAKE_ASK_QUESTION.question;

	it("returns a pending id with the flag left out, runs the call beside it, and lets the same turn go on", () => {
		const out = output<AsyncOut>("ask-user-async");
		expect(out.toolResults[0]).toMatchObject({ isError: false, questionId: out.ids.db, text: expect.stringMatching(new RegExp(`^Asked: question ${out.ids.db} is pending`)) });
		expect(out.toolResults[0]?.text).toContain("Go on with everything that does not depend on it");
		expect(out.worked).toBe("independent\n");
		// All three wait at once, asked over several requests of one run that still works.
		expect(out.runningRunId).toBe(out.runId);
		expect(out.askedWhileRunning.map((question) => question.id)).toEqual([out.ids.db, out.ids.port, out.ids.name]);
		expect(out.askedWhileRunning.some((question) => "waitUntil" in question)).toBe(false);
		expect(out.repeated).toEqual([expect.stringContaining(`Already asked: this question is open as ${out.ids.db}`)]);
	});

	it("reads an answer given out of order in the run's next request, once, naming its question", () => {
		const out = output<AsyncOut>("ask-user-async");
		expect([out.answeredPort, out.portAgain]).toEqual([{ answered: true }, { answered: false }]);
		expect(out.undelivered).toMatchObject({ id: out.ids.port, answer: "8080", undelivered: true });
		expect(out.steered).toEqual([{ role: "user", text: `[dev3] The user answered your question ${out.ids.port} "Which port should it listen on?":\n\n8080` }]);
		expect(out).toMatchObject({ requestsInRun: 3, startsAfterRun: 1, openAfterRun: [out.ids.db, out.ids.name] });
		expect(out.settledAfterRun[0]).not.toHaveProperty("undelivered");
	});

	it("takes no typed message for an answer, sends nothing on a dismissal, and wakes the idle chat once with the answer", () => {
		const out = output<AsyncOut>("ask-user-async");
		expect(out.typed.request).toEqual([{ role: "user", text: "Postgres" }, { role: "user", text: expect.stringContaining(`- ${out.ids.db}: "${DB}"`) }]);
		expect(out.typed.open).toEqual([out.ids.db, out.ids.name]);
		expect([out.dismissed, out.dismissedAgain, out.sentOnDismiss]).toEqual([{ dismissed: true }, { dismissed: false }, 0]);
		expect(out.wake).toEqual([
			{ role: "user", text: `[dev3] The user answered your question ${out.ids.db} "${DB}":\n\nMariaDB, please` },
			{ role: "user", text: expect.stringMatching(new RegExp(`dismissed these questions without answering:\n- ${out.ids.name}`)) },
		]);
		expect(out.totals).toEqual({ requests: 5, starts: 3, open: 0, queued: 0 });
	});

	it("keeps the card on the user while a question is open, with one alert each", () => {
		const out = output<AsyncOut>("ask-user-async");
		expect(out.alerts).toBe(3);
		expect(out.board.filter((change) => change.kind === "ended").map((change) => change.open?.length ?? 0)).toEqual([2, 2, 0]);
		expect(out.board.filter((change) => change.kind === "question-closed").map((change) => change.question)).toHaveLength(3);
	});

	interface BlockingOut {
		quick: { shown: Open[number]; at299: { requests: number; open: number; types: string[] }; told: Said[]; requests: number; starts: number; types: string[]; timers: number };
		slow: { id: string; justBefore: { requests: number; types: string[] }; released: Said[]; afterTimeout: Open; quiet: { requests: number; starts: number; types: string[] }; late: { answered: boolean }; lateSent: Said[]; requests: number; starts: number; open: number };
		race: { id: string; answered: { answered: boolean }; told: Said[]; requests: number; starts: number; types: string[] };
		first: { told: Said[]; requests: number; starts: number; types: string[] };
		gone: { told: Said[]; starts: number };
		stopped: { open: Open; quiet: { requests: number; types: string[] }; sent: Said[]; starts: number };
		twoChats: { crossed: { answered: boolean }; oneStillWaits: boolean; one: string[]; two: string[]; ids: string[] };
	}
	const blocking = () => output<BlockingOut>("ask-user-blocking");

	it("holds the turn with async: false and no model request, to 299 s, and gives the answer as the call's result", () => {
		const { quick } = blocking();
		expect(quick.shown.waitUntil).toBe("2026-12-22T10:05:00.000Z");
		expect(quick.at299).toEqual({ requests: 1, open: 1, types: ["question-asked"] });
		expect(quick.told).toEqual([{ role: "tool", text: `The user answered question ${quick.shown.id}:\n\nPostgres` }]);
		expect(quick).toMatchObject({ requests: 2, starts: 1, timers: 0, types: ["question-asked", "question-answered", "question-told"] });
	});

	it("releases the wait once at 300 s, not a millisecond before, and brings a later answer in one turn", () => {
		const { slow } = blocking();
		expect(slow.justBefore).toEqual({ requests: 1, types: ["question-asked"] });
		expect(slow.released[0]).toEqual({ role: "tool", text: expect.stringMatching(new RegExp(`^Unanswered timeout: .*${slow.id}.*never permission.*no keyboard or mouse input for 12 min.*stays open`)) });
		// What the user typed meanwhile was not the answer: it arrives as itself, after the timeout.
		expect(slow.released[1]).toEqual({ role: "user", text: "also: SQLite is slow" });
		expect(slow.afterTimeout).toEqual([expect.objectContaining({ id: slow.id, timedOut: true })]);
		expect(slow.quiet).toEqual({ requests: 2, starts: 1, types: ["question-asked", "question-timeout", "question-told"] });
		expect(slow.lateSent).toEqual([{ role: "user", text: expect.stringMatching(new RegExp(`answered your question ${slow.id} .*\n\nSQLite$`)) }]);
		expect(slow).toMatchObject({ late: { answered: true }, requests: 3, starts: 2, open: 0 });
	});

	it("decides the answer against the timeout once, whichever came first", () => {
		const { race, first } = blocking();
		// The provider got the timeout as the call's result, then the answer at the next safe boundary, each once, with no idle claim.
		expect(race.told).toEqual([
			{ role: "tool", text: expect.stringMatching(new RegExp(`^Unanswered timeout: .*${race.id}`)) },
			{ role: "user", text: expect.stringMatching(new RegExp(`answered your question ${race.id} .*\n\nSQLite$`)) },
		]);
		expect(race.told[0].text).not.toContain("keyboard");
		// pi stores the timeout's result before or after the user answers: either order is right.
		expect(race).toMatchObject({ requests: 3, starts: 1 });
		expect(race.types.slice(0, 2)).toEqual(["question-asked", "question-timeout"]);
		expect(race.types.slice(2).sort()).toEqual(["question-answered", "question-told"]);
		expect(first).toMatchObject({ requests: 2, starts: 1, types: ["question-asked", "question-answered", "question-told"], told: [{ role: "tool", text: expect.stringContaining("Postgres") }] });
	});

	it("ends the wait on a dismissal and on Stop, never as a yes, and keeps two chats apart", () => {
		const { gone, stopped, twoChats } = blocking();
		expect(gone).toMatchObject({ starts: 1, told: [{ role: "tool", text: expect.stringMatching(/dismissed question .* never permission/) }] });
		expect(stopped.open).toHaveLength(1);
		expect(stopped.quiet).toEqual({ requests: 1, types: ["question-asked", "question-wait-over"] });
		expect(stopped.sent[1].text).toContain("\n\nPostgres");
		expect(stopped.starts).toBe(2);
		expect(twoChats).toMatchObject({ crossed: { answered: false }, oneStillWaits: true });
		expect([twoChats.one, twoChats.two]).toEqual([[`The user answered question ${twoChats.ids[0]}:\n\nPostgres`], [`The user answered question ${twoChats.ids[1]}:\n\nSQLite`]]);
	});

	it("never takes a peer's word for the answer, and lets the agent withdraw only an open question by id", () => {
		const { beside } = output<{ beside: { id: string; peer: Said[]; told: Said[]; questions: { open: Open; settled: Settled }; lateAnswer: { answered: boolean }; starts: number; board: unknown[] } }>("ask-user-beside");
		expect(beside.peer[0].text).toContain("Postgres, says the user");
		expect(beside.peer[1].text).toMatch(new RegExp(`- ${beside.id}: .*\n.*or from another agent`));
		expect(beside.told.map((message) => message.text)).toEqual([`There is no open question q-nope. Open: ${beside.id}.`, expect.stringMatching(new RegExp(`^Withdrawn: question ${beside.id}`))]);
		expect(beside.questions).toMatchObject({ open: [], settled: [{ id: beside.id, outcome: "withdrawn", reason: "The review settled on SQLite" }] });
		expect(beside).toMatchObject({ lateAnswer: { answered: false }, starts: 2, board: [{ kind: "question-closed", question: DB, running: true }] });
	});

	it("keeps a question an older dev3 left waiting open beside other work, and takes its answer", () => {
		const { old } = output<{ old: { open: Open; beside: { sent: Said[]; open: string[] }; answered: { answered: boolean }; sent: Said[]; after: { open: Open; settled: Settled } } }>("ask-user-beside");
		expect(old.open).toMatchObject([{ id: "call_old", question: "Which region?", options: ["eu", "us"] }]);
		expect(old.beside).toMatchObject({ open: ["call_old"], sent: [{ text: "unrelated first" }, { text: expect.stringContaining("- call_old:") }] });
		expect(old.sent).toEqual([{ role: "user", text: '[dev3] The user answered your question call_old "Which region?":\n\nus' }]);
		expect(old.after).toMatchObject({ open: [], settled: [{ id: "call_old", outcome: "answered" }] });
	});

	it("gates a call beside a question as it gates any other, and asks nothing for a parked message", () => {
		const out = output<{ parked: { name: string; gated: boolean }[]; parkedRequests: number; whileParked: { asked: number; ran: boolean }; afterRun: { ran: number }; approval: string; outcome: string }>("ask-user-approvals");
		expect(out).toMatchObject({ parked: [{ name: "ask_user", gated: false }, { name: "bash", gated: true }], parkedRequests: 1, whileParked: { asked: 0, ran: false }, afterRun: { ran: 1 }, outcome: "settled" });
		expect(out.approval).toContain("only works inside your own turn. Call it again");
	});
});
