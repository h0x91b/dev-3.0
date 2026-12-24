import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { finalizeUsage, foldClaudeEntry, newUsageState, type UsageRecord, type UsageState } from "../rpc-handlers/agent-usage-parse";
import { openSqlite } from "../sqlite-open";
import { USAGE_HISTORY_FILE, USAGE_SOURCES, UsageHistoryStore } from "../usage-history-store";
import type { AgentUsageSource } from "../../shared/types";

let dir: string;
const opened: UsageHistoryStore[] = [];
const historyPath = () => join(dir, USAGE_HISTORY_FILE);
const v1Path = (source: AgentUsageSource) =>
	join(dir, source === "claude" || source === "codex" ? "agent-usage-history-v1.json" : `agent-usage-history-${source}-v1.json`);

function open(): UsageHistoryStore {
	const store = UsageHistoryStore.open(historyPath());
	opened.push(store);
	return store;
}

const AT = Date.parse("2026-10-20T12:00:00Z");
const record = (extra: Partial<UsageRecord> = {}, output = 10): UsageRecord => ({
	model: "gpt-6-sol", timestamp: AT,
	counts: { inputTokens: 100, outputTokens: output, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }, ...extra,
});
function batch(records: Record<string, UsageRecord>, superseded: string[] = []): UsageState {
	const state = newUsageState();
	for (const [key, value] of Object.entries(records)) state.records.set(key, value);
	for (const key of superseded) state.superseded.add(key);
	return state;
}
const all = (store: UsageHistoryStore, source: AgentUsageSource) => [...store.records(source)];
const report = (store: UsageHistoryStore, source: AgentUsageSource) => finalizeUsage({ records: { values: () => store.records(source) } }, source);
function writeV1(claude: Record<string, unknown>, superseded: string[] = [], codex: Record<string, unknown> = {}): string {
	const text = JSON.stringify({ version: 1, claude: Object.entries(claude), codex: Object.entries(codex), superseded: { claude: superseded, codex: [] } });
	writeFileSync(v1Path("claude"), text);
	return text;
}
function markPastWrite(path: string): number {
	const past = new Date("2020-01-01T00:00:00Z");
	utimesSync(path, past, past);
	return statSync(path).mtimeMs;
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "usage-history-")); });
afterEach(() => {
	for (const store of opened.splice(0)) store.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("UsageHistoryStore", () => {
	it("keeps every field of a record, for every source, across a reopen", () => {
		const full = record({ pricingModel: "gpt-6.1-sol", cumulativeScope: "s", billing: "api" });
		full.counts.cacheCreation5mInputTokens = 0;
		full.counts.cacheCreation1hInputTokens = 7;
		const first = open();
		for (const source of USAGE_SOURCES) first.merge(source, batch({ [`${source}:full`]: full, [`${source}:plain`]: record() }));
		const second = open();
		for (const source of USAGE_SOURCES) expect(all(second, source), source).toEqual([full, record()]);
	});

	it("leaves the file untouched when a batch brings nothing new", () => {
		const store = open();
		store.merge("codex", batch({ one: record() }, ["gone"]));
		const modifiedAt = markPastWrite(historyPath());
		store.merge("codex", batch({ one: record() }, ["gone"]));
		store.merge("codex", batch({}));
		expect(statSync(historyPath()).mtimeMs).toBe(modifiedAt);
	});

	it("replaces a streaming snapshot in place, without charging the response twice", () => {
		const store = open();
		const response = (output: number) => {
			const state = newUsageState();
			foldClaudeEntry(state, { type: "assistant", timestamp: "2026-10-20T12:00:00Z", requestId: "one",
				message: { id: "one", model: "claude-sonnet-4-6", content: "private conversation text", usage: { input_tokens: 1_000_000, output_tokens: output } } });
			return state;
		};
		store.merge("claude", response(10));
		store.merge("claude", batch({ later: record() }));
		store.merge("claude", response(1_000_000));
		expect(all(store, "claude").map((r) => r.counts.outputTokens)).toEqual([1_000_000, 10]);
		expect(readFileSync(historyPath()).includes("private conversation text")).toBe(false);
	});

	it("does not bring back a superseded record", () => {
		const store = open();
		store.merge("codex", batch({ echo: record() }));
		store.merge("codex", batch({ native: record() }, ["echo"]));
		store.merge("codex", batch({ echo: record() }));
		expect(all(store, "codex")).toHaveLength(1);
		// The same key of another source is another record.
		store.merge("claude", batch({ echo: record() }));
		expect(all(store, "claude")).toHaveLength(1);
	});

	it("keeps the first pricing identity and never forgets proven billing", () => {
		const store = open();
		store.merge("claude", batch({ one: record({ pricingModel: "gpt-6.1-sol", billing: "api" }) }));
		store.merge("claude", batch({ one: record({ pricingModel: "gpt-6-astra" }) }));
		expect(all(store, "claude")[0]).toMatchObject({ pricingModel: "gpt-6.1-sol", billing: "api" });
	});

	it("turns cumulative checkpoints into daily increments", () => {
		const store = open();
		const checkpoint = (day: string, input: number) => {
			const value = record({ timestamp: Date.parse(`${day}T12:00:00Z`), cumulativeScope: "session" });
			value.counts.inputTokens = input;
			return value;
		};
		store.merge("copilot", batch({ one: checkpoint("2026-10-31", 20) }));
		store.merge("copilot", batch({ two: checkpoint("2026-11-01", 30) }));
		expect(report(store, "copilot").days).toMatchObject([{ date: "2026-10-31", inputTokens: 20 }, { date: "2026-11-01", inputTokens: 10 }]);
	});

	it("remembers a transcript only together with its records", () => {
		const store = open();
		store.merge("claude", batch({ one: record() }), [["/a.jsonl", "1:2"]]);
		expect(store.transcriptStamp("/a.jsonl")).toBe("1:2");
		const broken = { ...record(), model: undefined as unknown as string };
		expect(() => store.merge("claude", batch({ two: record(), three: broken }), [["/b.jsonl", "3:4"]])).toThrow();
		expect(store.transcriptStamp("/b.jsonl")).toBeUndefined();
		expect(all(store, "claude")).toHaveLength(1);
	});

	it("shares the file with another app that has it open", () => {
		const [stable, canary] = [open(), open()];
		stable.merge("claude", batch({ one: record() }));
		canary.merge("claude", batch({ two: record() }));
		expect(all(stable, "claude")).toHaveLength(2);
	});

	it("refuses a newer schema or a file that is no database, and leaves it as it is", () => {
		const db = openSqlite(historyPath());
		db.exec("PRAGMA user_version = 99");
		db.close();
		const newer = readFileSync(historyPath());
		expect(() => UsageHistoryStore.open(historyPath())).toThrow(/schema 99/);
		expect(readFileSync(historyPath()).equals(newer)).toBe(true);
		writeFileSync(historyPath(), "not a database, but long enough to be looked at");
		expect(() => UsageHistoryStore.open(historyPath())).toThrow();
		expect(readFileSync(historyPath(), "utf8")).toContain("not a database");
	});
});

describe("importV1", () => {
	it("takes over every v1 file with the same totals, and leaves the files as they were", () => {
		const codex = { "codex-native:n": record({ billing: "subscription" }), "codex-legacy:l": record() };
		const claude = { "claude:a": record({ model: "claude-sonnet-4-6" }), "claude:b": record({ model: "openrouter/x", pricingModel: "gpt-6.1-sol" }) };
		const text = writeV1(claude, ["claude:gone"], codex);
		for (const source of USAGE_SOURCES.slice(2)) {
			writeFileSync(v1Path(source), JSON.stringify({ version: 1, records: [[`${source}:one`, record()]], superseded: [`${source}:gone`] }));
		}
		const store = open();
		expect(store.importV1(dir)).toEqual([]);
		expect(report(store, "claude")).toEqual(finalizeUsage(batch(claude), "claude"));
		expect(report(store, "codex")).toEqual(finalizeUsage(batch(codex), "codex"));
		for (const source of USAGE_SOURCES.slice(2)) expect(all(store, source), source).toEqual([record()]);
		store.merge("claude", batch({ "claude:gone": record(), "claude:new": record() }));
		expect(all(store, "claude")).toHaveLength(3);
		expect(readFileSync(v1Path("claude"), "utf8")).toBe(text);
	});

	it("imports again what an older app version wrote meanwhile, and only then", () => {
		writeV1({ one: record() });
		const store = open();
		store.importV1(dir);
		const modifiedAt = markPastWrite(historyPath());
		store.importV1(dir);
		expect(statSync(historyPath()).mtimeMs).toBe(modifiedAt);
		writeV1({ one: record({}, 500), two: record() });
		store.importV1(dir);
		expect(all(store, "claude").map((r) => r.counts.outputTokens)).toEqual([500, 10]);
	});

	it("prefers what v2 already knows over a stale v1 record", () => {
		const store = open();
		store.merge("claude", batch({ one: record({ billing: "subscription", pricingModel: "new" }, 50) }, ["echo"]));
		writeV1({ one: record({ billing: "api", pricingModel: "old" }, 10), echo: record() });
		store.importV1(dir);
		expect(all(store, "claude")).toEqual([record({ billing: "subscription", pricingModel: "new" }, 50)]);
	});

	it("reads a billing value a newer version invented as unknown", () => {
		writeV1({ one: { ...record(), billing: "credits" } });
		const store = open();
		expect(store.importV1(dir)).toEqual([]);
		expect(all(store, "claude")[0]).not.toHaveProperty("billing");
	});

	it("takes nothing from a v1 file it cannot fully read, and reports it", () => {
		const good = [["one", record()]];
		const bodies = [
			`{"version":1,"claude":${JSON.stringify(good)},"codex":[`,
			JSON.stringify({ version: 2, claude: good, codex: [] }),
			JSON.stringify({ claude: good, codex: [] }),
			JSON.stringify({ version: 1, claude: good }),
			JSON.stringify({ version: 1, claude: [...good, ["bad", { ...record(), cumulativeScope: {} }]], codex: [] }),
			JSON.stringify({ version: 1, claude: [...good, ["bad", { ...record(), counts: { inputTokens: -1 } }]], codex: [] }),
		];
		const store = open();
		for (const body of bodies) {
			writeFileSync(v1Path("claude"), body);
			expect(store.importV1(dir), body).toMatchObject([{ file: "agent-usage-history-v1.json" }]);
			expect(all(store, "claude"), body).toEqual([]);
			expect(readFileSync(v1Path("claude"), "utf8")).toBe(body);
		}
	});
});
