import type { TaskStatus } from "./types";
import { projectStorageKey } from "./project-storage-key";
import { taskDirFor, type StorageProject, type StorageTask } from "./project-storage";

/**
 * Pure (I/O-free) core for conversation search across past task transcripts.
 *
 * Lives in `src/shared` so it is importable by the CLI, the bun engine, and
 * tests without dragging in `node:fs`. Anything touching the filesystem or
 * spawning processes belongs in `src/bun/conversation-search.ts`.
 */

/** Default statuses searched when the caller does not override them. */
export const DEFAULT_SEARCH_STATUSES: TaskStatus[] = ["completed", "cancelled"];

/** BM25 term-frequency saturation. */
export const BM25_K1 = 1.5;
/** BM25 length-normalization strength (0 = none, 1 = full). */
export const BM25_B = 0.75;
/**
 * Curated "meta" text (title, description, overview, notes) is the distilled,
 * human/agent-curated signal that survives worktree destruction. We treat a meta
 * occurrence as this many body occurrences (BM25F-lite field boost).
 */
export const META_FIELD_BOOST = 3;

/** Recency multiplier bounds — relevance leads, recency only breaks ties. */
export const RECENCY_MIN_MULTIPLIER = 0.5;
export const RECENCY_MAX_MULTIPLIER = 1.5;
/** Age (days) at which the recency multiplier reaches its midpoint (1.0). */
export const RECENCY_HALFLIFE_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Claude Code cuts a store name here and appends a hash of the full path. */
export const CLAUDE_STORE_NAME_MAX = 200;

/**
 * Claude Code stores transcripts under `~/.claude/projects/<encoded-cwd>/`: every
 * non-alphanumeric character becomes `-`, and a name over 200 characters is cut
 * and suffixed with a hash of the path. Reverse-engineered from on-disk layout
 * (`decisions/2026/10/28/claude-store-name-encoding.md`); the ONLY place it lives.
 */
export function claudeEncodePath(absolutePath: string): string {
	const encoded = absolutePath.replace(/[^a-zA-Z0-9]/g, "-");
	if (encoded.length <= CLAUDE_STORE_NAME_MAX) return encoded;
	return `${encoded.slice(0, CLAUDE_STORE_NAME_MAX)}-${claudePathHash(absolutePath)}`;
}

/**
 * The store for `workingDir` among one `projects/` listing. A name past the cut
 * also matches on its cut prefix alone, unique match only, so a change to Claude
 * Code's hash does not lose the store.
 */
export function findClaudeStoreName(names: readonly string[], workingDir: string): string | null {
	const encoded = claudeEncodePath(workingDir);
	if (names.includes(encoded)) return encoded;
	if (encoded.length <= CLAUDE_STORE_NAME_MAX) return null;
	const prefix = `${encoded.slice(0, CLAUDE_STORE_NAME_MAX)}-`;
	const matches = names.filter((name) => name.startsWith(prefix));
	return matches.length === 1 ? matches[0] : null;
}

/** Java-style 32-bit string hash, base 36 — what Claude Code appends to a cut name. */
function claudePathHash(path: string): string {
	let hash = 0;
	for (let i = 0; i < path.length; i++) hash = ((hash << 5) - hash + path.charCodeAt(i)) | 0;
	return Math.abs(hash).toString(36);
}

/**
 * The transcript directory for one working directory inside one Claude config
 * dir. The config dir is `~/.claude` for a normal login and
 * `~/.dev3.0/agent-accounts/claude/<id>` for a dev3 agent account, which dev3
 * injects as `CLAUDE_CONFIG_DIR` — the layout below it is identical.
 */
export function claudeTranscriptDir(configDir: string, workingDir: string): string {
	return `${claudeProjectsDir(configDir)}/${claudeEncodePath(workingDir)}`;
}

/** The directory holding one config dir's per-working-directory stores. */
export function claudeProjectsDir(configDir: string): string {
	return `${configDir}/projects`;
}

/**
 * Reconstruct a task's worktree path deterministically. dev3 nulls
 * `task.worktreePath` once a task is completed or cancelled, so the stored field
 * cannot be relied on; the task's `taskDirLocation` stamp picks the root.
 */
export function reconstructWorktreePath(dev3Home: string, project: StorageProject, task: StorageTask): string {
	return `${taskDirFor(dev3Home, project, task)}/worktree`;
}

/** Re-exported so search callers derive the key from the one shared formula. */
export function projectSlug(projectPath: string): string {
	return projectStorageKey(projectPath);
}

/** What a word is made of, in any script: letters, their combining marks, digits and `_`. */
const WORD_CHARS = "\\p{L}\\p{M}\\p{N}_";
const NOT_WORD = new RegExp(`[^${WORD_CHARS}]+`, "u");
/** Scripts written without spaces between words: there a token may stand anywhere in the text. */
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const ASCII_WORD = /^\w+$/;

