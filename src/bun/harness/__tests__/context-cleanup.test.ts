import { describe, expect, it } from "vitest";
import { contextLimits, type HarnessContextLimits, limitsForModel } from "../../../shared/harness-context-limits";
import { MAX_BATCHES, MAX_IDLE_REPLIES, MAX_ROUNDS, MAX_SMALL_BATCHES, MAX_UNREAD_REPLIES } from "../cleanup";
import { CLEANUP_POLICY } from "../context-edit";
import { formatMeter, LIMITS_ENTRY_TYPE, limitsAtLines, type MeterMessage, type MeterPricing, METER_WORDS, recordMeterLimits, recordMeterStyle, type SoftLimit, styleAtLines, withMeters } from "../meter";
import { meterLimits } from "../turn";

const PRICING: MeterPricing = { subscriptions: new Set(), subagentTool: null };
type Entry = { type: string; message?: MeterMessage; customType?: string; data?: unknown };

/** One conversation: its append-only branch, and what the agent still has in its context. */
function chat(options: { window?: number; limits?: Partial<HarnessContextLimits>; compactsAt?: number | null; words?: number } = {}) {
	const window = options.window ?? 1_000;
	const { soft, hard } = contextLimits(options.limits);
	const limits: SoftLimit = { soft, compactsAt: options.compactsAt === undefined ? hard : options.compactsAt };
	const branch: Entry[] = [];
	let context: MeterMessage[] = [];
	let clock = 0;
	const add = (message: MeterMessage) => {
		const stamped = { ...message, timestamp: ++clock };
		branch.push({ type: "message", message: stamped });
		context.push(stamped);
	};
	const manager = { getBranch: () => branch, appendCustomEntry: (customType: string, data?: unknown) => (branch.push({ type: "custom", customType, data }), "id") };
	if (options.words) branch.push({ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { ...limits, repeat: true, words: options.words } });
	else recordMeterLimits(manager, limits, limits);
	const all = () =>
		withMeters(context, [], window, PRICING, limitsAtLines(branch as never, context, limits, window))
			.filter((m) => m.role === "custom")
			.map((m) => (m as { content: string }).content);
	/** The same lines, the newest with a projection in its stamp. */
	const projected = (now: { tokens: number; margin: number }) =>
		formatMeter({ message: 1, call: 1, contextTokens: 0, contextWindow: window, costUsd: null }, limitsAtLines(branch as never, context, limits, window)(context.length), null, { text: "time 09:00:00", day: "2026-12-22", turnAt: 0, now }).split(" · time 09:00:00")[1]?.replace(/^ · /, "") || null;
	const words = (line: string) => line.match(/ tokens(?: \(\d+%\))?(?: · (.*))?$/)?.[1] ?? null;
	const self = {
		branch,
		manager,
		limits,
		lines: all,
		/** What the next call's line adds after the reading. */
		says: (now?: { tokens: number; margin: number }) => (now ? projected(now) : words(all()[all().length - 1])),
		user: () => (add({ role: "user" }), self),
		/** A reply reading `percent` of the window; null reports no usage. */
		reply: (percent: number | null, stopReason = "toolUse") => (add({ role: "assistant", stopReason, usage: percent === null ? undefined : { totalTokens: Math.round((percent / 100) * window) } }), self),
		edit: (freed = 60) => (add({ role: "toolResult", toolName: "context_edit", details: { drafts: [{}], freedTokens: freed } }), self),
		refusedEdit: () => (add({ role: "toolResult", toolName: "context_edit", details: { refused: ["no"] } }), self),
		listed: (editableTokens: number, turns: { tokens: number }[] = []) => (add({ role: "toolResult", toolName: "context_list", details: { editableTokens, turns } }), self),
		compact: () => {
			branch.push({ type: "compaction" });
			context = [{ role: "compactionSummary", timestamp: ++clock }];
			return self;
		},
		/** The agent drops every reply but the newest from its context, as a topic fold does. */
		forget: () => ((context = [context.find((m) => m.role === "user") as MeterMessage, ...context.slice(-1)]), self),
		/** The session file read again by a new worker. */
		restart: () => (branch.splice(0, branch.length, ...(JSON.parse(JSON.stringify(branch)) as Entry[])), self),
	};
	return self;
}
const contextOfBranch = (branch: Entry[]) => branch.flatMap((entry) => (entry.message ? [entry.message] : []));
const asks = (words: string | null) => words?.includes("one large batch of context_edit/context_fold") === true;

