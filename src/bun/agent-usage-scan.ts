import { createHash } from "node:crypto";
import { readdirSync, statSync, type Dirent, type Stats } from "node:fs";
import { join } from "node:path";
import { catalogProviderForWireName, nativeModelIdForWireName, type ModelCatalog } from "../shared/model-catalog";
import type { AgentUsageReport, AgentUsageSource } from "../shared/types";
import { createPricingResolver, type PricingRates } from "./agent-pricing-resolver";
import { finalizeUsage, newUsageState, type UsageRecord, type UsageState } from "./rpc-handlers/agent-usage-parse";
import { isSqliteError } from "./sqlite-open";
import { queryReadonlySqlite } from "./sqlite-readonly";
import { collectCopilotUsage } from "./usage-collectors/copilot";
import { collectCursorUsage } from "./usage-collectors/cursor";
import { collectGeminiUsage } from "./usage-collectors/gemini";
import { collectOpenCodeUsage } from "./usage-collectors/opencode";
import { collectPiUsage } from "./usage-collectors/pi";
import { USAGE_HISTORY_FILE, USAGE_SOURCES, UsageHistoryStore } from "./usage-history-store";
import { claudeFormat, CODEX_FORMAT, foldTranscript, launchedOnApiKey, type TranscriptFormat } from "./usage-transcripts";

/** Raise when folding learns something new, so files already in the history are read again. */
const FOLD_VERSION = 1;
/** Folded records held before they go to the history. */
const FLUSH_RECORDS = 20_000;

/** Everything a scan needs from the host thread, as plain data a worker can be handed. */
export interface AgentUsageScanJob {
	/** Transcripts last written before this are not read; -Infinity reads all. */
	notBefore: number;
	dev3Home: string;
	home: string;
	claudeRoots: string[];
	codexStores: string[];
	copilotHome: string;
	openCode: { databases: string[]; authFile: string };
	piRoots: string[];
	ompRoots: string[];
	apiKeySessions: ReadonlySet<string>;
	catalog: ModelCatalog;
	rates: PricingRates;
}

export interface AgentUsageScanWarning { message: string; extra: Record<string, unknown> }

export interface AgentUsageScanResult {
	report: AgentUsageReport;
	stats: { claudeFiles: number; codexFiles: number; claudeRead: number; codexRead: number };
	warnings: AgentUsageScanWarning[];
}

/** Recursively collect every *.jsonl transcript under a store. Never throws. */
export function collectTranscriptFiles(dir: string, out: string[], codex = false): void {
	let entries: Dirent[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return; // missing / unreadable dir → graceful absence
	}
	for (const entry of entries) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) collectTranscriptFiles(full, out, codex);
		else if (entry.isFile() && entry.name.endsWith(".jsonl") && (!codex || entry.name.startsWith("rollout-"))) out.push(full);
	}
}

/** Brings the usage history up to date with the agents' logs and reports all of it. */
export async function executeAgentUsageScan(job: AgentUsageScanJob): Promise<AgentUsageScanResult> {
	const warnings: AgentUsageScanWarning[] = [];
	try {
		return await scanInto(join(job.dev3Home, USAGE_HISTORY_FILE), job, warnings);
	} catch (error) {
		// Leave an unreadable, newer or unwritable history as it is; v1 and the live logs still make a report.
		warnings.push({ message: "Usage history unavailable; reporting without it", extra: { error: String(error) } });
		return await scanInto(":memory:", job, warnings);
	}
}

async function scanInto(historyPath: string, job: AgentUsageScanJob, warnings: AgentUsageScanWarning[]): Promise<AgentUsageScanResult> {
	const store = UsageHistoryStore.open(historyPath);
	try {
		for (const { file, error } of store.importV1(job.dev3Home)) {
			warnings.push({ message: "Older usage history not imported", extra: { file, error } });
		}
		const stats = await foldLogs(store, job, warnings);
		return { report: buildReport(store, job), stats, warnings };
	} finally {
		store.close();
	}
}