/** One spelling for comparing words: lowercase, accents joined, `ё` as `е`, which Russian texts mix freely. */
function foldWord(word: string): string {
	return word.normalize("NFC").toLowerCase().replaceAll("ё", "е");
}

/** Split a free-text query into folded search tokens of any script (length >= 2, deduped). */
export function tokenizeQuery(query: string): string[] {
	const words = foldWord(query).split(NOT_WORD);
	return [...new Set(words.filter((word) => word.length >= 2 || UNSPACED_SCRIPT.test(word)))];
}

/** Noun, adjective and common verb endings, longest first so that a cut takes the whole ending. */
const CYRILLIC_ENDINGS = (
	"иями ться ями ами ией иях ого его ому ему ыми ими ить ать ять еть ила ило или ала ало али ает яет ают яют "
	+ "ах ях ов ев ей ой ий ый ая яя ое ее ые ие ую юю ом ем ам ям ых их ым им ью ия ию ии ил ал ит ят ут ют ет "
	+ "а я о е ы и у ю ь й"
).split(" ");
const STEMMED_WORD = /^[\u0430-\u045f]{5,}$/;
const MIN_STEM = 4;
/** What another form of the word counts for, next to 1 for the form in the query. */
const OTHER_FORM_WEIGHT = 0.5;

/** The word without its ending; the word itself when it is short, not Cyrillic, or has none. */
function stemOf(token: string): string {
	if (!STEMMED_WORD.test(token)) return token;
	const ending = CYRILLIC_ENDINGS.find((end) => token.endsWith(end) && token.length - end.length >= MIN_STEM);
	return ending ? token.slice(0, -ending.length) : token;
}

/** The ways one folded letter is written: `й` also as `и` + breve (macOS file names do that), `е` also as `ё`. */
function spellings(letter: string): string[] {
	const forms = letter === "е" ? ["е", "ё"] : [letter];
	return [...new Set([...forms, ...forms.map((form) => form.normalize("NFD"))])];
}

function lettersPattern(text: string, write: (spelling: string) => string): string {
	return [...text].map((letter) => {
		const forms = spellings(letter).map(write);
		return forms.length === 1 ? forms[0] : `(?:${forms.join("|")})`;
	}).join("");
}

const asIs = (text: string) => text;

/** `text` as a JSON writer that keeps to ASCII stores it, in either case: `и` is `\u0438` or `\u0418`. */
function escaped(text: string): string {
	const unit = (char: string) => char.charCodeAt(0).toString(16).padStart(4, "0");
	return text.split("").map((char) => {
		if (char.charCodeAt(0) < 0x80) return char;
		const upper = char.toUpperCase();
		return upper.length === 1 && upper !== char ? `\\\\u(?:${unit(char)}|${unit(upper)})` : `\\\\u${unit(char)}`;
	}).join("");
}

const ENDING_PATTERN = `(?:${CYRILLIC_ENDINGS.map((ending) => lettersPattern(ending, asIs)).join("|")})?`;
const tokenPatterns = new Map<string, RegExp>();

/** Matches one token as a whole word, a longer Cyrillic one in its other forms too. Tokens are regex-safe. */
function tokenPattern(token: string): RegExp {
	let pattern = tokenPatterns.get(token);
	if (pattern) return pattern;
	const letters = lettersPattern(token, asIs);
	if (ASCII_WORD.test(token)) pattern = new RegExp(`\\b${token}\\b`, "gi");
	else if (UNSPACED_SCRIPT.test(token)) pattern = new RegExp(letters, "giu");
	else {
		// The uncut word is a stem as well: "систем" ends like "ем" but is a form of "система".
		const forms = STEMMED_WORD.test(token) ? `(?:${letters}|${lettersPattern(stemOf(token), asIs)})${ENDING_PATTERN}` : letters;
		pattern = new RegExp(`(?<![${WORD_CHARS}])${forms}(?![${WORD_CHARS}])`, "giu");
	}
	tokenPatterns.set(token, pattern);
	return pattern;
}

/**
 * Whether a transcript's raw text can hold any of `tokens`, before its JSON is parsed. JSON never escapes the ASCII
 * letters and digits; other letters stand as themselves or as `\uXXXX`.
 */
export function rawTextPattern(tokens: string[]): RegExp {
	const stems = tokens.map(stemOf);
	const forms = stems.flatMap((stem) => (ASCII_WORD.test(stem) ? [stem] : [lettersPattern(stem, asIs), lettersPattern(stem, escaped)]));
	return new RegExp(forms.join("|"), "i");
}

/** Where the first of `tokens` stands in `text`, -1 when none does. */
export function firstTokenIndex(text: string, tokens: string[]): number {
	const found = tokens.map((token) => text.search(tokenPattern(token))).filter((index) => index >= 0);
	return found.length > 0 ? Math.min(...found) : -1;
}