describe("the cleanup stays on from the soft limit down to its target", () => {
	const READINGS = [82, 76, 58, 43, 39];
	/** An agent that sends one batch whenever the newest line asks, over scripted readings; the replies it sent. */
	const comply = (words?: number) => {
		const self = chat({ words }).user().reply(READINGS[0]);
		const trail = [READINGS[0]];
		for (const next of READINGS.slice(1)) {
			if (!self.says()?.includes("context_edit/context_fold")) break;
			self.edit().reply(next);
			trail.push(next);
		}
		return { self, trail };
	};

	it("replays 82 → 76 → 58 → 43 → 39: words 4 let a compliant agent stop at 76, words 6 at 39", () => {
		expect(comply(4).trail).toEqual([82, 76]);
		const now = comply();
		expect(now.trail).toEqual(READINGS);
		expect(now.self.says()).toBe("cleanup done, target 40% (400) reached");
		now.self.edit().reply(41);
		expect(now.self.says()).toBeNull();
	});

	it("names what is left at each reading; without a projection, a line after edits stands on that reading", () => {
		const self = chat().user().reply(82);
		const batch = "before more work, one large batch of context_edit/context_fold on stale bulky output and finished topics";
		expect(self.says()).toBe(`over the 80% soft limit, pi compacts at 95%: cleanup on until the context reads 40% (400) or less, 420 to go: ${batch}`);
		self.edit(60);
		expect(self.says()).toBe(`over the 80% soft limit, pi compacts at 95%: cleanup on until the context reads 40% (400) or less, 420 to go: ${batch}`);
		self.reply(76);
		expect(self.says()).toBe(`cleanup on until the context reads 40% (400) or less, 360 to go: ${batch}`);
	});

	it("does not end on an estimate, only on a reading", () => {
		const self = chat({ words: 6 }).user().reply(82).edit(900);
		expect(self.says()).toContain("cleanup on until");
		expect(self.says()).toContain("which may be enough: carry on");
		expect(asks(self.says())).toBe(false);
		expect(asks(self.reply(60).says())).toBe(true);
		// Words 7 never quote what a batch was to free: only a projection of the request, or the reading.
		expect(asks(chat().user().reply(82).edit(900).says())).toBe(true);
	});

	it("goes on across user messages, a restart, and after the reply that crossed the limit left the context", () => {
		const self = chat().user().reply(82).edit().reply(76).user();
		expect(asks(self.says())).toBe(true);
		const before = self.lines();
		self.restart();
		expect(self.lines()).toEqual(before);
		self.reply(70).forget();
		expect(asks(self.says())).toBe(true);
	});

	it("rewrites no line already sent", () => {
		const self = chat().user();
		let sent: string[] = [];
		const step = () => {
			const now = self.lines();
			expect(now.slice(0, sent.length)).toEqual(sent);
			sent = now;
		};
		step();
		for (const reading of [82, 76, 77, 78, 78, 78, 78, 78, 78, 60, 39, 41, 85]) {
			self.reply(reading);
			step();
			self.edit();
			self.user();
			// The line of the call after the edit is the one that call is sent with.
			sent = sent.slice(0, -1).concat(self.lines().slice(-1));
		}
	});
});

