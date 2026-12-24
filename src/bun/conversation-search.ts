import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { readTranscriptWindow } from "./transcript-window";
import { homedir } from "node:os";
import { dirname } from "node:path";
import type { TaskStatus } from "../shared/types";
import { withoutTopicLine } from "../shared/harness-answer-topics";
import { harnessTaskDataDir, type StorageProject } from "../shared/project-storage";
import { DEV3_AGENT_ID } from "../shared/dev3-agent";
import { hideRemovedWords } from "./harness/discussion-erase";
import { isHarnessSessionFile } from "./harness/ledger";
import { storedImageOf } from "./harness/stored-images";
import { claudeConfigDirs, codexSessionRoots } from "./agent-store-roots";
import {
	bm25Score,
	CLAUDE_STORE_NAME_MAX,
	claudeEncodePath,
	claudeProjectsDir,
	computeExclusionSet,
	countTermFrequencies,
	countWords,
	DEFAULT_SEARCH_STATUSES,
	findClaudeStoreName,
	idf,
	META_FIELD_BOOST,
	rankMatches,
	reconstructWorktreePath,
	recencyMultiplier,
	tokenizeQuery,
	type ConversationMatch,
} from "../shared/conversation-search-core";
import { unwrapUserQuery } from "../shared/conversation-parsers";

/**
 * Filesystem engine for searching past task conversations.
 *
 * The searchable corpus is each agent's transcript store (NOT the worktree,
 * which is deleted when a task is completed/cancelled). Transcripts survive in
 * the agent's own data dir, keyed by the worktree cwd, so we reconstruct that
 * path from the project slug + task short id and map it back to a dev3 task.
 *
 * Only agents whose store is cwd-keyed (and thus mappable to a single task —
 * required for variant isolation) can be searched. Claude is implemented; other
 * agents register here as their layouts become mappable.
 */

const MAX_SNIPPETS_PER_TASK = 3;
const SNIPPET_WINDOW = 140;
/** Max bytes read to recover a session-header line (codex SessionMeta is the first line). */
const HEADER_READ_BYTES = 64 * 1024;

/** worktree cwd → transcript file paths, built once per search for non-path-keyed stores. */
type WorktreeIndex = Map<string, string[]>;

interface TranscriptLocator {
	kind: string;
	/**
	 * Optional one-time scan returning a worktree-path → files index. Used by
	 * stores that are NOT derivable from the worktree path (codex date-buckets,
	 * gemini aliased dirs). Returns null for path-keyed stores (claude).
	 */
	buildIndex?(home: string): WorktreeIndex | null;
	/**
	 * Transcript files for one worktree path (may use the prebuilt index). `task` is set by the search, for a store
	 * keyed by task instead of path (dev3's own conversation folder).
	 */
	filesForWorktree(worktreePath: string, home: string, index: WorktreeIndex | null, task?: TaskStoreContext): string[];
	/** Parse a transcript file into searchable message texts (one unit per message). */
	extractUnits(filePath: string): string[];
}

/** What locates a task-keyed store: the task, its project, and the dev3 home that holds its data. */
interface TaskStoreContext {
	taskId: string;
	agentId: string | null;
	project: StorageProject;
	dev3Home: string;
}

// ---- shared fs helpers ----

function jsonlFilesIn(dir: string): string[] {
	if (!existsSync(dir)) return [];
	try {
		return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => `${dir}/${f}`);
	} catch {
		return [];
	}
}

/** Whole up to the read budget, head + tail above it: a multi-GB rollout must not reach `readFileSync`. */
function readFileSafe(path: string): string | null {
	try {
		return readTranscriptWindow(path).text;
	} catch {
		return null;
	}
}

/** Read just the first line of a (possibly large) file without loading it whole. */
function readFirstLine(path: string): string | null {
	let fd: number | null = null;
	try {
		fd = openSync(path, "r");
		const buf = Buffer.alloc(HEADER_READ_BYTES);
		const bytes = readSync(fd, buf, 0, HEADER_READ_BYTES, 0);
		const text = buf.toString("utf-8", 0, bytes);
		const nl = text.indexOf("\n");
		return nl === -1 ? text : text.slice(0, nl);
	} catch {
		return null;
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				/* ignore */
			}
		}
	}
}

