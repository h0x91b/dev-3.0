import { describe, expect, it } from "vitest";
import { contextLimits, type HarnessContextLimits } from "../../../shared/harness-context-limits";
import { MAX_BATCHES, MAX_IDLE_REPLIES, MAX_ROUNDS, MAX_UNREAD_REPLIES } from "../cleanup";
import { formatMeter, LIMITS_ENTRY_TYPE, limitsAtLines, type MeterMessage, type MeterPricing, recordMeterLimits, type SoftLimit, withMeters } from "../meter";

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
const asks = (words: string | null) => words?.includes("one large batch of context_edit/context_fold") === true;

describe("a cleanup that cannot reach its target pauses, once, with the reason", () => {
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
		expect(self.says()).toContain("it resumes at 800");
		expect(self.user().says()).not.toContain("cleanup on");
		expect(self.reply(70).user().says()).toBeNull();
	});

	it(`after ${MAX_UNREAD_REPLIES} replies without a usage reading, until one comes back; a failed reply counts for nothing`, () => {
		const self = chat().user().reply(82).reply(null, "error").reply(null, "aborted").reply(null).edit().reply(null);
		expect(self.says()).toContain("420 to go");
		self.reply(null);
		expect(self.says()).toContain("no usage reading came back: carry on with the task, it resumes with the next reading");
		expect(asks(self.reply(60).says())).toBe(true);
	});
});