describe("a conversation that never crossed the soft limit is left alone", () => {
	it("says nothing at 41 to 79 %, edits or not", () => {
		const self = chat().user();
		for (let reading = 41; reading <= 79; reading++) expect(self.reply(reading).says()).toBeNull();
		expect(self.edit().reply(55).says()).toBeNull();
	});

	it("keeps parallel conversations apart", () => {
		const coordinator = chat().user().reply(82);
		const ordinary = chat().user().reply(55);
		coordinator.edit().reply(70);
		ordinary.reply(56);
		expect(asks(coordinator.says())).toBe(true);
		expect(ordinary.says()).toBeNull();
	});

	it("starts at a custom soft limit and ends at half of it, token-based limits included", () => {
		const custom = chat({ limits: { soft: 0.5, hard: 0.8 } }).user().reply(49);
		expect(custom.says()).toBeNull();
		expect(custom.reply(50).says()).toContain("over the 50% soft limit, pi compacts at 80%: cleanup on until the context reads 25% (250) or less, 250 to go");
		expect(asks(custom.edit().reply(26).says())).toBe(true);
		expect(custom.edit().reply(25).says()).toBe("cleanup done, target 25% (250) reached");
		const window = 1_050_000;
		const limits = meterLimits({}, (key, size) => limitsForModel(undefined, key, { contextWindow: size }))!("openai/gpt-astra", window);
		const astra = chat({ window, limits: { soft: limits.soft, hard: 0.3 } }).user().reply(21).reply(15);
		expect(astra.says()).toMatch(/^cleanup on until the context reads 11% \(116k\) or less, 42\.0k to go/);
	});
});

describe("a cleanup that cannot reach its target pauses, once, with the reason", () => {
	it(`after ${MAX_SMALL_BATCHES} batches in a row that barely lower the reading, until the context is at the soft limit again`, () => {
		const self = chat().user().reply(82).edit().reply(60).edit().reply(59).edit().reply(58);
		expect(asks(self.says())).toBe(true);
		self.edit().reply(58);
		expect(self.says()).toBe("cleanup paused 180 above its 40% target, the last 3 batches freed too little: carry on with the task, it resumes at 80% (800)");
		expect(self.reply(59).says()).toBeNull();
		expect(self.user().reply(79).says()).toBeNull();
		expect(asks(self.reply(80).says())).toBe(true);
	});

	it("above the soft limit it waits for five points of growth, keeps naming pi's point, and leaves the rest to pi near it", () => {
		const self = chat().user().reply(84).edit().reply(84).edit().reply(84).edit().reply(84);
		expect(self.says()).toBe("over the 80% soft limit, pi compacts at 95%: cleanup paused 440 above its 40% target, the last 3 batches freed too little: carry on with the task, it resumes at 89% (890)");
		expect(self.reply(86).says()).toBe("over the 80% soft limit, pi compacts at 95%, cleanup paused");
		expect(asks(self.reply(89).says())).toBe(true);
		const high = chat().user().reply(92).edit().reply(92).edit().reply(92).edit().reply(92);
		expect(high.says()).toContain("carry on with the task, pi compacts by itself if it fills");
	});

	it(`after ${MAX_BATCHES} batches in all, so work that refills the context cannot keep it on for good`, () => {
		const self = chat().user().reply(82);
		for (let batch = 1; batch < MAX_BATCHES; batch++) expect(asks(self.edit().reply(batch % 2 ? 60 : 65).says())).toBe(true);
		// 60 → 65 is no progress, 65 → 60 is: never three small ones in a row.
		self.edit().reply(64);
		expect(self.says()).toContain("12 batches did not reach it");
		expect(asks(self.user().says())).toBe(false);
	});

	it(`after ${MAX_IDLE_REPLIES} replies without an edit, and the next user message lifts it ${MAX_ROUNDS - 1} times`, () => {
		const self = chat().user().reply(82);
		const ignore = () => {
			for (let reply = 0; reply < MAX_IDLE_REPLIES; reply++) self.reply(70);
		};
		for (let round = 1; round < MAX_ROUNDS; round++) {
			ignore();
			expect(self.says()).toContain("6 replies passed without an edit: carry on with the task, it resumes with the next user message");
			expect(self.reply(70).says()).toBeNull();
			expect(asks(self.user().says())).toBe(true);
		}
		ignore();
		expect(self.says()).toContain("it resumes at 80% (800)");
		expect(self.user().says()).not.toContain("cleanup on");
		expect(self.reply(70).user().says()).toBeNull();
	});

	it("when context_list has too little left to clear, at once; a refused edit is no batch", () => {
		const self = chat().user().reply(82).refusedEdit();
		expect(self.says()).not.toContain("predates");
		self.reply(82).listed(5, [{ tokens: 4 }]).reply(82);
		expect(self.says()).toContain("cleanup paused 420 above its 40% target, context_list shows too little left to clear: carry on");
		expect(asks(self.user().says())).toBe(true);
		expect(asks(self.reply(82).listed(300).reply(82).says())).toBe(true);
	});

	it(`after ${MAX_UNREAD_REPLIES} replies without a usage reading, until one comes back; a failed reply counts for nothing`, () => {
		const self = chat().user().reply(82).reply(null, "error").reply(null, "aborted").reply(null).edit().reply(null);
		expect(self.says()).toContain("420 to go");
		self.reply(null);
		expect(self.says()).toContain("no usage reading came back: carry on with the task, it resumes with the next reading");
		expect(asks(self.reply(60).says())).toBe(true);
	});

	it("bounds what a deaf agent is told over a long conversation", () => {
		const self = chat().user().reply(82);
		for (let turn = 0; turn < 200; turn++) self.user().reply(70).reply(70);
		expect(self.lines().filter((line) => line.includes("cleanup")).length).toBeLessThanOrEqual(MAX_ROUNDS * (MAX_IDLE_REPLIES + 1) + 1);
	});
});