function textFromBlocks(content: unknown, wanted: (type: string) => boolean): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const b = block as Record<string, unknown>;
		const type = typeof b.type === "string" ? b.type : "text";
		if (wanted(type) && typeof b.text === "string") parts.push(b.text);
	}
	return parts.join("\n");
}

// ---- claude: path-keyed under <config-dir>/projects/<encoded-cwd> ----

/**
 * Every Claude transcript directory for one working directory — the home store
 * plus each dev3 agent account. Exported because import discovery needs the same
 * set: a conversation that ran under a second account is history all the same.
 */
export function claudeTranscriptDirs(workingDir: string, home: string): string[] {
	return claudeConfigDirs(home).map((configDir) => claudeStoreDir(claudeProjectsDir(configDir), workingDir));
}

/**
 * The on-disk store for `workingDir` under one `projects/` dir. Lists the dir only
 * when the exact name is missing and was cut, to try the hash-agnostic match.
 */
export function claudeStoreDir(projectsDir: string, workingDir: string): string {
	const encoded = claudeEncodePath(workingDir);
	const exact = `${projectsDir}/${encoded}`;
	if (encoded.length <= CLAUDE_STORE_NAME_MAX || existsSync(exact)) return exact;
	let names: string[];
	try {
		names = readdirSync(projectsDir);
	} catch {
		return exact;
	}
	const name = findClaudeStoreName(names, workingDir);
	return name ? `${projectsDir}/${name}` : exact;
}

const claudeLocator: TranscriptLocator = {
	kind: "claude",
	filesForWorktree(worktreePath, home) {
		return claudeTranscriptDirs(worktreePath, home).flatMap(jsonlFilesIn);
	},
	extractUnits(filePath) {
		const content = readFileSafe(filePath);
		if (!content) return [];
		const units: string[] = [];
		for (const line of content.split("\n")) {
			if (!line.trim()) continue;
			let obj: Record<string, unknown>;
			try {
				obj = JSON.parse(line) as Record<string, unknown>;
			} catch {
				continue;
			}
			if (obj.type !== "user" && obj.type !== "assistant") continue;
			const message = obj.message as Record<string, unknown> | undefined;
			if (!message) continue;
			const text = textFromBlocks(message.content, (t) => t === "text" || t === "thinking");
			if (text.trim()) units.push(text);
		}
		return units;
	},
};

// ---- codex: date-bucketed rollouts; cwd lives in the SessionMeta header line ----

/** The cwd a Codex rollout ran in, from its SessionMeta header; null when unreadable. */
export function codexRolloutCwd(file: string): string | null {
	const header = readFirstLine(file);
	if (!header) return null;
	try {
		const cwd = ((JSON.parse(header) as Record<string, unknown>).payload as Record<string, unknown> | undefined)?.cwd;
		return typeof cwd === "string" ? cwd : null;
	} catch {
		return null;
	}
}

const codexLocator: TranscriptLocator = {
	kind: "codex",
	buildIndex(home) {
		const index: WorktreeIndex = new Map();
		let scanned = false;
		for (const root of codexSessionRoots(home)) {
			let entries: string[];
			try {
				entries = readdirSync(root, { recursive: true }) as string[];
			} catch {
				continue;
			}
			scanned = true;
			for (const rel of entries) {
				if (!rel.endsWith(".jsonl")) continue;
				const file = `${root}/${rel}`;
				const cwd = codexRolloutCwd(file);
				if (cwd === null) continue;
				const list = index.get(cwd);
				if (list) list.push(file);
				else index.set(cwd, [file]);
			}
		}
		return scanned ? index : null;
	},
	filesForWorktree(worktreePath, _home, index) {
		return index?.get(worktreePath) ?? [];
	},
	extractUnits(filePath) {
		const content = readFileSafe(filePath);
		if (!content) return [];
		const units: string[] = [];
		for (const line of content.split("\n")) {
			if (!line.trim()) continue;
			let payload: Record<string, unknown> | undefined;
			try {
				payload = (JSON.parse(line) as Record<string, unknown>).payload as Record<string, unknown> | undefined;
			} catch {
				continue;
			}
			if (!payload || payload.type !== "message") continue;
			const role = payload.role;
			if (role !== "user" && role !== "assistant") continue; // skip "developer" (injected boilerplate)
			const text = textFromBlocks(payload.content, (t) => t === "input_text" || t === "output_text" || t === "text");
			if (text.trim()) units.push(text);
		}
		return units;
	},
};

// ---- gemini: aliased dirs under ~/.gemini/tmp/<alias>; real cwd in .project_root ----

