import { closeSync, fstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { isUsageBilling } from "../shared/agent-billing";
import type { TokenCounts } from "../shared/agent-pricing";
import type { AgentUsageSource } from "../shared/types";
import { combineUsageRecords, type UsageRecord, type UsageState } from "./rpc-handlers/agent-usage-parse";
import { isSqliteError, openSqlite, type SqliteDatabase, type SqliteStatement, type SqliteValue } from "./sqlite-open";
import { readHistoryV1 } from "./usage-history-v1-reader";

/**
 * Every usage record ever seen, updated row by row. The v1 JSON files beside it stay in
 * use by older app versions and are only read here; format, coexistence and sunset plan:
 * decisions/2026/12/24/usage-history-sqlite-off-main-thread.md
 */

export const USAGE_HISTORY_FILE = "agent-usage-history-v2.sqlite";
const SCHEMA_VERSION = 1;
const BUSY_TIMEOUT_MS = 120_000;
export const USAGE_SOURCES: readonly AgentUsageSource[] = ["claude", "codex", "gemini", "cursor", "copilot", "opencode", "pi", "omp"];

const COUNT_COLUMNS: ReadonlyArray<[keyof TokenCounts, string]> = [
	["inputTokens", "input"], ["outputTokens", "output"],
	["cacheCreationInputTokens", "cache_write"], ["cacheReadInputTokens", "cache_read"],
	["cacheCreation5mInputTokens", "cache_write_5m"], ["cacheCreation1hInputTokens", "cache_write_1h"],
];
const OPTIONAL_COUNTS = new Set<keyof TokenCounts>(["cacheCreation5mInputTokens", "cacheCreation1hInputTokens"]);
const VALUE_COLUMNS = ["model", "pricing_model", "scope", "billing", "timestamp", ...COUNT_COLUMNS.map(([, column]) => column)];

/** The v1 files and which source each of their arrays holds. */
const V1_FILES: ReadonlyArray<{ name: string; records: Record<string, AgentUsageSource>; superseded: Record<string, AgentUsageSource> }> = [
	{
		name: "agent-usage-history-v1.json",
		records: { claude: "claude", codex: "codex" },
		superseded: { "superseded.claude": "claude", "superseded.codex": "codex" },
	},
	...USAGE_SOURCES.filter((source) => source !== "claude" && source !== "codex").map((source) => ({
		name: `agent-usage-history-${source}-v1.json`, records: { records: source }, superseded: { superseded: source },
	})),
];

interface SourceStatements { get: SqliteStatement; insert: SqliteStatement; update: SqliteStatement; remove: SqliteStatement; all: SqliteStatement }

function toRow(record: UsageRecord): SqliteValue[] {
	return [
		record.model, record.pricingModel ?? null, record.cumulativeScope ?? null, record.billing ?? null, record.timestamp,
		...COUNT_COLUMNS.map(([key]) => record.counts[key] ?? null),
	];
}

function fromRow(row: Record<string, unknown>): UsageRecord {
	const counts = {} as TokenCounts;
	for (const [key, column] of COUNT_COLUMNS) if (row[column] !== null) counts[key] = row[column] as number;
	const record: UsageRecord = { model: row.model as string, timestamp: row.timestamp as number, counts };
	if (row.pricing_model) record.pricingModel = row.pricing_model as string;
	if (row.scope) record.cumulativeScope = row.scope as string;
	if (isUsageBilling(row.billing)) record.billing = row.billing;
	return record;
}

function sameRow(a: SqliteValue[], b: SqliteValue[]): boolean {
	return a.every((value, index) => value === b[index]);
}

function readV1Record(value: unknown): UsageRecord {
	const r = value as UsageRecord | null;
	if (!r || typeof r !== "object" || typeof r.model !== "string" || !Number.isFinite(r.timestamp) || !r.counts || typeof r.counts !== "object") {
		throw new Error("Invalid usage history record");
	}
	for (const [key] of COUNT_COLUMNS) {
		const n = r.counts[key];
		if (n === undefined && OPTIONAL_COUNTS.has(key)) continue;
		if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new Error("Invalid usage history count");
	}
	if (r.pricingModel !== undefined && typeof r.pricingModel !== "string") throw new Error("Invalid usage pricing identity");
	if (r.cumulativeScope !== undefined && (typeof r.cumulativeScope !== "string" || !r.cumulativeScope)) throw new Error("Invalid cumulative usage scope");
	return r;
}

export class UsageHistoryStore {
	private readonly statements = new Map<AgentUsageSource, SourceStatements>();
	private readonly meta: { get: SqliteStatement; set: SqliteStatement };
	private readonly transcripts: { get: SqliteStatement; set: SqliteStatement };
	private readonly superseded: { any: SqliteStatement; has: SqliteStatement; add: SqliteStatement };

	private constructor(private readonly db: SqliteDatabase) {
		db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
		db.exec("PRAGMA cache_size = -32768");
		this.transaction(() => this.createSchema());
		this.meta = {
			get: db.prepare("SELECT value FROM meta WHERE key = ?"),
			set: db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)"),
		};
		this.transcripts = {
			get: db.prepare("SELECT stamp FROM transcripts WHERE path = ?"),
			set: db.prepare("INSERT OR REPLACE INTO transcripts (path, stamp) VALUES (?, ?)"),
		};
		this.superseded = {
			any: db.prepare("SELECT 1 AS found FROM superseded WHERE source = ? LIMIT 1"),
			has: db.prepare("SELECT 1 AS found FROM superseded WHERE source = ? AND key = ?"),
			add: db.prepare("INSERT OR IGNORE INTO superseded (source, key) VALUES (?, ?)"),
		};
		const marks = VALUE_COLUMNS.map(() => "?").join(", ");
		for (const source of USAGE_SOURCES) {
			const table = `records_${source}`;
			this.statements.set(source, {
				get: db.prepare(`SELECT ${VALUE_COLUMNS.join(", ")} FROM ${table} WHERE key = ?`),
				insert: db.prepare(`INSERT INTO ${table} (${VALUE_COLUMNS.join(", ")}, key) VALUES (${marks}, ?)`),
				update: db.prepare(`UPDATE ${table} SET ${VALUE_COLUMNS.map((column) => `${column} = ?`).join(", ")} WHERE key = ?`),
				remove: db.prepare(`DELETE FROM ${table} WHERE key = ?`),
				all: db.prepare(`SELECT ${VALUE_COLUMNS.join(", ")} FROM ${table} ORDER BY seq`),
			});
		}
	}

	/** Throws when the file is corrupt, from a newer schema, or cannot be written. */
	static open(path: string): UsageHistoryStore {
		if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
		const db = openSqlite(path);
		try { return new UsageHistoryStore(db); }
		catch (error) { db.close(); throw error; }
	}

	close(): void {
		this.db.close();
	}

	/** Stamp under which this transcript's records were stored, if they were. */
	transcriptStamp(path: string): string | undefined {
		return this.transcripts.get.get(path)?.stamp as string | undefined;
	}

	/** Every record of a source in first-seen order, streamed. */
	*records(source: AgentUsageSource): Generator<UsageRecord> {
		for (const row of this.statements.get(source)!.all.iterate()) yield fromRow(row);
	}

	/** Adds a batch of folded records, and marks `transcripts` (path, stamp) as fully stored, all or nothing. */
	merge(source: AgentUsageSource, batch: Pick<UsageState, "records" | "superseded">, transcripts: ReadonlyArray<[string, string]> = []): void {
		if (batch.records.size === 0 && batch.superseded.size === 0 && transcripts.length === 0) return;
		this.transaction(() => {
			this.supersede(source, batch.superseded);
			const skip = this.supersededLookup(source);
			for (const [key, record] of batch.records) {
				if (!skip(key)) this.store(source, key, (stored) => combineUsageRecords(key, stored, record));
			}
			for (const [path, stamp] of transcripts) this.transcripts.set.run(path, stamp);
		});
	}

	/** Takes over v1 files that are new or changed since they were last imported. Returns the ones it could not read. */
	importV1(dir: string): Array<{ file: string; error: string }> {
		const failed: Array<{ file: string; error: string }> = [];
		for (const file of V1_FILES) {
			let fd: number;
			try { fd = openSync(join(dir, file.name), "r"); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed.push({ file: file.name, error: String(error) });
				continue;
			}
			try {
				const stat = fstatSync(fd);
				const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
				const imported = () => this.meta.get.get(`v1:${file.name}`)?.value === stamp;
				if (imported()) continue;
				this.transaction(() => {
					if (imported()) return;
					this.importV1File(fd, file);
					this.meta.set.run(`v1:${file.name}`, stamp);
				});
			} catch (error) {
				if (isSqliteError(error)) throw error;
				failed.push({ file: file.name, error: String(error) });
			} finally {
				closeSync(fd);
			}
		}
		return failed;
	}

	private importV1File(fd: number, file: (typeof V1_FILES)[number]): void {
		const missing = new Set(Object.keys(file.records));
		let version: unknown;
		for (const part of readHistoryV1(fd)) {
			if (!("values" in part)) {
				version = part.value;
				if (version !== 1) break;
				continue;
			}
			const source = file.records[part.path];
			if (source) {
				missing.delete(part.path);
				const skip = this.supersededLookup(source);
				for (const pair of part.values) {
					if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string") throw new Error("Invalid usage history identity");
					const [key, value] = pair as [string, unknown];
					const old = readV1Record(value);
					// The stored record is the newer side: it is merged onto the v1 one, and its identity stands.
					if (!skip(key)) this.store(source, key, (stored) => stored ? {
						...combineUsageRecords(key, old, stored),
						pricingModel: stored.pricingModel ?? old.pricingModel,
						cumulativeScope: stored.cumulativeScope ?? old.cumulativeScope,
					} : combineUsageRecords(key, undefined, old));
				}
				continue;
			}
			const supersededSource = file.superseded[part.path];
			if (!supersededSource) continue;
			if (part.values.some((key) => typeof key !== "string")) throw new Error("Invalid superseded usage identities");
			this.supersede(supersededSource, part.values as string[]);
		}
		if (version !== 1) throw new Error("Unsupported usage history version");
		if (missing.size > 0) throw new Error("Invalid usage history source");
	}

	private supersede(source: AgentUsageSource, keys: Iterable<string>): void {
		const { remove } = this.statements.get(source)!;
		for (const key of keys) {
			// Already superseded: its record went then, and none has been stored since.
			if (Number(this.superseded.add.run(source, key).changes) > 0) remove.run(key);
		}
	}

	private supersededLookup(source: AgentUsageSource): (key: string) => boolean {
		if (!this.superseded.any.get(source)) return () => false;
		return (key) => !!this.superseded.has.get(source, key);
	}

	private store(source: AgentUsageSource, key: string, combine: (stored: UsageRecord | undefined) => UsageRecord): void {
		const { get, insert, update } = this.statements.get(source)!;
		const row = get.get(key);
		if (!row) {
			insert.run(...toRow(combine(undefined)), key);
			return;
		}
		const stored = fromRow(row);
		const next = toRow(combine(stored));
		if (!sameRow(toRow(stored), next)) update.run(...next, key);
	}

	private transaction(work: () => void): void {
		// IMMEDIATE: a transaction that starts by reading and then writes fails at once, instead of waiting, when another app holds the file.
		this.db.exec("BEGIN IMMEDIATE");
		try {
			work();
			this.db.exec("COMMIT");
		} catch (error) {
			try { this.db.exec("ROLLBACK"); } catch { /* SQLite already rolled back, e.g. on a full disk */ }
			throw error;
		}
	}

	private createSchema(): void {
		const version = Number(this.db.prepare("PRAGMA user_version").get()?.user_version);
		if (version > SCHEMA_VERSION) throw new Error(`Unsupported usage history schema ${version}`);
		if (version === SCHEMA_VERSION) return;
		this.db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID");
		this.db.exec("CREATE TABLE transcripts (path TEXT PRIMARY KEY, stamp TEXT NOT NULL) WITHOUT ROWID");
		this.db.exec("CREATE TABLE superseded (source TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (source, key)) WITHOUT ROWID");
		for (const source of USAGE_SOURCES) {
			this.db.exec(`CREATE TABLE records_${source} (
				seq INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, model TEXT NOT NULL, pricing_model TEXT, scope TEXT, billing TEXT,
				timestamp INTEGER NOT NULL, ${COUNT_COLUMNS.map(([, column]) => `${column} INTEGER`).join(", ")})`);
		}
		this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
	}
}