describe("an estimate that is wrong right at the target", () => {
	const TARGET = 400;
	/** An agent that does what each line says, on estimates `bias` off and edits that free `frees`: the batches it sent, and how it ended. */
	const comply = (bias: number, frees: number, margin = 30) => {
		const self = chat().user().reply(82);
		let held = 820;
		let batches = 0;
		let trail = "";
		for (let call = 0; call < 200; call++) {
			const now = self.says(batches > 0 && trail.endsWith("e") ? { tokens: held + bias, margin } : undefined);
			if (now && asks(now)) {
				batches += 1;
				// The first batch lands just above the target; the rest free little.
				held = batches === 1 ? TARGET + 5 : held - frees;
				self.edit(frees);
				trail += "e";
			} else trail += "-";
			held += 1;
			self.reply(held / 10);
		}
		return { batches, trail, last: self.lines().filter((line) => line.includes("cleanup")).pop() ?? "" };
	};

	it.each([
		["too low, so it says reached while the reading is above", -40, 2],
		["too high, so it says above when the reading is about there", 60, 2],
		["right, with edits that free next to nothing", 0, 0],
		["right, with edits that do get there", 0, 12],
	])("%s: a few batches, then done or paused, never a loop", (_, bias, frees) => {
		const { batches, last } = comply(bias, frees);
		expect(batches).toBeLessThanOrEqual(1 + MAX_SMALL_BATCHES + 1);
		expect(last).toMatch(/cleanup (done|paused)/);
	});

	it("asks for nothing while the target is within the error, on either side of it", () => {
		for (const tokens of [375, 399, 401, 425]) {
			const said = chat().user().reply(82).edit().says({ tokens, margin: 30 });
			expect(asks(said)).toBe(false);
			expect(said).toContain("clear nothing more before that");
		}
	});
});