const geminiLocator: TranscriptLocator = {
	kind: "gemini",
	buildIndex(home) {
		const root = `${home}/.gemini/tmp`;
		if (!existsSync(root)) return null;
		const index: WorktreeIndex = new Map();
		let aliases: string[];
		try {
			aliases = readdirSync(root);
		} catch {
			return null;
		}
		for (const alias of aliases) {
			const projectRoot = readFileSafe(`${root}/${alias}/.project_root`)?.trim();
			if (!projectRoot) continue;
			const chatsDir = `${root}/${alias}/chats`;
			if (!existsSync(chatsDir)) continue;
			let files: string[];
			try {
				files = readdirSync(chatsDir).filter((f) => f.endsWith(".json")).map((f) => `${chatsDir}/${f}`);
			} catch {
				continue;
			}
			if (files.length === 0) continue;
			const list = index.get(projectRoot);
			if (list) list.push(...files);
			else index.set(projectRoot, files);
		}
		return index;
	},
	filesForWorktree(worktreePath, _home, index) {
		return index?.get(worktreePath) ?? [];
	},
	extractUnits(filePath) {
		const content = readFileSafe(filePath);
		if (!content) return [];
		let parsed: Record<string, unknown>;
		try {
			parsed = JSON.parse(content) as Record<string, unknown>;
		} catch {
			return [];
		}
		const messages = parsed.messages;
		if (!Array.isArray(messages)) return [];
		const units: string[] = [];
		for (const msg of messages) {
			if (!msg || typeof msg !== "object") continue;
			const m = msg as Record<string, unknown>;
			const type = m.type;
			if (type !== "user" && type !== "gemini" && type !== "model" && type !== "assistant") continue;
			const text = textFromBlocks(m.content, () => true);
			if (text.trim()) units.push(text);
		}
		return units;
	},
};

// ---- cursor: ~/.cursor/projects/<dir>/agent-transcripts/<id>/<id>.jsonl; <dir> → cwd
// via its `.workspace-trusted` (decisions/2026/10/20/cursor-agent-transcripts.md) ----

function cursorProjectDirName(worktreePath: string): string {
	return worktreePath.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function cursorTranscriptsIn(projectDir: string): string[] {
	const root = `${projectDir}/agent-transcripts`;
	if (!existsSync(root)) return [];
	try {
		return readdirSync(root).flatMap((session) => jsonlFilesIn(`${root}/${session}`));
	} catch {
		return [];
	}
}

const cursorLocator: TranscriptLocator = {
	kind: "cursor",
	buildIndex(home) {
		const root = `${home}/.cursor/projects`;
		let dirs: string[];
		try {
			dirs = readdirSync(root);
		} catch {
			return null;
		}
		const index: WorktreeIndex = new Map();
		for (const dir of dirs) {
			const trusted = readFileSafe(`${root}/${dir}/.workspace-trusted`);
			if (!trusted) continue;
			let workspacePath: unknown;
			try {
				workspacePath = (JSON.parse(trusted) as Record<string, unknown>).workspacePath;
			} catch {
				continue;
			}
			if (typeof workspacePath !== "string") continue;
			const list = index.get(workspacePath);
			if (list) list.push(`${root}/${dir}`);
			else index.set(workspacePath, [`${root}/${dir}`]);
		}
		return index;
	},
	filesForWorktree(worktreePath, home, index) {
		const dirs = new Set(index?.get(worktreePath) ?? []);
		// The encoding is lossy, so a derived dir that names its own workspace is left to the index.
		const derived = `${home}/.cursor/projects/${cursorProjectDirName(worktreePath)}`;
		if (!existsSync(`${derived}/.workspace-trusted`)) dirs.add(derived);
		return [...dirs].flatMap(cursorTranscriptsIn);
	},
	extractUnits(filePath) {
		const content = readFileSafe(filePath);
		if (!content) return [];
		const units: string[] = [];
		for (const line of content.split("\n")) {
			if (!line.trim()) continue;
			let obj: Record<string, unknown>;
			try {
				obj = JSON.parse(line) as Record<string, unknown>;
			} catch {
				continue;
			}
			if (obj.role !== "user" && obj.role !== "assistant") continue;
			const blocks = textFromBlocks((obj.message as Record<string, unknown> | undefined)?.content, (t) => t === "text");
			const text = obj.role === "user" ? unwrapUserQuery(blocks) : blocks;
			if (text.trim()) units.push(text);
		}
		return units;
	},
};

// ---- dev3's own dumps: <task container>/conversations, written when a task goes
// terminal. The only copy that outlives both the worktree and Claude's own
// retention window, which is exactly the case search exists for. ----

const dumpLocator: TranscriptLocator = {
	kind: "dev3-dump",
	filesForWorktree(worktreePath) {
		const container = worktreePath.slice(0, worktreePath.lastIndexOf("/"));
		if (!container) return [];
		const dir = `${container}/conversations`;
		if (!existsSync(dir)) return [];
		try {
			return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => `${dir}/${f}`);
		} catch {
			return [];
		}
	},
	extractUnits(filePath) {
		const content = readFileSafe(filePath);
		if (!content) return [];
		let dump: { turns?: { events?: { kind?: string; text?: unknown }[] }[] };
		try {
			dump = JSON.parse(content) as typeof dump;
		} catch {
			return [];
		}
		const units: string[] = [];
		for (const turn of dump.turns ?? []) {
			for (const event of turn.events ?? []) {
				if (event.kind !== "message" && event.kind !== "thinking") continue;
				if (typeof event.text === "string" && event.text.trim()) units.push(event.text);
			}
		}
		return units;
	},
};

