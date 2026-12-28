import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["rules-on-time"]);

describe("rules that arrive when they matter", () => {
	type Step = { ran: string[]; answers: string[]; request: string[] };
	type Name = "mentioned" | "opened" | "openedAgain" | "held" | "rerun" | "finish" | "finishAgain" | "known" | "other" | "start" | "startAgain" | "noted";
	const steps = () => output<Record<Name, Step>>("rules-on-time");
	const MERGE = "Merging needs the user's or a coordinator's explicit word";
	const GATE = "Preservation gate (mandatory)";

	it("runs no merge and no completion request before the agent has read its rules, then lets the rerun through once and for all", () => {
		const { mentioned, held, rerun, finish, finishAgain } = steps();
		expect(mentioned.ran).toEqual(["gh pr view 5"]);
		expect(held.ran).toEqual([]);
		for (const answer of held.answers) expect(answer).toContain(MERGE);
		expect(rerun.ran).toEqual(["gh pr merge 5 --squash"]);
		expect(finish.ran).toEqual([]);
		expect(finish.answers[0]).toContain(GATE);
		expect(finishAgain.ran).toEqual(["dev3 task move --status completed"]);
	});

	it("after a cleanup took the rules, a pull request the agent read them for merges at once, another one is held", () => {
		const { known, other } = steps();
		expect(known.ran).toEqual(["gh pr merge 5 --squash"]);
		expect(known.answers[0]).toContain(MERGE);
		expect(other.ran).toEqual([]);
		expect(other.answers[0]).toContain(MERGE);
	});

	it("holds the first command for another task once, and says once that the task still has no title", () => {
		const { start, startAgain, noted } = steps();
		expect(start.ran).toEqual([]);
		expect(start.answers[0]).toContain("never launch one yourself");
		expect(startAgain.ran).toEqual(["dev3 task create --title x --run"]);
		expect(noted.answers[0]).toContain("A task keeps its 50 most recent notes");
		expect(Object.values(steps()).flatMap((step) => step.answers).filter((answer) => answer.includes("Not set yet for this task"))).toEqual([expect.stringContaining("the title, the overview")]);
	});

	it("adds the pull request rules to the first result only, and each request extends the one before", () => {
		const { mentioned, opened, openedAgain, held, rerun, finish, finishAgain } = steps();
		expect(opened.answers[0]).toContain("Never poll gh");
		expect(openedAgain.answers[0]).not.toContain("Never poll gh");
		const order = [mentioned, opened, openedAgain, held, rerun, finish, finishAgain].map((step) => step.request);
		order.slice(1).forEach((now, i) => expect(now.slice(0, order[i].length)).toEqual(order[i]));
	});
});