describe("what ends or re-reads a cleanup from outside", () => {
	it("any compaction, manual or pi's own, ends it: the summary's first reading decides anew", () => {
		const self = chat().user().reply(82).edit().reply(76).compact().user();
		expect(self.says()).toBeNull();
		expect(self.reply(55).says()).toBeNull();
		expect(asks(self.reply(80).says())).toBe(true);
	});

	it("an overshoot ends it, and only the soft limit starts it again", () => {
		const self = chat().user().reply(82).edit().reply(12);
		expect(self.says()).toContain("cleanup done");
		expect(self.reply(79).says()).toBeNull();
		expect(asks(self.reply(80).says())).toBe(true);
	});

	it("changed limits: a crossing holds only if its peak reaches the new soft limit", () => {
		const raised = chat().user().reply(82).reply(76);
		recordMeterLimits(raised.manager, { soft: 0.9, compactsAt: 0.95 }, raised.limits);
		expect(raised.says()).toBeNull();
		const lowered = chat().user().reply(55);
		recordMeterLimits(lowered.manager, { soft: 0.5, compactsAt: 0.95 }, lowered.limits);
		expect(asks(lowered.says())).toBe(true);
	});

	it("an open conversation that an older build let stop at 76 picks its cleanup up on its next turn, its sent lines unchanged", () => {
		const self = chat({ words: 4 }).user().reply(82).edit().reply(76);
		const sent = self.lines();
		expect(self.says()).toBeNull();
		expect(recordMeterLimits(self.manager, self.limits, self.limits)).toBe(true);
		expect(recordMeterLimits(self.manager, self.limits, self.limits)).toBe(false);
		self.user();
		expect(self.lines().slice(0, sent.length - 1)).toEqual(sent.slice(0, -1));
		expect(self.says()).toContain("cleanup on until the context reads 40% (400) or less, 360 to go");
		expect(METER_WORDS).toBe(7);
	});
});

describe("every instruction the agent gets agrees with the meter", () => {
	it("the standing policy ends a cleanup at the target, protects what is needed, and leaves compaction to pi and the user", () => {
		for (const policy of [
			"across calls and turns, until the meter reads its target: falling back under the soft limit does not end it",
			"Clean before more substantial work, but answer a waiting user first, and skip it if they are testing how the context fills",
			"context_fold each finished topic and context_edit the rest in few large batches, stale bulky tool output first",
			"keeping every active user instruction word for word, unanswered requests, exact facts, ids and paths, evidence you still need, the work still open and the next step",
			"The meter line right after a batch already says, as an estimate, what the context holds now and how far the target is",
			"only a confirmed reading ends the cleanup",
			"clear nothing more while the line says the target is reached or about there",
			"Never clear what you need just to reach it: if nothing more is safe to clear, carry on; the meter pauses by itself",
			"You cannot summarise the whole conversation yourself",
			"tell them to send /compact",
		])
			expect(CLEANUP_POLICY).toContain(policy);
	});

	it("a cleanup on under words 5 stays on under words 6: only the sent lines still name compact", () => {
		const self = chat({ words: 5 }).user().reply(82).edit().reply(76);
		const sent = self.lines();
		expect(self.says()).toContain("compact only as last resort");
		expect(recordMeterLimits(self.manager, self.limits, self.limits)).toBe(true);
		self.user().restart();
		expect(self.lines().slice(0, sent.length - 1)).toEqual(sent.slice(0, -1));
		expect(self.says()).toContain("cleanup on until the context reads 40% (400) or less, 360 to go");
		expect(self.says()).not.toContain("compact");
		expect(self.edit().reply(58).says()).toContain("180 to go");
		expect(self.edit().reply(39).says()).toContain("cleanup done");
	});
});

describe("a response style changed during a cleanup", () => {
	it("leaves the cleanup where it stood: the same words on every line, with only the reminder after them", () => {
		const run = (style: boolean) => {
			const self = chat().user().reply(82).edit().reply(81).edit().reply(80).edit().reply(79);
			if (style) recordMeterStyle(self.manager, "reply style X");
			return self.user().reply(60);
		};
		const plain = run(false);
		const styled = run(true);
		const withStyle = withMeters(contextOfBranch(styled.branch), [], 1_000, PRICING, limitsAtLines(styled.branch as never, contextOfBranch(styled.branch), styled.limits, 1_000), styleAtLines(styled.branch as never, contextOfBranch(styled.branch)))
			.filter((m) => m.role === "custom")
			.map((m) => (m as { content: string }).content);
		expect(withStyle.map((line) => line.replace(" · reply style X", ""))).toEqual(plain.lines());
		expect(withStyle.map((line) => line.endsWith("reply style X"))).toEqual([false, false, false, false, true, true]);
		// Paused there: a limits entry in its place would have started the cleanup again.
		expect(plain.lines()[4]).toContain("cleanup paused");
	});
});