/** The words of a message, without the sentence that stands for an image kept in a file. */
const withoutStoredImages = (content: unknown) => (Array.isArray(content) ? content.filter((block) => !storedImageOf(block)) : content);

// ---- dev3: pi's session in the task's conversation folder, <projectDataDir>/harness/<taskId>/<time>_dev3-<taskId>.jsonl ----

const dev3Locator: TranscriptLocator = {
	kind: "dev3",
	filesForWorktree(_worktreePath, _home, _index, task) {
		if (!task || task.agentId !== DEV3_AGENT_ID) return [];
		return jsonlFilesIn(harnessTaskDataDir(task.dev3Home, task.project, task.taskId)).filter((file) => isHarnessSessionFile(file, task.taskId));
	},
	extractUnits(filePath) {
		const content = readFileSafe(filePath);
		if (!content) return [];
		const units: string[] = [];
		const shown = hideRemovedWords(dirname(filePath));
		for (const line of content.split("\n")) {
			if (!line.trim()) continue;
			let entry: { type?: unknown; message?: { role?: unknown; content?: unknown } };
			try {
				entry = JSON.parse(line) as typeof entry;
			} catch {
				continue;
			}
			const role = entry.message?.role;
			if (entry.type !== "message" || (role !== "user" && role !== "assistant")) continue;
			const text = textFromBlocks(withoutStoredImages(entry.message?.content), (type) => type === "text");
			const kept = role === "user" ? shown(text) : withoutTopicLine(text);
			if (kept.trim()) units.push(kept);
		}
		return units;
	},
};

/** Registered locators — every agent whose store maps to a single task (variant isolation). */
const LOCATORS: TranscriptLocator[] = [claudeLocator, codexLocator, cursorLocator, geminiLocator, dumpLocator, dev3Locator];

/** One transcript file found on disk, tagged with the agent whose store held it. */
export interface TranscriptFile {
	kind: string;
	path: string;
}

/**
 * Every transcript file belonging to one worktree, across all locators. Shared
 * with the conversation parser so discovery lives in exactly one place — a new
 * locator here is immediately visible to both search and parsing.
 */
export function transcriptFilesForWorktree(worktreePath: string, home: string = homedir()): TranscriptFile[] {
	const found: TranscriptFile[] = [];
	for (const locator of LOCATORS) {
		const index = locator.buildIndex ? locator.buildIndex(home) : null;
		for (const path of locator.filesForWorktree(worktreePath, home, index)) {
			found.push({ kind: locator.kind, path });
		}
	}
	return found;
}

export interface EngineTask {
	id: string;
	title?: string | null;
	description?: string | null;
	/** Agent-written overview (sticky-note summary). */
	overview?: string | null;
	/** User-edited overview override. */
	userOverview?: string | null;
	/** Note contents — curated, survive worktree destruction. */
	notes?: string[];
	/** Historical title/overview snapshots (flattened), so renamed tasks stay findable. */
	historyTexts?: string[];
	status: TaskStatus;
	groupId: string | null;
	agentId: string | null;
	/** Where the task dir was created; absent means `~/.dev3.0`. */
	taskDirLocation?: "project";
	worktreePath?: string | null;
}

