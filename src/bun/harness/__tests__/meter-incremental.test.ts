import { describe, expect, it } from "vitest";
import type { CallCount, RequestLedger } from "../context-projection";
import { messageKey } from "../context-tokens";
import { LIMITS_ENTRY_TYPE, type MeterStamp, meterExtension, meterStamp, STAMP_ENTRY_TYPE, STYLE_ENTRY_TYPE } from "../meter";

type Entry = { id: string; type: string; customType?: string; data?: unknown; targetId?: string; replacement?: { content: unknown } | null; firstKeptEntryId?: string; content?: unknown; usage?: unknown; provider?: string; message?: Record<string, unknown> & { role: string; timestamp: number } };
type Handler = (event: { messages: unknown[] }, ctx: unknown) => Promise<{ messages: unknown[] }>;
type Model = { provider: string; id: string; api: string; contextWindow: number; compat: object };

const START = Date.parse("2026-12-22T21:00:00Z");
const MODELS: Model[] = [
	{ provider: "openai-codex", id: "gpt-6.2", api: "r", contextWindow: 20_000, compat: { supportsMidConvoSystemMessages: true } },
	{ provider: "anthropic", id: "claude-opus-5-5", api: "a", contextWindow: 30_000, compat: { supportsMidConvoSystemMessages: true } },
	{ provider: "other", id: "gpt-5.4", api: "c", contextWindow: 20_000, compat: {} },
];

function random(seed: number) {
	let state = seed;
	const next = () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
	return { chance: (share: number) => next() < share, below: (most: number) => Math.floor(next() * most), pick: <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)] };
}

/** pi's projection in short: what the newest compaction kept, each entry as its newest edit leaves it. */
function projected(branch: readonly Entry[]): unknown[] {
	const compaction = branch.map((entry) => entry.type).lastIndexOf("compaction");
	const from = compaction < 0 ? 0 : branch.findIndex((entry) => entry.id === branch[compaction].firstKeptEntryId);
	const edits = new Map(branch.flatMap((entry) => (entry.type === "context_edit" ? [[entry.targetId, entry] as const] : [])));
	const messages = branch.slice(from).flatMap((entry, index) => {
		const message = entry.type === "message" ? entry.message : entry.type === "custom_message" ? { role: "custom", content: entry.content, timestamp: START + from + index } : undefined;
		const edit = edits.get(entry.id);
		if (!message) return [];
		return !edit ? [message] : edit.replacement ? [{ ...message, content: edit.replacement.content }] : [];
	});
	return compaction < 0 ? messages : [{ role: "compactionSummary", summary: "what happened so far", timestamp: (branch[compaction].data as { at: number }).at }, ...messages];
}

/** Every call's meter, stamp and count, from a handler that knows the branch only as `see` hands it over. */
function meter(stamps: boolean) {
	let handler: Handler = async () => ({ messages: [] });
	let written: { stamp: MeterStamp; cleaning?: boolean } | null = null;
	/** One object for the stamp's entry, as in pi's session: another one would make it another branch. */
	let entry: Entry[] = [];
	const ledger: RequestLedger = { last: null };
	const clock = { now: START };
	const stamp = async (branch: readonly unknown[], call?: CallCount, cleaning?: boolean) => {
		written = { stamp: meterStamp(branch, clock.now, START, 90, call), cleaning };
		entry = [{ id: `s${branch.length}`, type: "custom", customType: STAMP_ENTRY_TYPE, data: written.stamp }];
	};
	meterExtension({ subscriptions: () => new Set(["openai-codex"]), limits: () => ({ soft: 0.5, compactsAt: 0.9 }), before: () => ({ soft: 0.8, compactsAt: null }), ledger, ...(stamps ? { stamp } : {}) })({ on: (_: string, fn: Handler) => (handler = fn), getAllTools: () => [] } as never);
	return async (branch: readonly Entry[], model: Model, now: number, see: (branch: readonly Entry[]) => readonly Entry[]) => {
		clock.now = now;
		written = null;
		entry = [];
		const seen = see(branch);
		const { messages } = await handler({ messages: projected(seen) }, { model, sessionManager: { getBranch: () => [...seen, ...entry] } });
		const scales = seen.map(({ message }) => message && ledger.last?.scales.get(messageKey(message)));
		const plain = JSON.stringify([messages, written, { ...ledger.last, scales: undefined }, scales], (_key, value: unknown) => (value instanceof Map ? [...value] : value));
		return { plain, written: entry };
	};
}

