import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { readTranscriptWindow, transcriptPieces } from "./transcript-window";
import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import type { TaskStatus } from "../shared/types";
import { withoutTopicLine } from "../shared/harness-answer-topics";
import { harnessTaskDataDir, type StorageProject } from "../shared/project-storage";
import { DEV3_AGENT_ID } from "../shared/dev3-agent";
import { hideRemovedWords } from "./harness/discussion-erase";
import { isHarnessSessionFile } from "./harness/ledger";
import { storedImageOf } from "./harness/stored-images";
import { claudeProjectRoots, codexSessionRoots } from "./agent-store-roots";
import {
	bm25Score,
	CLAUDE_STORE_NAME_MAX,
	claudeEncodePath,
	computeExclusionSet,
	countTermFrequencies,
	countWords,
	DEFAULT_SEARCH_STATUSES,
	findClaudeStoreName,
	firstTokenIndex,
	idf,
	META_FIELD_BOOST,
	rankMatches,
	rawTextPattern,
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
const DUMP_HEADER_BYTES = 8 * 1024;
const RELEASE_EVERY_BYTES = 128 * 1024 * 1024;

/** worktree cwd → transcript file paths, built once per search for non-path-keyed stores. */
type WorktreeIndex = Map<string, string[]>;

interface TranscriptLocator {
	kind: string;
	/**
	 * Optional one-time scan returning a worktree-path → files index. Used by
	 * stores that are NOT derivable from the worktree path (codex date-buckets,
	 * gemini aliased dirs). Returns null for path-keyed stores (claude).
	 */
	buildIndex?(home: string, changedSince?: number): WorktreeIndex | null;
	/**
	 * Transcript files for one worktree path (may use the prebuilt index). `task` is set by the search, for a store
	 * keyed by task instead of path (dev3's own conversation folder).
	 */
	filesForWorktree(worktreePath: string, home: string, index: WorktreeIndex | null, task?: TaskStoreContext): string[];
	/** The store writes one JSON document per file, so its text cannot be cut at line ends. */
	wholeFile?: true;
	/** Parse a transcript's text, or whole lines of it, into searchable message texts (one unit per message). */
	extractUnits(content: string, filePath: string): string[];
}

/** What locates a task-keyed store: the task, its project, and the dev3 home that holds its data. */
interface TaskStoreContext {
	taskId: string;
	agentId: string | null;
	project: StorageProject;
	dev3Home: string;
}

// ---- shared fs helpers ----

/** Whether the file was written at or after `since` (ms); every file when `since` is absent. */
function changed(path: string, since: number | undefined): boolean {
	if (since === undefined) return true;
	try {
		return statSync(path).mtimeMs >= since;
	} catch {
		return false;
	}
}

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

/** The first `maxBytes` of a (possibly large) file. */
function readHead(path: string, maxBytes: number): string | null {
	let fd: number | null = null;
	try {
		fd = openSync(path, "r");
		const buf = Buffer.alloc(maxBytes);
		return buf.toString("utf-8", 0, readSync(fd, buf, 0, maxBytes, 0));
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

/** Read just the first line of a (possibly large) file without loading it whole. */
function readFirstLine(path: string): string | null {
	const text = readHead(path, HEADER_READ_BYTES);
	if (text === null) return null;
	const nl = text.indexOf("\n");
	return nl === -1 ? text : text.slice(0, nl);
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
	return claudeProjectRoots(home).map((projectsDir) => claudeStoreDir(projectsDir, workingDir));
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
	// Store name → its dirs, so a search over thousands of tasks lists each root once.
	buildIndex(home) {
		const index: WorktreeIndex = new Map();
		for (const root of claudeProjectRoots(home)) {
			let names: string[];
			try {
				names = readdirSync(root);
			} catch {
				continue;
			}
			for (const name of names) index.set(name, [...(index.get(name) ?? []), `${root}/${name}`]);
		}
		return index;
	},
	filesForWorktree(worktreePath, home, index) {
		const name = claudeEncodePath(worktreePath);
		// A cut name may carry another hash than ours.
		const dirs = name.length > CLAUDE_STORE_NAME_MAX ? claudeTranscriptDirs(worktreePath, home) : index?.get(name) ?? [];
		return dirs.flatMap(jsonlFilesIn);
	},
	extractUnits(content) {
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
	buildIndex(home, changedSince) {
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
				// Before the header read: there are thousands of rollouts.
				if (!changed(file, changedSince)) continue;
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
	extractUnits(content) {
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
	wholeFile: true,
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
	extractUnits(content) {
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
	extractUnits(content) {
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
	wholeFile: true,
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
	extractUnits(content) {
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

/** The transcript a dump was made from; it stands in the dump's header, before the turns. */
function dumpSourcePath(dumpFile: string): string | null {
	const found = readHead(dumpFile, DUMP_HEADER_BYTES)?.match(/"sourcePath":\s*("(?:[^"\\]|\\.)*")/);
	try {
		return found ? (JSON.parse(found[1]) as string) : null;
	} catch {
		return null;
	}
}

/** The words of a message, without the sentence that stands for an image kept in a file. */
const withoutStoredImages = (content: unknown) => (Array.isArray(content) ? content.filter((block) => !storedImageOf(block)) : content);

// ---- dev3: pi's session in the task's conversation folder, <projectDataDir>/harness/<taskId>/<time>_dev3-<taskId>.jsonl ----

const dev3Locator: TranscriptLocator = {
	kind: "dev3",
	filesForWorktree(_worktreePath, _home, _index, task) {
		if (!task || task.agentId !== DEV3_AGENT_ID) return [];
		return jsonlFilesIn(harnessTaskDataDir(task.dev3Home, task.project, task.taskId)).filter((file) => isHarnessSessionFile(file, task.taskId));
	},
	extractUnits(content, filePath) {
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
 * locator here is immediately visible to both search and parsing. `changedSince` (ms) leaves out older files;
 * `kinds` leaves out the other stores, whose index is then not built.
 */
export function transcriptFilesForWorktree(worktreePath: string, home: string = homedir(), { changedSince, kinds }: { changedSince?: number; kinds?: readonly string[] } = {}): TranscriptFile[] {
	const found: TranscriptFile[] = [];
	for (const locator of LOCATORS) {
		if (kinds && !kinds.includes(locator.kind)) continue;
		const index = locator.buildIndex ? locator.buildIndex(home, changedSince) : null;
		for (const path of locator.filesForWorktree(worktreePath, home, index)) {
			if (changed(path, changedSince)) found.push({ kind: locator.kind, path });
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
	/** Stop reading transcripts after this long; titles, overviews and notes are always searched. Absent = read all. */
	budgetMs?: number;
	/** Called before each task's transcripts are read. */
	onProgress?(searched: number, total: number): void;
	/** Milliseconds clock behind `budgetMs`. */
	clock?(): number;
	home?: string;
	dev3Home?: string;
	nowMs?: number;
}

export interface ConversationSearchResult {
	matches: ConversationMatch[];
	/** Tasks whose transcripts were read, out of those that have any; the ones left out are the oldest. */
	searchedTasks: number;
	totalTasks: number;
}

function buildSnippet(text: string, tokens: string[]): string | null {
	const idx = firstTokenIndex(text, tokens);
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
	files: SearchableFile[];
	/** Unboosted occurrence counts, for informational output. */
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

/** One transcript to search. */
interface SearchableFile {
	locator: TranscriptLocator;
	/** The file that is read. */
	path: string;
	/** The file named in the results: the full transcript, also when its smaller dump was read. */
	shownPath: string;
	mtimeMs: number;
	sizeBytes: number;
}

/**
 * The files that hold a task's conversation, each conversation once. A dump keeps every message of its transcript at a
 * fraction of the size (tool output is cut), so it is read instead unless the transcript changed after it was written.
 */
function searchableFiles(found: { locator: TranscriptLocator; path: string }[]): SearchableFile[] {
	const files = found.flatMap(({ locator, path }): SearchableFile[] => {
		try {
			const { mtimeMs, size } = statSync(path);
			return [{ locator, path, shownPath: path, mtimeMs, sizeBytes: size }];
		} catch {
			return [];
		}
	});
	const transcripts = new Map(files.filter((file) => file.locator !== dumpLocator).map((file) => [basename(file.path), file]));
	const covered = new Set<SearchableFile>();
	for (const dump of files) {
		if (dump.locator !== dumpLocator || transcripts.size === 0) continue;
		const source = dumpSourcePath(dump.path);
		const transcript = source ? transcripts.get(basename(source)) : undefined;
		if (!transcript) continue;
		if (dump.mtimeMs < transcript.mtimeMs) {
			covered.add(dump);
			continue;
		}
		covered.add(transcript);
		dump.shownPath = transcript.path;
		dump.mtimeMs = transcript.mtimeMs;
	}
	return files.filter((file) => !covered.has(file));
}

/** Frees the texts already searched: in one long synchronous pass Bun lets gigabytes of them pile up. */
function memoryRelease(): (bytes: number) => void {
	let held = 0;
	return (bytes) => {
		held += bytes;
		if (held < RELEASE_EVERY_BYTES || typeof Bun === "undefined") return;
		held = 0;
		Bun.gc(true);
	};
}

/** A transcript's text a few megabytes at a time; nothing once it cannot be read. */
function* piecesOf(file: SearchableFile): Generator<string> {
	try {
		if (file.locator.wholeFile) yield readTranscriptWindow(file.path).text;
		else yield* transcriptPieces(file.path);
	} catch {
		// Gone or unreadable: what was read before still counts.
	}
}

/** Read one transcript into its task's document. `mentioned` is tested on the raw text, before any JSON is parsed. */
function addTranscript(agg: TaskAggregate, file: SearchableFile, tokens: string[], mentioned: RegExp): void {
	let mentions = false;
	for (const piece of piecesOf(file)) {
		mentions = mentioned.test(piece);
		if (mentions) break;
	}
	if (!mentions) return;
	let words = 0;
	let hits = 0;
	for (const piece of piecesOf(file)) {
		for (const text of file.locator.extractUnits(piece, file.path)) {
			words += countWords(text);
			const lineTfs = countTermFrequencies(text, tokens);
			const lineHits = lineTfs.reduce((a, b) => a + b, 0);
			if (lineHits === 0) continue;
			hits += lineHits;
			lineTfs.forEach((count, i) => (agg.termFreqs[i] += count));
			const key = lineKey(text);
			const existing = agg.lines.get(key);
			if (existing) existing.hits += lineHits;
			else agg.lines.set(key, { hits: lineHits, snippet: buildSnippet(text, tokens) ?? text.slice(0, SNIPPET_WINDOW) });
		}
	}
	if (hits === 0) return;
	agg.docLength += words;
	agg.bodyMatches += hits;
	agg.transcriptPaths.push(file.shownPath);
	agg.lastActivityMs = Math.max(agg.lastActivityMs ?? 0, file.mtimeMs);
}

export function searchConversations(params: SearchConversationsParams): ConversationSearchResult {
	const tokens = tokenizeQuery(params.query);
	if (tokens.length === 0) return { matches: [], searchedTasks: 0, totalTasks: 0 };

	const clock = params.clock ?? Date.now;
	const deadline = clock() + (params.budgetMs ?? Number.POSITIVE_INFINITY);
	const home = params.home ?? homedir();
	const dev3Home = params.dev3Home ?? `${home}/.dev3.0`;
	const nowMs = params.nowMs ?? Date.now();
	const statuses = new Set<TaskStatus>(params.statuses ?? DEFAULT_SEARCH_STATUSES);
	const limit = params.limit ?? 5;

	const exclusion = computeExclusionSet(params.currentTaskId, params.currentGroupId, params.tasks);

	// Build each non-path-keyed locator's worktree→files index once per search.
	const locatorIndices = LOCATORS.map((loc) => (loc.buildIndex ? loc.buildIndex(home) : null));

	// Pass 1 — one BM25 "document" per candidate task, from its curated text first: it is in memory and always complete.
	const aggregates: TaskAggregate[] = [];
	for (const task of params.tasks) {
		if (exclusion.has(task.id)) continue;
		if (!statuses.has(task.status)) continue;

		const metaText = metaTextFor(task);
		const metaTfs = countTermFrequencies(metaText, tokens);
		const metaMatches = metaTfs.reduce((a, b) => a + b, 0);
		const worktreePath = reconstructWorktreePath(dev3Home, params.project, task);
		const store = { taskId: task.id, agentId: task.agentId, project: params.project, dev3Home };
		const files = searchableFiles(LOCATORS.flatMap((locator, i) =>
			locator.filesForWorktree(worktreePath, home, locatorIndices[i], store).map((path) => ({ locator, path }))));
		if (!metaText && files.length === 0) continue;
		aggregates.push({
			task,
			files,
			termFreqs: metaTfs.map((count) => count * META_FIELD_BOOST),
			docLength: countWords(metaText),
			bodyMatches: 0,
			metaMatches,
			metaSnippet: metaMatches > 0 ? buildSnippet(metaText, tokens) : null,
			lastActivityMs: null,
			transcriptPaths: [],
			lines: new Map(),
		});
	}

	// Pass 2 — the transcripts, newest conversation first, until the budget runs out.
	const mentioned = rawTextPattern(tokens);
	const newest = (agg: TaskAggregate) => Math.max(...agg.files.map((file) => file.mtimeMs));
	const withFiles = aggregates.filter((agg) => agg.files.length > 0).sort((a, b) => newest(b) - newest(a));
	const release = memoryRelease();
	let searchedTasks = 0;
	for (const agg of withFiles) {
		if (clock() >= deadline) break;
		params.onProgress?.(searchedTasks, withFiles.length);
		for (const file of agg.files) {
			addTranscript(agg, file, tokens, mentioned);
			release(file.sizeBytes);
		}
		searchedTasks++;
	}
	const coverage = { searchedTasks, totalTasks: withFiles.length };

	// Corpus statistics for BM25. The average length is that of the matching documents: a transcript that mentions no
	// token is never parsed, so its length is unknown.
	const matching = aggregates.filter((agg) => agg.termFreqs.some((tf) => tf > 0));
	if (matching.length === 0) return { matches: [], ...coverage };
	const idfs = tokens.map((_, i) => idf(matching.filter((agg) => agg.termFreqs[i] > 0).length, aggregates.length));
	const avgDocLength = matching.reduce((sum, agg) => sum + agg.docLength, 0) / matching.length;

	// Boilerplate for snippet display only: a matched line recurring across tasks
	// (injected skill/CLI text). BM25 IDF already handles its weight in scoring.
	const taskCountByKey = new Map<string, number>();
	for (const agg of matching) {
		for (const key of agg.lines.keys()) {
			taskCountByKey.set(key, (taskCountByKey.get(key) ?? 0) + 1);
		}
	}
	const isBoilerplate = (key: string): boolean => (taskCountByKey.get(key) ?? 0) > 1;

	// Pass 3 — BM25 score × recency tie-breaker; pick densest non-boilerplate snippets.
	const matches: ConversationMatch[] = [];
	for (const agg of matching) {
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

	return { matches: rankMatches(matches, limit), ...coverage };
}