export interface SearchConversationsParams {
	query: string;
	/** All tasks of the project being searched (used for ranking + exclusion). */
	tasks: EngineTask[];
	/** The project being searched; its storage root decides where task dirs sit. */
	project: StorageProject;
	/** Current task id — always excluded from results. */
	currentTaskId: string | null;
	/** Current task's groupId — all siblings sharing it are excluded. */
	currentGroupId: string | null;
	/** Statuses to search; defaults to terminal (completed + cancelled). */
	statuses?: TaskStatus[];
	limit?: number;
	home?: string;
	dev3Home?: string;
	nowMs?: number;
}

function buildSnippet(text: string, tokens: string[]): string | null {
	const lower = text.toLowerCase();
	let idx = -1;
	for (const token of tokens) {
		const found = lower.indexOf(token);
		if (found !== -1 && (idx === -1 || found < idx)) idx = found;
	}
	if (idx === -1) return null;
	const start = Math.max(0, idx - Math.floor(SNIPPET_WINDOW / 3));
	const end = Math.min(text.length, start + SNIPPET_WINDOW);
	let snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
	if (start > 0) snippet = `…${snippet}`;
	if (end < text.length) snippet = `${snippet}…`;
	return snippet;
}

/** Stable key for a matched line, used to detect boilerplate recurring across tasks. */
function lineKey(text: string): string {
	return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

interface MatchedLine {
	hits: number;
	snippet: string;
}

interface TaskAggregate {
	task: EngineTask;
	/** Effective per-token frequency (body + meta*boost), aligned to query tokens. */
	termFreqs: number[];
	/** Document length in word tokens (body + meta), for BM25 normalization. */
	docLength: number;
	/** Raw (unboosted) occurrence counts, for informational output. */
	bodyMatches: number;
	metaMatches: number;
	metaSnippet: string | null;
	lastActivityMs: number | null;
	transcriptPaths: string[];
	/** Distinct matched body lines (deduped within the task), keyed by normalized text. */
	lines: Map<string, MatchedLine>;
}

/** Concatenate the curated, durable text for a task (survives worktree deletion). */
function metaTextFor(task: EngineTask): string {
	const parts = [
		task.title,
		task.description,
		task.overview,
		task.userOverview,
		...(task.notes ?? []),
		...(task.historyTexts ?? []),
	].filter((s): s is string => typeof s === "string" && s.length > 0);
	// Dedupe — history snapshots often repeat the current title/overview verbatim.
	return [...new Set(parts)].join("\n");
}

export function searchConversations(params: SearchConversationsParams): ConversationMatch[] {
	const tokens = tokenizeQuery(params.query);
	if (tokens.length === 0) return [];

	const home = params.home ?? homedir();
	const dev3Home = params.dev3Home ?? `${home}/.dev3.0`;
	const nowMs = params.nowMs ?? Date.now();
	const statuses = new Set<TaskStatus>(params.statuses ?? DEFAULT_SEARCH_STATUSES);
	const limit = params.limit ?? 5;

	const exclusion = computeExclusionSet(params.currentTaskId, params.currentGroupId, params.tasks);

	// Build each non-path-keyed locator's worktree→files index once per search.
	const locatorIndices = LOCATORS.map((loc) => (loc.buildIndex ? loc.buildIndex(home) : null));

	// Pass 1 — build one BM25 "document" per candidate task: per-term frequencies
	// (body + meta*boost), document length, and matched lines for snippets. The
	// corpus is every candidate (even non-matching ones) so IDF and average length
	// reflect the real distribution — this is what makes common terms decay.
	const aggregates: TaskAggregate[] = [];
	for (const task of params.tasks) {
		if (exclusion.has(task.id)) continue;
		if (!statuses.has(task.status)) continue;

		const metaText = metaTextFor(task);
		const metaTfs = countTermFrequencies(metaText, tokens);
		const metaLen = countWords(metaText);
		const metaHasMatch = metaTfs.some((c) => c > 0);
		const metaSnippet = metaHasMatch ? buildSnippet(metaText, tokens) : null;

		const worktreePath = reconstructWorktreePath(dev3Home, params.project, task);
		const bodyTfs = new Array(tokens.length).fill(0);
		let bodyLen = 0;
		const lines = new Map<string, MatchedLine>();
		let lastActivityMs: number | null = null;
		const transcriptPaths: string[] = [];

		for (let li = 0; li < LOCATORS.length; li++) {
			const locator = LOCATORS[li];
			const store = { taskId: task.id, agentId: task.agentId, project: params.project, dev3Home };
			for (const file of locator.filesForWorktree(worktreePath, home, locatorIndices[li], store)) {
				let mtimeMs = 0;
				try {
					mtimeMs = statSync(file).mtimeMs;
				} catch {
					continue;
				}
				let fileMatched = false;
				for (const text of locator.extractUnits(file)) {
					bodyLen += countWords(text);
					const lineTfs = countTermFrequencies(text, tokens);
					let lineHits = 0;
					for (let i = 0; i < tokens.length; i++) {
						bodyTfs[i] += lineTfs[i];
						lineHits += lineTfs[i];
					}
					if (lineHits === 0) continue;
					fileMatched = true;
					const key = lineKey(text);
					const existing = lines.get(key);
					if (existing) {
						existing.hits += lineHits;
					} else {
						lines.set(key, { hits: lineHits, snippet: buildSnippet(text, tokens) ?? text.slice(0, SNIPPET_WINDOW) });
					}
				}
				if (fileMatched) {
					transcriptPaths.push(file);
					lastActivityMs = lastActivityMs == null ? mtimeMs : Math.max(lastActivityMs, mtimeMs);
				}
			}
		}

		const docLength = bodyLen + metaLen;
		if (docLength === 0) continue;

		const termFreqs = tokens.map((_, i) => bodyTfs[i] + metaTfs[i] * META_FIELD_BOOST);
		const bodyMatches = bodyTfs.reduce((a: number, b: number) => a + b, 0);
		const metaMatches = metaTfs.reduce((a, b) => a + b, 0);
		aggregates.push({ task, termFreqs, docLength, bodyMatches, metaMatches, metaSnippet, lastActivityMs, transcriptPaths, lines });
	}

	if (aggregates.length === 0) return [];

	// Corpus statistics for BM25.
	const totalDocs = aggregates.length;
	const docFreq = tokens.map((_, i) => aggregates.reduce((n, agg) => n + (agg.termFreqs[i] > 0 ? 1 : 0), 0));
	const idfs = docFreq.map((df) => idf(df, totalDocs));
	const avgDocLength = aggregates.reduce((sum, agg) => sum + agg.docLength, 0) / totalDocs;

	// Boilerplate for snippet display only: a matched line recurring across tasks
	// (injected skill/CLI text). BM25 IDF already handles its weight in scoring.
	const taskCountByKey = new Map<string, number>();
	for (const agg of aggregates) {
		for (const key of agg.lines.keys()) {
			taskCountByKey.set(key, (taskCountByKey.get(key) ?? 0) + 1);
		}
	}
	const isBoilerplate = (key: string): boolean => (taskCountByKey.get(key) ?? 0) > 1;

	// Pass 2 — BM25 score × recency tie-breaker; pick densest non-boilerplate snippets.
	const matches: ConversationMatch[] = [];
	for (const agg of aggregates) {
		const relevance = bm25Score(agg.termFreqs, idfs, agg.docLength, avgDocLength);
		if (relevance <= 0) continue;
		const recency = agg.lastActivityMs == null ? 1 : recencyMultiplier(nowMs - agg.lastActivityMs, nowMs);
		const score = relevance * recency;

		const bodySnippets = [...agg.lines.entries()]
			.filter(([key]) => !isBoilerplate(key))
			.map(([, line]) => line)
			.sort((a, b) => b.hits - a.hits)
			.slice(0, MAX_SNIPPETS_PER_TASK)
			.map((l) => l.snippet);
		// Lead with the curated meta snippet (notes/overview) when present — it
		// explains the match even for tasks whose transcript is gone.
		const snippets = agg.metaSnippet
			? [agg.metaSnippet, ...bodySnippets].slice(0, MAX_SNIPPETS_PER_TASK)
			: bodySnippets;

		matches.push({
			taskId: agg.task.id,
			title: agg.task.title ?? "",
			status: agg.task.status,
			agentId: agg.task.agentId,
			score,
			bodyMatches: agg.bodyMatches,
			metaMatches: agg.metaMatches,
			snippets,
			transcriptPaths: agg.transcriptPaths,
			lastActivityMs: agg.lastActivityMs,
		});
	}

	return rankMatches(matches, limit);
}