async function foldLogs(store: UsageHistoryStore, job: AgentUsageScanJob, warnings: AgentUsageScanWarning[]): Promise<AgentUsageScanResult["stats"]> {
	const { catalog } = job;
	const stampBilling = (usage: UsageRecord) => {
		const native = nativeModelIdForWireName(catalog, usage.model);
		if (native) usage.pricingModel = native;
		// A routed model is paid with the provider's key, unless the provider is a tracked plan.
		const provider = catalogProviderForWireName(catalog, usage.model);
		if (provider) usage.billing = provider.usageSource ? "subscription" : "api";
	};
	const flush = (source: AgentUsageSource, state: UsageState, transcripts: Array<[string, string]> = []) => {
		for (const usage of state.records.values()) stampBilling(usage);
		store.merge(source, state, transcripts);
		state.records.clear();
		state.superseded.clear();
		transcripts.length = 0;
	};

	// Records get their catalog pricing identity only when read, so a catalog change rereads everything. Hashed: it names the user's providers.
	const foldStamp = createHash("sha256").update(JSON.stringify([FOLD_VERSION, catalog])).digest("hex").slice(0, 16);
	const foldFiles = async (source: AgentUsageSource, files: string[], format: TranscriptFormat, extraStamp: (file: string) => string = () => "") => {
		const state = newUsageState();
		const folded: Array<[string, string]> = [];
		const flushWhenFull = () => { if (state.records.size + state.superseded.size >= FLUSH_RECORDS) flush(source, state, folded); };
		let read = 0;
		for (const file of files) {
			let stat: Stats;
			try { stat = statSync(file); } catch { continue; }
			// A transcript is only ever appended to, so its records are no newer than its mtime.
			if (stat.mtimeMs < job.notBefore) continue;
			const stamp = `${stat.size}:${stat.mtimeMs}:${foldStamp}${extraStamp(file)}`;
			if (store.transcriptStamp(file) === stamp) continue;
			read++;
			try {
				await foldTranscript(file, state, format, flushWhenFull);
				folded.push([file, stamp]);
			} catch (error) {
				if (isSqliteError(error)) throw error;
				warnings.push({ message: "getAgentUsage: read failed (skipped)", extra: { file, error: String(error) } });
			}
			flushWhenFull();
		}
		flush(source, state, folded);
		return read;
	};

	const claudeFiles: string[] = [];
	for (const root of job.claudeRoots) collectTranscriptFiles(root, claudeFiles);
	// API-profile billing is stamped when a file is read, so a file entering or leaving that set is reread.
	const claudeRead = await foldFiles("claude", claudeFiles, claudeFormat(job.apiKeySessions), (file) => launchedOnApiKey(file, job.apiKeySessions) ? ":api" : "");
	const codexFiles: string[] = [];
	for (const root of job.codexStores) collectTranscriptFiles(root, codexFiles, true);
	const codexRead = await foldFiles("codex", codexFiles, CODEX_FORMAT);

	const collectors: Array<[AgentUsageSource, (state: UsageState) => void]> = [
		["gemini", (state) => collectGeminiUsage(state, job.home)],
		["cursor", (state) => collectCursorUsage(state, job.dev3Home)],
		["copilot", (state) => collectCopilotUsage(state, job.copilotHome)],
		["opencode", (state) => collectOpenCodeUsage(state, job.openCode.databases, queryReadonlySqlite, job.openCode.authFile,
			(db, error) => warnings.push({ message: "OpenCode usage store unreadable (skipped)", extra: { db, error: String(error) } }))],
		["pi", (state) => collectPiUsage(state, "pi", job.piRoots)],
		["omp", (state) => collectPiUsage(state, "omp", job.ompRoots)],
	];
	for (const [source, collect] of collectors) {
		const state = newUsageState();
		try { collect(state); }
		catch (error) { warnings.push({ message: "Agent usage source unavailable", extra: { source, error: String(error) } }); }
		flush(source, state);
	}
	return { claudeFiles: claudeFiles.length, codexFiles: codexFiles.length, claudeRead, codexRead };
}

function buildReport(store: UsageHistoryStore, job: AgentUsageScanJob): AgentUsageReport {
	// A routed session's transcript names the catalog wire name, which the rate
	// table has never heard of; price it as the provider's own model instead.
	const pricingId = (model: string) => nativeModelIdForWireName(job.catalog, model) ?? model;
	const resolveRate = memoize(createPricingResolver(job.rates));
	const models = new Set<string>();
	const reports = USAGE_SOURCES.map((source) => {
		const values = function* () {
			for (const usage of store.records(source)) {
				models.add(usage.model);
				yield usage;
			}
		};
		return finalizeUsage({ records: { values } }, source, pricingId, resolveRate);
	});
	const days = reports.flatMap((report) => report.days).sort(
		(a, b) => a.startMs - b.startMs || a.source.localeCompare(b.source),
	);
	return { days, generatedAt: new Date().toISOString(), hasUnpricedModels: reports.some((report) => report.hasUnpriced), models: [...models].sort() };
}

function memoize<T>(resolve: (key: string) => T): (key: string) => T {
	const known = new Map<string, T>();
	return (key) => {
		if (!known.has(key)) known.set(key, resolve(key));
		return known.get(key)!;
	};
}
