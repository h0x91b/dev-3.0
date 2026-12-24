import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runScenarioInMemory("skill-lifecycle");
}, IN_MEMORY_LIMIT_MS);

describe("skill lifecycle: what each operation really sends", () => {
	type Turn = { outcome: string; error: string | null; tools: string[]; raw: string[][]; schemas: string[] };
	type Out = {
		bodies: Record<"alpha" | "beta" | "gamma", string>; changed: string;
		main: Turn[]; batch: Turn; ways: Turn[]; pinned: Turn[]; pinnedCompact: string; folded: Turn[]; auto: Turn; autoOrder: string[];
		spoofed: Turn[]; budget: Turn[]; stale: Turn[]; gone: Turn[]; branch: Turn; stopped: string; resumed: Turn;
	};
	const out = () => observed as Out;
	/** How many copies of a body one request carries: its whole text, not its name. */
	const copies = (raw: string[], body: string) => raw.join("\n").split(JSON.stringify(body).slice(1, -1)).length - 1;
	const notes = (raw: string[]) => raw.filter((message) => message.includes("[dev3] Skills after your context was cleaned up"));
	const kept = (before: string[], after: string[]) => {
		const index = before.findIndex((message, i) => message !== after[i]);
		return index < 0 ? before.length : index;
	};
	const all = (turns: Turn[]) => turns.flatMap((turn) => turn.raw);
	/** Every request starts with the whole previous one, byte for byte. */
	const expectAppendOnly = (requests: string[][]) => {
		for (let i = 1; i < requests.length; i++) expect(kept(requests[i - 1], requests[i]), `request ${i}`).toBe(requests[i - 1].length);
	};

	it("only appends on load, repeat, status, unload and reload, across a restart, with the same tools and system prompt", () => {
		const { main, bodies } = out();
		const requests = all(main);
		const cut = requests.findIndex((raw, i) => i > 0 && kept(requests[i - 1], raw) < requests[i - 1].length);
		// The one cut is the agent's own edit of an older result.
		expect(main[1].raw.indexOf(requests[cut])).toBe(4);
		expectAppendOnly(requests.slice(0, cut));
		expectAppendOnly(requests.slice(cut));
		expect(new Set(main.flatMap((turn) => turn.schemas)).size).toBe(1);
		expect(new Set(requests.map((raw) => raw[0])).size).toBe(1);
		for (const raw of requests) for (const body of Object.values(bodies)) expect(copies(raw, body)).toBeLessThanOrEqual(1);
	});

	it("answers a repeat and a reload with a line, never a second copy", () => {
		const { main } = out();
		expect(main[0].tools[1]).toMatch(/^skill_load: Loaded alpha \(~\d+ tokens\)\.\n<skill name="alpha"/);
		expect(main[0].tools[2]).toMatch(/^skill_load: alpha is already loaded: .* so nothing was added\.$/);
		expect(main[0].tools[4]).toContain("Nothing was erased");
		expect(main[0].tools[5]).toContain("alpha: not loaded · unloaded, but ~");
		expect(main[0].tools[6]).toMatch(/^skill_load: alpha is in force again: .* so nothing was added\.$/);
		expect(main[1].tools[0]).toContain("alpha is already loaded");
	});

	it("lets an unloaded copy leave with the agent's own edit, no earlier than that edit, and keeps the reactivated one", () => {
		const { main, batch, bodies } = out();
		const [before, after] = [main[1].raw[3], main[1].raw[4]];
		expect([copies(before, bodies.alpha), copies(before, bodies.beta)]).toEqual([1, 1]);
		expect([copies(after, bodies.alpha), copies(after, bodies.beta)]).toEqual([1, 0]);
		expect(before[kept(before, after)]).toContain("filler-output-line-1");
		expect(main[1].tools[4]).toContain("beta: not loaded · ~");
		expect(copies(main[1].raw[main[1].raw.length - 1], bodies.beta)).toBe(1);
		// Two loads in one message add one body, and a reload in the very message that edits is seen by the eviction.
		for (const raw of batch.raw.slice(2)) expect(copies(raw, bodies.alpha)).toBe(1);
		expect(batch.tools[batch.tools.length - 1]).toContain("alpha: loaded · ");
	});

	it("counts the user's /skill and a whole read as loaded, a partial read not, and refuses what the catalog does not offer", () => {
		const { ways, bodies } = out();
		const [invoked, read, partial, refused] = ways;
		for (const turn of [invoked, read]) expect(turn.raw.map((raw) => copies(raw, bodies.alpha)).pop()).toBe(1);
		expect(invoked.tools[0]).toContain("already loaded");
		expect(read.tools[1]).toContain("already loaded");
		expect(partial.tools[1]).toContain("not loaded (only part of its file was read)");
		expect(partial.tools[2]).toContain("Loaded alpha");
		expect(refused.tools[0]).toContain("only the user can invoke it");
		for (const tool of refused.tools.slice(1, 4)) expect(tool).toMatch(/not a skill in your catalog|Validation failed/);
		expect(all([refused]).join("")).not.toMatch(/SECRET-BODY|ALPHA-BODY/);
	});

	it("puts a pinned skill back once after each compaction, and never an unpinned or unloaded one", () => {
		const { pinned, pinnedCompact, bodies } = out();
		expect(pinnedCompact).toBe("settled");
		expect(pinned[0].tools[2]).toContain("Not pinned");
		const [, after, next, unloaded, end] = pinned;
		for (const raw of all([after, next, unloaded])) expect([copies(raw, bodies.alpha), copies(raw, bodies.beta), notes(raw).length]).toEqual([1, 0, 1]);
		expect(after.tools[0]).toContain("alpha: loaded, pinned");
		expectAppendOnly(all([after, next]));
		for (const raw of end.raw) expect([copies(raw, bodies.alpha), notes(raw).length]).toEqual([0, 0]);
	});

	it("does not offer a pinned text for editing, and puts it back at the boundary of a fold that took it", () => {
		const { folded, bodies } = out();
		expect(folded[1].tools[0]).not.toContain("skill_load: Loaded gamma");
		for (const raw of all(folded).slice(1)) expect(copies(raw, bodies.gamma)).toBe(1);
		expect(folded[1].tools[2]).toContain("gamma: loaded, pinned");
	});

	it("puts pins and the style back with one reply after pi's own compaction inside a run", () => {
		const { auto, autoOrder, bodies } = out();
		expect(autoOrder).toEqual(["dev3.response-style", "compaction", "dev3.response-style", "dev3.skills"]);
		for (const raw of auto.raw.slice(1)) expect(copies(raw, bodies.alpha)).toBe(1);
		expect(auto.tools[auto.tools.length - 1]).toContain("alpha: loaded, pinned");
	});

	it("pins and loads nothing from text that looks like a receipt, in a tool's output or a summary", () => {
		const { spoofed, bodies } = out();
		for (const turn of spoofed) expect(turn.tools[turn.tools.length - 1]).toMatch(/^skill_status: alpha: not loaded · ~\d+ tokens to load$/);
		for (const raw of all(spoofed)) expect([copies(raw, bodies.alpha), notes(raw).length]).toEqual([0, 0]);
	});

	it("restores what fits a smaller budget and names the rest once, with no loop", () => {
		const { budget, bodies } = out();
		for (const raw of all(budget.slice(1))) expect([copies(raw, bodies.alpha), copies(raw, bodies.gamma), notes(raw).length]).toEqual([1, 0, 1]);
		expect(notes(budget[1].raw[0])[0]).toContain("gamma was pinned but is not restored: the pinned skills' budget has no room");
		expect(notes(budget[3].raw[0])[0]).not.toContain("gamma was pinned");
		expectAppendOnly(all(budget.slice(1, 3)));
		expectAppendOnly(all(budget.slice(3)));
	});

	it("never loads a changed, user-only or vanished file by itself", () => {
		const { stale, gone, bodies, changed } = out();
		expect(stale[1].tools[0]).toContain("beta: outdated, pinned");
		for (const raw of stale[2].raw) expect([copies(raw, bodies.beta), copies(raw, changed)]).toEqual([0, 0]);
		expect(notes(stale[2].raw[0])[0]).toContain("its file changed since you loaded it");
		expect(copies(stale[3].raw[stale[3].raw.length - 1], changed)).toBe(1);
		for (const raw of stale[4].raw) expect(copies(raw, changed)).toBe(0);
		expect(notes(stale[4].raw[0])[0]).toContain("only the user can invoke it");
		expect(stale[4].tools[0]).toContain("only the user can invoke it");
		for (const raw of all(gone)) expect([copies(raw, bodies.gamma), notes(raw).length]).toEqual([0, 1]);
		expect(notes(gone[0].raw[0])[0]).toContain("no longer in your catalog");
		expect(gone[0].tools[2]).toContain("gamma is unloaded and unpinned");
	});

	it("follows the branch, and a stored body outlives an aborted turn and its worker", () => {
		const { branch, stopped, resumed, bodies } = out();
		expect(branch.tools[0]).toContain("None of the");
		expect(branch.tools[1]).toContain("Loaded alpha");
		expect(stopped).toBe("aborted");
		expect(resumed.tools[0]).toContain("already loaded");
		for (const raw of resumed.raw) expect(copies(raw, bodies.alpha)).toBe(1);
	});
});
