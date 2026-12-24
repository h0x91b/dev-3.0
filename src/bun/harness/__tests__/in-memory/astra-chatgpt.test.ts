import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runScenarioInMemory("astra-chatgpt");
}, IN_MEMORY_LIMIT_MS);

describe("GPT-6.3 Astra on a ChatGPT sign-in", () => {
	type Request = { model: string; input: number; summary: boolean; refused: boolean; users: string[]; meter: string | null };
	type Sent = { outcome: string; error: string | null; text: string; requests: Request[] };
	type Threshold = { alone: number[]; measured: number; outcomes: string[]; compactions: number[]; refused: boolean; meter: string | null };
	type Refused = { outcomes: string[]; last: Sent; requests: Request[]; compactions: { parts: number | null; model: string | null }[]; limits: { window?: number }[]; windows: Record<string, number> };
	interface Out {
		listed: Record<string, number>;
		thresholds: Record<string, Threshold>;
		pinned: { soft: number; compactsAt: number; target: number; window: number }[];
		override: Threshold;
		usageLimits: unknown;
		spills: Record<"past400" | "past600" | "under400", Sent & { compactions: number[] }>;
		compactionOff: Sent & { compactions: number[] };
		named: Refused;
		restarted: { windows: Record<string, number>; next: Sent; limits: number };
		accounts: { otherAccount: { windows: Record<string, number>; next: Sent; limits: { window: number }; stored: boolean }; own: number; signedInAgain: number };
		unnamed: Refused;
		lower: Refused;
		tools: Sent & { ran: number; compactions: number };
		giant: { first: Sent; next: Sent; compactions: unknown[] };
		switched: { sol: Sent; back: Sent; compactions: { parts: number | null; model: string | null }[] };
		lowerMax: Record<string, number>;
		offline: Record<string, number>;
	}
	const out = () => observed as Out;
	const SOL = "gpt-6.2-sol";
	const ASTRA = "gpt-6.3-astra";
	const replies = (requests: Request[]) => requests.filter((request) => !request.summary);

	it("lists dev3's window from the live list and the offline one, and a lower maximum the backend names", () => {
		expect(out().listed).toEqual({ [ASTRA]: 600_000, [SOL]: 272_000 });
		expect(out().offline[ASTRA]).toBe(600_000);
		expect(out().lowerMax).toEqual({ [ASTRA]: 500_000 });
	});

	it("does nothing at 220k, 272k, 300k, 320k or 380k; cleans up from 350k and compacts on reaching 400k", () => {
		for (const [tokens, run] of Object.entries(out().thresholds)) {
			expect([run.measured, run.outcomes, run.refused]).toEqual([Number(tokens), ["settled", "settled"], false]);
			// With no further message: exactly 400,000 compacts, 399,999 does not.
			expect([tokens, run.alone]).toEqual([tokens, Number(tokens) >= 400_000 ? [Number(tokens)] : []]);
			// The next message and its answer take 399,999 past the point.
			expect([tokens, run.compactions.length]).toEqual([tokens, Number(tokens) >= 399_999 ? 1 : 0]);
			if (Number(tokens) < 399_999) expect([tokens, run.meter?.includes("cleanup on until the context reads 27% (160k)")]).toEqual([tokens, Number(tokens) >= 350_000]);
		}
		expect(out().pinned[0]).toMatchObject({ soft: 350 / 600, compactsAt: 400 / 600, target: 160 / 600, window: 600_000 });
		expect(out().usageLimits).toEqual({ window: 600_000, cleanupAt: 350_000, compactAt: 400_000 });
	});

	it("puts the user's own limits for the model first", () => {
		expect(out().override.compactions).toEqual([300_001]);
	});

	it("compacts before a large message goes out, keeping the message, and refuses what cannot be compacted", () => {
		const { past400, past600, under400 } = out().spills;
		for (const [spill, kept] of [[past400, 100_000], [past600, 230_000]] as const) {
			expect([spill.outcome, spill.compactions.length]).toEqual(["settled", 1]);
			expect(Math.max(...spill.requests.map((request) => request.input))).toBeLessThan(400_000);
			expect(replies(spill.requests)[0].input).toBeGreaterThan(kept);
		}
		expect([under400.outcome, under400.compactions]).toEqual(["settled", []]);
		expect(out().compactionOff).toMatchObject({ outcome: "error", requests: [], error: expect.stringMatching(/at most 584k.*automatic compaction is off.*Nothing was sent/) });
	});

	it("recovers once from a server that takes less, named or not, and remembers it", () => {
		for (const [run, model] of [[out().named, "gpt-6.1-luna"], [out().unnamed, ASTRA]] as const) {
			expect(run.outcomes).toEqual(Array(6).fill("settled"));
			expect(run.requests.filter((request) => request.refused)).toHaveLength(1);
			// One refused reply, one retry, and the retry still holds the user's whole message.
			expect(replies(run.last.requests)).toHaveLength(2);
			expect(replies(run.last.requests)[1].input).toBeGreaterThan(50_000);
			expect(run.compactions).toMatchObject([{ parts: 2, model }]);
			expect(run.windows[ASTRA]).toBe(272_000);
			expect(run.limits.map((each) => each.window)).toEqual([600_000, 272_000]);
		}
		expect(out().restarted).toMatchObject({ windows: { [ASTRA]: 272_000, [SOL]: 272_000 }, next: { outcome: "settled" }, limits: 2 });
	});

	it("keeps a learnt limit to the account and sign-in it was refused on", () => {
		const { otherAccount, own, signedInAgain } = out().accounts;
		expect(otherAccount).toMatchObject({ windows: { [ASTRA]: 600_000 }, next: { outcome: "settled" }, limits: { window: 600_000 }, stored: false });
		expect([own, signedInAgain]).toEqual([272_000, 600_000]);
	});

	it("recovers without learning a window from an unnamed refusal below 272k", () => {
		const { lower } = out();
		expect([lower.outcomes, lower.requests.filter((request) => request.refused).length, lower.windows[ASTRA]]).toEqual([["settled", "settled", "settled"], 1, 600_000]);
	});

	it("runs no tool twice when its results take the request past the limit", () => {
		expect(out().tools).toMatchObject({ outcome: "settled", ran: 2, compactions: 1 });
		expect(replies(out().tools.requests)).toHaveLength(3);
	});

	it("fails clearly on one message the server can never take, and the chat goes on", () => {
		const { first, next } = out().giant;
		expect([first.outcome, first.requests.filter((request) => request.refused).length, replies(first.requests).length]).toEqual(["error", 1, 1]);
		expect(first.error).toMatch(/at most 256k.*Nothing was sent/);
		expect(next).toMatchObject({ outcome: "settled", error: null });
	});

	it("switches at 380k to a 272k model and back, nothing refused", () => {
		const { sol, back, compactions } = out().switched;
		expect([sol.outcome, back.outcome]).toEqual(["settled", "settled"]);
		expect([...sol.requests, ...back.requests].some((request) => request.refused)).toBe(false);
		expect(compactions).toMatchObject([{ parts: 2, model: SOL }]);
	});
});