/** A long chat's history, entry by entry. `call` runs before every reply, as pi asks the model. */
async function chat(seed: number, steps: number, call: (branch: readonly Entry[], model: Model, now: number) => Promise<Entry[]>): Promise<void> {
	const { chance, below, pick } = random(seed);
	let branch: Entry[] = [];
	let model = MODELS[0];
	let now = START;
	let made = 0;
	const add = (entry: Omit<Entry, "id">) => branch.push({ id: `e${made++}`, ...entry });
	const words = (most: number) => Array.from({ length: 1 + below(most) }, (_, n) => pick(["lorem", "файл", "readFile", "{ x: 12345 }", "\n", "日本"]) + n).join(" ");
	const say = (role: string, message: object = {}) => add({ type: "message", message: { role, content: words(40), ...message, timestamp: chance(0.03) ? now : (now += 1 + below(90_000)) } });
	say("system", { sections: { rules: words(100), dev3_notes: words(30) }, toolsAdded: [{ name: "bash", description: words(20), parameters: {} }] });
	say("user");
	for (let step = 0; step < steps; step++) {
		if (chance(0.04)) model = pick(MODELS);
		if (chance(0.05)) say("system", { content: "", sections: { [pick(["rules", "dev3_notes"])]: chance(0.2) ? null : words(80) } });
		if (chance(0.1)) say("user");
		if (chance(0.05)) add({ type: "custom_message", content: words(30) });
		if (chance(0.03)) add({ type: "custom", customType: STYLE_ENTRY_TYPE, data: { text: words(4) } });
		if (chance(0.04)) add({ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { soft: pick([0.3, 0.5, 0.8]), compactsAt: pick([null, 0.9]), repeat: chance(0.9) || undefined, words: pick([1, 3, 5, 7, 7]), ...(chance(0.3) ? { shown: 25_000, shownBefore: 20_000 } : {}), ...(chance(0.3) ? { before: { soft: 0.7, compactsAt: null } } : {}) } });
		if (chance(0.03)) add({ type: "usage", provider: pick(MODELS).provider, usage: { cost: { total: below(100) / 1_000 } } });
		branch.push(...(await call(branch, model, (now += 500))));
		const failed = chance(0.06);
		say("assistant", {
			content: [...(chance(0.3) ? [{ type: "thinking", thinking: words(20) }] : []), { type: "text", text: words(30) }, { type: "toolCall", name: "bash", arguments: { command: words(5) } }],
			provider: model.provider, model: model.id, stopReason: failed ? pick(["error", "aborted"]) : "toolUse",
			usage: chance(0.05) ? {} : { totalTokens: 4_000 + below(16_000), output: below(500), reasoning: chance(0.3) ? below(300) : 0, cost: { total: below(1_000) / 7_000 } },
		});
		if (failed) {
			add({ type: "context_edit", targetId: branch[branch.length - 1].id, replacement: null });
			continue;
		}
		const editable = branch.filter((entry) => entry.type === "message" && entry.message?.role !== "system");
		if (chance(0.15)) {
			// A cleanup: one batch over old and new entries, told by its tool's result.
			for (let n = below(6); n >= 0; n--) add({ type: "context_edit", targetId: chance(0.5) ? pick(editable.slice(-15)).id : pick(editable).id, replacement: chance(0.6) ? null : { content: words(5) } });
			say("toolResult", { toolName: pick(["context_edit", "context_fold"]), details: { drafts: [], freedTokens: below(3_000) } });
		} else say("toolResult", { toolName: pick(["bash", "context_list"]), content: words(chance(0.2) ? 1_500 : 100), details: { editableTokens: below(3_000), turns: [{ tokens: below(500) }] } });
		if (chance(0.02)) add({ type: "compaction", firstKeptEntryId: pick(editable.slice(-20)).id, data: { at: (now += 10) }, usage: { cost: { total: 0.01 } } });
		// The user edits an earlier message: the branch goes on from there.
		if (chance(0.015)) branch = branch.slice(0, Math.max(2, branch.length - below(60)));
	}
}

describe("the meter of a chat that grows", () => {
	for (const stamps of [true, false]) {
		it(`sends the same bytes as one that reads the whole branch anew on each call${stamps ? "" : ", without stamps"}`, async () => {
			for (let seed = 1; seed <= 4; seed++) {
				const growing = meter(stamps);
				let calls = 0;
				await chat(seed, 150, async (branch, model, now) => {
					const { plain, written } = await growing(branch, model, now, (entries) => entries);
					// Copied entries are unknown to every memory, as after a restart.
					const anew = await meter(stamps)(branch, model, now, (entries) => structuredClone(entries));
					expect(anew.plain === plain, `seed ${seed}, call ${calls}`).toBe(true);
					calls++;
					return written;
				});
				expect(calls).toBe(150);
			}
		}, 60_000);
	}

	it("does not go back to messages the request no longer holds", async () => {
		const growing = meter(true);
		let branch: readonly Entry[] = [];
		await chat(3, 300, async (at, _model, now) => {
			const { written } = await growing(at, MODELS[0], now, (entries) => entries);
			branch = [...at, ...written];
			return written;
		});
		const shown = new Set(projected(branch).map((message) => (message as { timestamp: number }).timestamp));
		const gone = branch.flatMap(({ message }) => (message && !shown.has(message.timestamp) ? [message] : []));
		let reads = 0;
		for (const message of gone) {
			for (const field of ["content", "usage"]) {
				const value = message[field];
				Object.defineProperty(message, field, { enumerable: true, get: () => (reads++, value) });
			}
		}
		await growing(branch, MODELS[0], START, (entries) => entries);
		expect(gone.length).toBeGreaterThan(200);
		// Only those the newest edits took out: their size comes off the last reading.
		expect(reads).toBeLessThan(10);
		await meter(true)(branch, MODELS[0], START, (entries) => [{ ...entries[0] }, ...entries.slice(1)]);
		expect(reads).toBeGreaterThan(200);
	}, 60_000);
});