/**
 * Per-token whole-word occurrence counts in `text` (case-insensitive), aligned
 * to `tokens`; another form of a Cyrillic word counts as `OTHER_FORM_WEIGHT`.
 * Word-boundary matching avoids false hits like the token "tip" matching "tooltip".
 */
export function countTermFrequencies(text: string, tokens: string[]): number[] {
	if (!text) return tokens.map(() => 0);
	return tokens.map((token) => {
		const found = text.match(tokenPattern(token)) ?? [];
		if (!STEMMED_WORD.test(token)) return found.length;
		return found.reduce((sum, word) => sum + (foldWord(word) === token ? 1 : OTHER_FORM_WEIGHT), 0);
	});
}

/** Total whole-word occurrences of every token in `text` (sum of per-term counts). */
export function countOccurrences(text: string, tokens: string[]): number {
	if (!text || tokens.length === 0) return 0;
	return countTermFrequencies(text, tokens).reduce((a, b) => a + b, 0);
}

/** Approximate document length in word tokens (no large allocation). */
export function countWords(text: string): number {
	if (!text) return 0;
	// Code ranges, not \p classes: this runs over every searched message, and those are several times slower.
	const re = /[\w\u00c0-\u1fff\u2c00-\u2dff\u3040-\ud7ff]+/g;
	let n = 0;
	while (re.exec(text) !== null) n++;
	return n;
}

/**
 * Tasks that must NEVER appear in results for the given current task:
 *  - the current task itself, and
 *  - every sibling variant sharing the same non-null groupId (live competitors
 *    AND already-finished siblings) — so parallel variants can't peek at each
 *    other and converge.
 */
export function computeExclusionSet(
	currentTaskId: string | null,
	currentGroupId: string | null,
	tasks: ReadonlyArray<{ id: string; groupId: string | null }>,
): Set<string> {
	const excluded = new Set<string>();
	if (currentTaskId) excluded.add(currentTaskId);
	if (currentGroupId) {
		for (const t of tasks) {
			if (t.groupId === currentGroupId) excluded.add(t.id);
		}
	}
	return excluded;
}

/** Map a transcript's age to a bounded recency multiplier (newer → higher). */
export function recencyMultiplier(ageMs: number, nowMs: number): number {
	const ageDays = Math.max(0, ageMs) / MS_PER_DAY;
	// Smoothly decays from MAX (age 0) toward MIN as age grows, crossing 1.0
	// around RECENCY_HALFLIFE_DAYS.
	const span = RECENCY_MAX_MULTIPLIER - RECENCY_MIN_MULTIPLIER;
	const factor = RECENCY_HALFLIFE_DAYS / (RECENCY_HALFLIFE_DAYS + ageDays);
	void nowMs;
	return RECENCY_MIN_MULTIPLIER + span * factor;
}

/**
 * BM25 inverse document frequency. Rare query terms score high; terms present in
 * most documents (common words, injected skill/CLI boilerplate) decay toward
 * zero automatically — no stopword list needed. The +1 keeps it non-negative.
 */
export function idf(docFreq: number, totalDocs: number): number {
	return Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
}

/**
 * BM25 relevance of one document. `termFreqs`/`idfs` are aligned to the query
 * tokens. TF saturation (k1) caps repeated-term gains; length normalization (b)
 * stops long transcripts from dominating. Returns 0 when nothing matched.
 */
export function bm25Score(
	termFreqs: number[],
	idfs: number[],
	docLength: number,
	avgDocLength: number,
	k1: number = BM25_K1,
	b: number = BM25_B,
): number {
	if (avgDocLength <= 0) return 0;
	let score = 0;
	for (let i = 0; i < termFreqs.length; i++) {
		const tf = termFreqs[i];
		if (tf <= 0) continue;
		const norm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLength / avgDocLength)));
		score += idfs[i] * norm;
	}
	return score;
}

export interface ConversationMatch {
	taskId: string;
	title: string;
	status: TaskStatus;
	agentId: string | null;
	score: number;
	bodyMatches: number;
	metaMatches: number;
	snippets: string[];
	transcriptPaths: string[];
	lastActivityMs: number | null;
}

/** Sort matches by score desc, then recency desc, then id for stability; take top N. */
export function rankMatches(matches: ConversationMatch[], limit: number): ConversationMatch[] {
	return [...matches]
		.filter((m) => m.score > 0)
		.sort((a, b) => {
			if (b.score !== a.score) return b.score - a.score;
			const ar = a.lastActivityMs ?? 0;
			const br = b.lastActivityMs ?? 0;
			if (br !== ar) return br - ar;
			return a.taskId.localeCompare(b.taskId);
		})
		.slice(0, Math.max(0, limit));
}
