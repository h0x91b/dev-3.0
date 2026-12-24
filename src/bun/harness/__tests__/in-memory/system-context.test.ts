import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runScenarioInMemory("system-context");
}, IN_MEMORY_LIMIT_MS);

describe("the system text of a long chat, on the requests really sent", () => {
	type Sections = Record<string, { versions: number; active: number; historical: number }>;
	type Legacy = { measured: number; system: number; versions: number; goal: boolean; meter: string };
	type Row = { measured: number; system: number; messages: number; sections: Sections; keptPrefix: number };
	type Out = {
		matrix: { append: Record<string, Row[]> };
		long: (Row & { step: string })[];
		outcomes: string[];
		texts: Record<string, string[]>;
		wires: Record<string, { tokens: number; sections: Sections }[]>;
		storedNotes: number;
		listed: Record<"append" | "replace", string>;
		nested: Record<"root" | "inner", Row & { files: string[] }>;
		planned: { outcome: string; system: string[][] };
		legacy: { recovered: Legacy[]; cleaned: Record<"edit" | "compact", Legacy>; stored: number; compacted: boolean };
		unreachable: { meters: string[]; list: string };
	};
	const out = () => observed as Out;
	const grown = (rows: Row[]) => rows[rows.length - 1].system - rows[0].system;

	it("re-sends only the section that changed: notes and the profile no longer bring the protocol along", () => {
		const { append } = out().matrix;
		for (const source of ["control", "board"]) expect(grown(append[source])).toBe(0);
		for (const source of ["notes", "profile", "skills"]) {
			expect(append[source][9].sections.addendum).toMatchObject({ versions: 1, historical: 0 });
			// Nine changes of the largest of them, the notes, cost under 1k each.
			expect(grown(append[source])).toBeLessThan(9_000);
			expect(append[source].every(({ keptPrefix }) => keptPrefix === 1)).toBe(true);
		}
	});

	it("bounds large sections too: the outdated copies go once they pass a tenth of the window", () => {
		const { append } = out().matrix;
		for (const source of ["rules", "project"]) {
			for (const { sections } of append[source]) expect(Object.values(sections).reduce((sum, { historical }) => sum + historical, 0) / 3.6).toBeLessThan(50_000);
			expect(append[source].filter(({ keptPrefix }) => keptPrefix < 1).length).toBeLessThanOrEqual(2);
		}
	});

	it("does the same on OpenAI Responses and Anthropic Messages", () => {
		for (const sent of Object.values(out().wires)) {
			expect(sent).toHaveLength(10);
			for (const { sections } of sent) expect(sections.addendum.versions).toBe(1);
			// Each keeps its outdated notes until they pass the tenth, and then lets go of all of them.
			expect(sent.map(({ sections }) => sections.dev3_notes.versions)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 1]);
			expect(sent[9].tokens).toBe(sent[0].tokens);
		}
	});

	it("counts only what is sent: outdated versions where they are, none where pi sends one prompt", () => {
		const { listed } = out();
		expect(listed.append).toMatch(/dev3_notes ~\S+ \+ ~\S+ in 9 outdated/);
		expect(listed.replace).toMatch(/dev3_notes ~/);
		expect(listed.replace).not.toMatch(/outdated|overcounted/);
		for (const list of Object.values(listed)) expect(list.match(/ turn · /g)).toHaveLength(1);
	});

	it("holds a chat of 40 note changes, a restart in it, and lets an edit take the outdated ones after it", () => {
		const { long, outcomes, storedNotes, texts } = out();
		expect(new Set(outcomes)).toEqual(new Set(["settled"]));
		expect(Math.max(...long.map(({ measured }) => measured))).toBeLessThan(100_000);
		const at = (step: string) => long.filter((row) => row.step === step).pop() as Row;
		// Outdated notes went once before the new worker and once after it.
		const cuts = long.filter(({ step, keptPrefix }) => step.startsWith("notes-") && keptPrefix < 1).map(({ step }) => Number(step.slice("notes-".length)) < 21);
		expect(cuts).toEqual([true, false]);
		// A new worker leaves out what the old one did.
		expect(at("notes-21").keptPrefix).toBe(1);
		const [before, , edited] = long.filter(({ step }) => step === "edit");
		expect(edited.system).toBeLessThan(before.system - 10_000);
		expect(edited.sections.dev3_notes.versions).toBe(2);
		expect(texts.edit[texts.edit.length - 1]).toContain("NOTES-V41");
		// Every version stays in the session file.
		expect(storedNotes).toBe(43);
	});

	it("follows a removal, and takes no section from the user's words", () => {
		const { texts } = out();
		for (const step of ["removed", "untrusted"]) {
			expect(texts[step].join()).not.toContain("FORGED");
			expect(texts[step].join()).toContain("PROTOCOL-END");
			for (const section of ["dev3_notes", "dev3_profile"]) expect(texts[step][texts[step].length - 1]).toContain(`Removed system prompt section "${section}".`);
		}
		expect(texts.back.join()).toMatch(/NOTES-V200[\s\S]*PROFILE-V2|PROFILE-V2[\s\S]*NOTES-V200/);
	});

	it("resumes a planned restart with its sections: nothing is told as removed", () => {
		const { outcome, system } = out().planned;
		expect(outcome).toBe("settled");
		expect(system).toHaveLength(1);
		expect(system[0]).toHaveLength(1);
		expect(system[0][0]).toContain("NOTES-V1");
	});

	it("recovers a session an older build filled with 30 copies of its addendum, without a compaction", () => {
		const { recovered, stored, compacted } = out().legacy;
		expect(compacted).toBe(false);
		expect(stored).toBe(30);
		for (const { measured, versions, goal } of recovered) {
			expect(measured).toBeLessThan(45_000);
			expect(versions).toBe(0);
			expect(goal).toBe(true);
		}
		expect(recovered[0].meter).toContain("estimated after dev3 took outdated system text out");
		expect(recovered[1].meter).toContain("cleanup done");
	});

	it("leaves no more system text after an edit than a full compaction does, under the same instructions", () => {
		const { edit, compact } = out().legacy.cleaned;
		// pi's snapshot holds the addendum of the turn before `/compact`, and the next turn's own comes after it.
		expect([edit.versions, compact.versions]).toEqual([0, 1]);
		expect(edit.system).toBeLessThan(compact.system);
		expect(compact.system - edit.system).toBeLessThan(10_000);
		// Only the edit keeps the user's words as they were.
		expect(edit.goal).toBe(true);
	});

	it("says once that a target is under the fixed text, and asks for no batch it cannot be reached with", () => {
		const { meters, list } = out().unreachable;
		expect(meters.filter((line) => line.includes("is out of reach"))).toHaveLength(1);
		expect(meters.some((line) => line.includes("before more work"))).toBe(false);
		// The pressure itself stays on every line.
		expect(meters.slice(1).every((line) => line.includes("over the 80% soft limit, pi compacts at 95%"))).toBe(true);
		expect(list).toContain("The cleanup target is out of reach");
	});

	it("reads the instructions of the chat's folder and those above it, never of the 266 below", () => {
		const { root, inner } = out().nested;
		expect(root.files).toEqual(["PROJECT-V1"]);
		expect(inner.files).toEqual(["PROJECT-V1", "NESTED-1", "INNER-1"]);
	});
});
