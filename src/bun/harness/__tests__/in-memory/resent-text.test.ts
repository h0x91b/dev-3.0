import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["resent-text"]);

describe("dev3's own text in a long chat", () => {
	type Turn = "noted" | "quiet" | "changed" | "restarted" | "compacted" | "after";
	const turns = () => output<Record<Turn, string[]>>("resent-text");
	const notes = (request: string[]) => request.filter((message) => message.includes("Your questions the user has not answered yet")).length;

	it("sends an edited rule alone, and each request extends the one before, a restart included", () => {
		const { noted, quiet, changed, restarted } = turns();
		// The last message is the fresh meter line, which stays where it is.
		for (const [before, now] of [[noted, quiet], [quiet, changed], [changed, restarted]]) expect(now.slice(0, before.length)).toEqual(before);
		const update = changed.slice(quiet.length).filter((message) => message.includes("Updated system prompt section"));
		expect(update).toHaveLength(1);
		expect(update[0]).toContain("gamma-new");
		expect(update[0]).not.toMatch(/alpha|beta|delta|Task Lifecycle Protocol/);
	});

	it("says an open question once, and all of it again after a compaction: the newest rules whole, the old one gone", () => {
		const { noted, quiet, changed, restarted, compacted, after } = turns();
		expect([noted, quiet, changed, restarted, compacted, after].map(notes)).toEqual([1, 1, 1, 1, 1, 1]);
		for (const rule of ["alpha", "beta", "gamma-new", "delta", "Task Lifecycle Protocol"]) expect(compacted[0]).toContain(rule);
		expect(compacted.join("")).not.toMatch(/gamma Keep|Only its parts below changed/);
	});
});
