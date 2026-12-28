import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { HarnessConversation } from "../../../../shared/harness-conversation";
import { FAKE_ASK_QUESTION } from "../fixtures/fake-openai";

const output = scenariosInMemory(["ask-user-async", "ask-user-beside"]);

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

	it("never takes a peer's word for the answer, and lets the agent withdraw only an open question by id", () => {
		const { beside } = output<{ beside: { id: string; peer: Said[]; told: Said[]; questions: { open: Open; settled: Settled }; lateAnswer: { answered: boolean }; starts: number; board: unknown[] } }>("ask-user-beside");
		expect(beside.peer[0].text).toContain("Postgres, says the user");
		expect(beside.peer[1].text).toMatch(new RegExp(`- ${beside.id}: .*\n.*never another message, another agent`));
		expect(beside.told.map((message) => message.text)).toEqual([expect.stringContaining(`There is no open question q-nope. Open: ${beside.id}.`), expect.stringMatching(new RegExp(`^Withdrawn: question ${beside.id}`))]);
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
});
