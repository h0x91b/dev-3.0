import { structuredPatch } from "diff";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentType, type MouseEvent as ReactMouseEvent, type MutableRefObject, type ReactElement, type ReactNode } from "react";
import type { NavigationGuard } from "../navigation-guard";
import type {
	PRReviewThread,
	Project,
	Task,
	TaskDiffFile,
	TaskDiffFileStatus,
	TaskDiffMode,
	TaskDiffResponse,
	TaskDiffSkippedFile,
	TaskPRCommentsPayload,
} from "../../shared/types";
import { isExecutableConfigPath } from "../../shared/executable-config-files";
import { heldBehindPrompt } from "../../shared/agent-prompt-delivery";
import { api } from "../rpc";
import { confirm } from "../confirm";
import { toast } from "../toast";
import { toastClearanceRef } from "../toast-clearance";
import { useT } from "../i18n";
import HelpSpot from "./HelpSpot";
import Tooltip from "./Tooltip";
import { useResolvedTheme } from "../hooks/useResolvedTheme";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { formatBytes } from "../utils/formatBytes";
import { anchorScrollRegion } from "../utils/scroll-anchor";
import { clearFindHighlights, collectJoinedFindRanges, foldCase, MAX_FIND_MATCHES, paintFindRanges } from "../utils/find-in-dom";
import BottomSheet from "./BottomSheet";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import { resolveAutoDiffViewMode, resolveDiffViewMode } from "./global-settings/utils";
import type { TaskInlineDiffRequest } from "./task-inline-diff";
import { extractReviewSnippet, getReviewFilePath, parseDiffHunkLines, type DiffSideKey } from "./diff-hunks";
import { buildReviewPrompt, describeReviewAnchor, type ReviewAnchor, type ReviewComment, type ReviewDiffLineAnchor, type ReviewPromptEntry } from "../../shared/review";
import { ReviewComposer } from "../review/ReviewComposer";
import { ReviewOwner, useReviewDraft } from "../review/review-drafts";
import { ReviewThreadView } from "../review/ReviewThreadView";
import { byConversation, useReviewSend } from "../review/useReviewSend";
import { useTaskReview } from "../review/useTaskReview";
import { dropLegacyReview, pruneLegacyReviews, readLegacyReview } from "../review/legacy-storage";
import { PrConversationBlock } from "./pr-review/PrConversationBlock";
import { GithubThreadView, OutdatedThreadsGroup, type ThreadSendState } from "./pr-review/GithubThreadView";
import { buildThreadFixPrompt, groupGithubThreadsByFile, isLineRenderedInDiff, locateThread, partitionThreadsForDiff } from "./pr-review/mapping";
import { MarkdownDocument } from "./pr-review/markdown";
import { isMermaidPath, isRenderableDocPath, toRenderableMarkdown } from "./pr-review/markdown-files";
import {
	MarkdownRichDiff,
	useMarkdownDiffBlocks,
	type MarkdownCommentedLines,
	type MarkdownDiffBlock,
} from "./pr-review/markdown-diff";
import {
	resolveMarkdownSelection,
	revealMarkdownLine,
	type MarkdownSelectionAnchor,
} from "./pr-review/markdown-source-lines";
import { isTestFile } from "../../shared/test-files";
import { useIncludeTestsInDiff } from "../utils/includeTestsInDiff";
import { IncludeTestsIcon } from "./task-info-panel/GitIcons";
import { BackIcon } from "./HeaderIcons";
import { EyeIcon, FileTreeIcon } from "./TaskIcons";
import "@git-diff-view/react/styles/diff-view-pure.css";
import "./TaskDiffViewer.css";

const LS_DIFF_READ_STATE = "dev3-inline-diff-read-state-v1";
const LS_DIFF_MODE_PREFERENCE = "dev3-inline-diff-mode-v1";
const LS_DIFF_FILES_COLLAPSED = "dev3-inline-diff-files-collapsed-v1";
const LS_DIFF_MD_PREVIEW = "dev3-inline-diff-md-preview-v1";
const DEFAULT_DIFF_MODE: TaskDiffMode = "uncommitted";
// `recent` mode: how many trailing commits (`HEAD~N..HEAD`) to diff. The presets
// the ▾ popover offers, and the default N used on every open. N itself is never
// persisted — only the mode selection is (see readPreferredDiffMode).
const RECENT_COUNT_PRESETS = [1, 2, 3, 5, 10] as const;
const DEFAULT_RECENT_COUNT = 1;
const EAGER_FILE_COUNT = 2;
// @git-diff-view skips syntax highlighting for files longer than this many lines
// (library default is 2000, which left large source files — e.g. this one — plain).
// Raise it so realistic source files still get highlighted; the per-line node guard
// inside the library still protects against pathologically long single lines.
const SYNTAX_HIGHLIGHT_MAX_LINES = 50000;

function readFilesCollapsed(): boolean {
	try {
		return localStorage.getItem(LS_DIFF_FILES_COLLAPSED) === "1";
	} catch {
		return false;
	}
}

function writeFilesCollapsed(collapsed: boolean): void {
	try {
		localStorage.setItem(LS_DIFF_FILES_COLLAPSED, collapsed ? "1" : "0");
	} catch {
		/* ignore quota / privacy-mode errors */
	}
}

function readPreferredDiffMode(): TaskDiffMode {
	try {
		const stored = localStorage.getItem(LS_DIFF_MODE_PREFERENCE);
		if (stored === "branch" || stored === "uncommitted" || stored === "unpushed" || stored === "recent") {
			return stored;
		}
	} catch {
		/* localStorage unavailable — fall through to default */
	}
	return DEFAULT_DIFF_MODE;
}

function writePreferredDiffMode(mode: TaskDiffMode): void {
	try {
		localStorage.setItem(LS_DIFF_MODE_PREFERENCE, mode);
	} catch {
		/* ignore quota / privacy-mode errors */
	}
}

function applyPreferredDiffMode(request: TaskInlineDiffRequest): TaskInlineDiffRequest {
	// When the caller pinpoints a specific file (e.g. clicked from the branch-diff list)
	// or the first unresolved GitHub thread (which only anchors in branch mode), or pins
	// the mode because it knows which one is non-empty, honor their intent — the target
	// may not exist in another mode. Otherwise, use the user's last selection (or
	// uncommitted as the new default).
	if (request.focusFile || request.focusFirstUnresolvedThread || request.pinMode) {
		return request;
	}
	const preferred = readPreferredDiffMode();
	if (preferred === request.mode) {
		return request;
	}
	return { ...request, mode: preferred };
}

type DiffViewMode = "unified" | "split";

type DiffInstance = {
	initTheme: (theme?: "light" | "dark") => void;
	initRaw: () => void;
	initSyntax: () => void;
	buildSplitDiffLines: () => void;
	buildUnifiedDiffLines: () => void;
	onAllExpand: (mode: "split" | "unified") => void;
};

type DiffLibrary = {
	DiffView: ComponentType<any>;
	DiffFile: new (
		oldFileName: string,
		oldFileContent: string,
		newFileName: string,
		newFileContent: string,
		diffList: string[],
		oldFileLang?: string,
		newFileLang?: string,
		uuid?: string,
	) => DiffInstance;
	DiffModeEnum: {
		Split: number;
		Unified: number;
	};
	SplitSide: {
		old: number;
		new: number;
	};
	generateDiffFile: (...args: any[]) => DiffInstance;
};

type InlineCommentSideKey = DiffSideKey;

/** A review comment anchored to a diff line range — the only kind this viewer creates. */
type InlineDiffComment = ReviewComment & { anchor: ReviewDiffLineAnchor };

interface InlineDiffCommentThread {
	comments: InlineDiffComment[];
}

interface InlineDiffCommentFileData {
	oldFile: Record<string, { data: InlineDiffCommentThread }>;
	newFile: Record<string, { data: InlineDiffCommentThread }>;
}

type InlineDiffCommentsState = Record<string, InlineDiffCommentFileData>;

interface InlineReviewExportEntry {
	id: string;
	anchor: ReviewAnchor;
	fileId: string;
	filePath: string;
	side: InlineCommentSideKey;
	startLine: number;
	endLine: number;
	comment: string;
	snippet: {
		before: string | null;
		after: string | null;
	};
	fileOrder: number;
	createdAt: string;
	/** Who authored the review: the user's own inline comment or a GitHub PR reviewer. */
	origin: "local" | "github";
	/** GitHub login of the thread's first commenter; null for local entries. */
	author: string | null;
	/** The dev3 Agent chat a comment on its picture is for; absent, the main agent. */
	conversation?: string;
	/** When this local comment was already sent to the agent on its own; null otherwise. */
	sentAt: string | null;
}

/** How a line sits in the diff: removed, added, or unchanged context (present on both sides). */
type DiffSearchLineChange = "+" | "-" | " ";

interface DiffSearchLineCandidate {
	side: InlineCommentSideKey;
	lineNumber: number | null;
	text: string;
	change: DiffSearchLineChange;
}

interface DiffSearchMatch {
	id: string;
	fileId: string;
	filePath: string;
	kind: "path" | "content";
	text: string;
	lineNumber: number | null;
	side: InlineCommentSideKey | null;
	change: DiffSearchLineChange | null;
	/** Position in the file's candidate list for the view mode (-1 for a path hit); old and new line numbers are not comparable. */
	candidateIndex: number;
}

/** The current content hit, handed to its file section so it can expand collapsed context. */
interface DiffSearchReveal {
	fileId: string;
	side: InlineCommentSideKey;
	line: number;
	nonce: number;
}

interface TaskDiffViewerProps {
	task: Task;
	project: Project;
	request: TaskInlineDiffRequest;
	onBack: () => void;
	navigationGuardRef?: MutableRefObject<NavigationGuard | null>;
}

interface TaskDiffFileSectionProps {
	file: TaskDiffFile;
	worktreePath: string | null | undefined;
	diffLib: DiffLibrary;
	resolvedTheme: "dark" | "light";
	viewMode: DiffViewMode;
	searchQuery: string;
	isCurrentPathMatch: boolean;
	searchReveal: DiffSearchReveal | null;
	comments: InlineDiffCommentFileData;
	eager: boolean;
	expanded: boolean;
	isRead: boolean;
	onAddComment: (params: {
		fileId: string;
		side: InlineCommentSideKey;
		startLine: number;
		endLine: number;
		body: string;
	}) => Promise<boolean> | undefined;
	onAddAndSendComment: (params: {
		fileId: string;
		side: InlineCommentSideKey;
		startLine: number;
		endLine: number;
		body: string;
	}) => Promise<boolean> | undefined;
	editingCommentId: string | null;
	onStartEditComment: (commentId: string) => void;
	onCancelEditComment: () => void;
	onSaveEditComment: (commentId: string, body: string) => Promise<boolean> | undefined;
	onDeleteComment: (commentId: string) => void;
	onReopenComment: (commentId: string) => void;
	onReplyComment: (commentId: string, body: string) => Promise<boolean>;
	onSendComment: (commentId: string) => void;
	sendingCommentIds: Record<string, boolean>;
	onToggleExpanded: () => void;
	onToggleRead: () => void;
	/** True while a markdown file renders its rendered preview instead of the source diff. */
	mdPreview: boolean;
	onToggleMdPreview: () => void;
	registerCommentRef: (commentId: string, element: HTMLDivElement | null) => void;
	sectionRef: (element: HTMLDivElement | null) => void;
	/** GitHub review threads on this file (branch mode); the section partitions
	 * them into inline anchors vs the outdated group once the diff is built. */
	githubThreads?: PRReviewThread[];
	githubExportSelection: Record<string, boolean>;
	onToggleThreadExport: (threadId: string) => void;
	onSendThreadToAgent: (thread: PRReviewThread) => void;
	threadSendStates: Record<string, ThreadSendState>;
}

/** Per-line extend payload passed to the diff library: the local thread and/or GitHub threads. */
interface ExtendLineData {
	local?: InlineDiffCommentThread;
	github?: PRReviewThread[];
}

type DiffTreeNode = DiffTreeFolderNode | DiffTreeFileNode;

interface DiffTreeFolderNode {
	type: "folder";
	key: string;
	name: string;
	path: string;
	children: DiffTreeNode[];
}

interface DiffTreeFileNode {
	type: "file";
	key: string;
	name: string;
	path: string;
	fileId: string;
	status: TaskDiffFileStatus;
	skipped?: "binary" | "too-large";
}

function createEmptyInlineCommentFileData(): InlineDiffCommentFileData {
	return {
		oldFile: {},
		newFile: {},
	};
}

function getInlineCommentSideKey(side: number, splitSide: DiffLibrary["SplitSide"]): InlineCommentSideKey {
	return side === splitSide.old ? "oldFile" : "newFile";
}

function getInlineCommentSideLabel(side: InlineCommentSideKey): "infoPanel.diffCommentSideOld" | "infoPanel.diffCommentSideNew" {
	return side === "oldFile" ? "infoPanel.diffCommentSideOld" : "infoPanel.diffCommentSideNew";
}

function formatInlineCommentLineLabel(
	t: ReturnType<typeof useT>,
	side: InlineCommentSideKey,
	startLine: number,
	endLine: number,
): string {
	const sideLabel = t(getInlineCommentSideLabel(side));
	const lo = Math.min(startLine, endLine);
	const hi = Math.max(startLine, endLine);
	return lo === hi
		? t("infoPanel.diffCommentLine", { side: sideLabel, line: String(lo) })
		: t("infoPanel.diffCommentLines", { side: sideLabel, start: String(lo), end: String(hi) });
}

function getCopiedFilePath(worktreePath: string | null | undefined, file: TaskDiffFile): string {
	const filePath = getReviewFilePath(file);
	if (!worktreePath) {
		return filePath;
	}
	return `${worktreePath.replace(/\/+$/, "")}/${filePath.replace(/^\/+/, "")}`;
}

/** The thread's line label: the widest range any of its comments covers. */
function formatThreadLineLabel(
	t: ReturnType<typeof useT>,
	thread: InlineDiffCommentThread,
	side: InlineCommentSideKey,
	lineNumber: number,
): string {
	return formatInlineCommentLineLabel(
		t,
		side,
		thread.comments.reduce((min, c) => Math.min(min, c.anchor.startLine), lineNumber),
		thread.comments.reduce((max, c) => Math.max(max, c.anchor.endLine), lineNumber),
	);
}

function getReviewCommentPreview(value: string, maxLength = 100): string {
	const normalized = value.trim().replace(/\s+/g, " ");
	if (normalized.length <= maxLength) {
		return normalized;
	}
	return `${normalized.slice(0, maxLength)}...`;
}

/**
 * Above this edit distance the line diff is skipped: it costs seconds on a rewritten file.
 * The fallback then lists every line on both sides, so unchanged lines count twice (accepted).
 */
export const DIFF_SEARCH_MAX_EDIT_LENGTH = 2000;

interface DiffSearchCacheEntry {
	/** Unified order, blank lines kept: split row pairing counts them. */
	lines: DiffSearchLineCandidate[];
	byMode: Partial<Record<DiffViewMode, DiffSearchLineCandidate[]>>;
}

/** The lines a comment being written is about, with the text of the last one: an agent may move them meanwhile. */
interface DraftLines { side: InlineCommentSideKey; startLine: number; endLine: number; text?: string }

const sideLines = (file: TaskDiffFile, side: InlineCommentSideKey): string[] => ((side === "oldFile" ? file.oldContent : file.newContent) ?? "").split("\n");

/** The draft at its own line again: the nearest one that says the same. When none does, the old number stays. */
function followLine<T extends DraftLines>(file: TaskDiffFile, place: T): T {
	const lines = sideLines(file, place.side);
	if (place.text === undefined || lines[place.endLine - 1] === place.text) return place;
	const moved = lines.flatMap((line, index) => (line === place.text ? [index + 1 - place.endLine] : [])).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
	return moved === undefined ? place : { ...place, startLine: Math.max(1, place.startLine + moved), endLine: place.endLine + moved };
}

const diffSearchCache = new WeakMap<TaskDiffFile, DiffSearchCacheEntry>();

function collectDiffSearchLines(file: TaskDiffFile): DiffSearchLineCandidate[] {
	const lines: DiffSearchLineCandidate[] = [];

	const addLine = (change: DiffSearchLineChange, lineNumber: number | null, text: string) => {
		lines.push({
			side: change === "-" ? "oldFile" : "newFile",
			lineNumber,
			text: text.trim(),
			change,
		});
	};
	// Keeps a change block from merging with the next hunk's one.
	const addHunkBreak = () => addLine(" ", null, "");

	for (const hunk of file.hunks ?? []) {
		for (const line of parseDiffHunkLines(hunk)) {
			addLine(line.kind, line.kind === "-" ? line.oldLine : line.newLine, line.content);
		}
		addHunkBreak();
	}

	// The backend ships hunks: null, so the whole file is diffed here with enough
	// context to keep collapsed lines searchable too. Identical content has no hunks
	// and the viewer renders nothing for it, so it yields no content hits.
	if (!lines.some((line) => line.text)) {
		const context = Math.max(file.oldContent.split("\n").length, file.newContent.split("\n").length);
		const patch = structuredPatch("a", "b", file.oldContent, file.newContent, undefined, undefined, {
			context,
			maxEditLength: DIFF_SEARCH_MAX_EDIT_LENGTH,
		});
		if (!patch) {
			// A near-total rewrite reads as every old line removed, then every new line added.
			file.oldContent.split("\n").forEach((line, index) => addLine("-", index + 1, line));
			file.newContent.split("\n").forEach((line, index) => addLine("+", index + 1, line));
		}
		for (const hunk of patch?.hunks ?? []) {
			let oldLine = hunk.oldStart;
			let newLine = hunk.newStart;
			for (const line of hunk.lines) {
				const change = line[0];
				if (change === "-") {
					addLine("-", oldLine++, line.slice(1));
				} else if (change === "+") {
					addLine("+", newLine++, line.slice(1));
				} else if (change === " ") {
					addLine(" ", newLine++, line.slice(1));
					oldLine++;
				}
			}
			addHunkBreak();
		}
	}
	return lines;
}

/** Split view pairs the removed and added lines of a change block row by row: old 1, new 1, old 2, new 2, then the longer side's rest. */
function interleaveChangeBlocks(lines: DiffSearchLineCandidate[]): DiffSearchLineCandidate[] {
	const ordered: DiffSearchLineCandidate[] = [];
	for (let i = 0; i < lines.length; ) {
		if (lines[i].change === " ") {
			ordered.push(lines[i++]);
			continue;
		}
		const removed: DiffSearchLineCandidate[] = [];
		const added: DiffSearchLineCandidate[] = [];
		for (; i < lines.length && lines[i].change !== " "; i++) {
			(lines[i].change === "-" ? removed : added).push(lines[i]);
		}
		for (let row = 0; row < Math.max(removed.length, added.length); row++) {
			if (removed[row]) ordered.push(removed[row]);
			if (added[row]) ordered.push(added[row]);
		}
	}
	return ordered;
}

/** Every non-blank line of the file in on-screen order for the view mode; context appears once. */
export function collectDiffSearchCandidates(file: TaskDiffFile, viewMode: DiffViewMode = "unified"): DiffSearchLineCandidate[] {
	let entry = diffSearchCache.get(file);
	if (!entry) {
		entry = { lines: collectDiffSearchLines(file), byMode: {} };
		diffSearchCache.set(file, entry);
	}
	const cached = entry.byMode[viewMode];
	if (cached) {
		return cached;
	}
	const lines = viewMode === "split" ? interleaveChangeBlocks(entry.lines) : entry.lines;
	return (entry.byMode[viewMode] = lines.filter((line) => line.text));
}

function buildDiffSearchMatches(files: TaskDiffFile[], query: string, viewMode: DiffViewMode): DiffSearchMatch[] {
	const needle = foldCase(query.trim());
	if (!needle) {
		return [];
	}

	const matches: DiffSearchMatch[] = [];
	for (const file of files) {
		const filePath = getReviewFilePath(file);
		if (foldCase(filePath).includes(needle)) {
			matches.push({
				id: `${file.id}:path`,
				fileId: file.id,
				filePath,
				kind: "path",
				text: filePath,
				lineNumber: null,
				side: null,
				change: null,
				candidateIndex: -1,
			});
		}

		collectDiffSearchCandidates(file, viewMode).forEach((candidate, candidateIndex) => {
			if (!foldCase(candidate.text).includes(needle)) {
				return;
			}
			matches.push({
				id: `${file.id}:${candidate.side}:${candidate.lineNumber ?? "?"}:${candidate.text}`,
				fileId: file.id,
				filePath,
				kind: "content",
				text: candidate.text,
				lineNumber: candidate.lineNumber,
				side: candidate.side,
				change: candidate.change,
				candidateIndex,
			});
		});
	}

	return matches;
}

function renderHighlightedText(text: string, query: string, isCurrent = false): ReactNode {
	const needle = query.trim();
	if (!needle) {
		return text;
	}

	const lowerText = text.toLocaleLowerCase();
	const lowerNeedle = needle.toLocaleLowerCase();
	const parts: ReactNode[] = [];
	let from = 0;
	let matchIndex = 0;

	while (from < text.length) {
		const matchStart = lowerText.indexOf(lowerNeedle, from);
		if (matchStart === -1) {
			break;
		}
		if (matchStart > from) {
			parts.push(text.slice(from, matchStart));
		}
		const matchEnd = matchStart + needle.length;
		parts.push(
			<span
				key={`${text}:${matchStart}:${matchIndex}`}
				className={`dev3-diff-search-highlight${isCurrent && matchIndex === 0 ? " dev3-diff-search-current-hit" : ""}`}
			>
				{text.slice(matchStart, matchEnd)}
			</span>,
		);
		from = matchEnd;
		matchIndex += 1;
	}

	if (parts.length === 0) {
		return text;
	}
	if (from < text.length) {
		parts.push(text.slice(from));
	}
	return parts;
}

function clearDiffSearchDecorations(root: ParentNode | null) {
	if (!root) {
		return;
	}

	for (const line of root.querySelectorAll(".dev3-diff-search-match-line")) {
		line.classList.remove("dev3-diff-search-match-line");
	}
	for (const line of root.querySelectorAll(".dev3-diff-search-current-line")) {
		line.classList.remove("dev3-diff-search-current-line");
	}
}

const DIFF_FIND_HIGHLIGHTS = { rest: "dev3-diff-find", active: "dev3-diff-find-active" };
const DIFF_OPERATOR_SELECTOR = "[data-operator]";
const DIFF_CODE_CELL_SELECTOR = ".diff-line-content, .diff-line-old-content, .diff-line-new-content, [data-testid='mock-search-line-content']";

/**
 * The per-file / per-side / per-anchor-line map the diff widget API is keyed by,
 * derived from the task's flat review list. Threads sit on the range's end line,
 * where the widget and the composer render.
 */
function buildInlineCommentsState(comments: ReviewComment[]): InlineDiffCommentsState {
	const state: InlineDiffCommentsState = {};
	for (const comment of comments) {
		if (comment.anchor.kind !== "diff-line") continue;
		const { fileId, side, endLine } = comment.anchor;
		const fileComments = state[fileId] ?? (state[fileId] = createEmptyInlineCommentFileData());
		const slot = fileComments[side][endLine] ?? (fileComments[side][endLine] = { data: { comments: [] } });
		slot.data.comments.push(comment as InlineDiffComment);
	}
	return state;
}

function buildInlineReviewExportEntries(
	files: TaskDiffFile[],
	inlineComments: InlineDiffCommentsState,
): InlineReviewExportEntry[] {
	const fileOrder = new Map(files.map((file, index) => [file.id, index]));
	const result: InlineReviewExportEntry[] = [];

	for (const file of files) {
		const fileComments = inlineComments[file.id];
		if (!fileComments) {
			continue;
		}

		for (const side of ["oldFile", "newFile"] as const) {
			for (const thread of Object.values(fileComments[side])) {
				for (const comment of thread.data.comments) {
					const { anchor } = comment;
					result.push({
						id: comment.id,
						anchor: { ...anchor, filePath: getReviewFilePath(file) },
						fileId: file.id,
						filePath: getReviewFilePath(file),
						side: anchor.side,
						startLine: anchor.startLine,
						endLine: anchor.endLine,
						comment: comment.body,
						snippet: extractReviewSnippet(file, anchor.side, anchor.startLine, anchor.endLine),
						fileOrder: fileOrder.get(file.id) ?? Number.MAX_SAFE_INTEGER,
						createdAt: comment.createdAt,
						origin: "local",
						author: null,
						sentAt: comment.sentAt ?? null,
					});
				}
			}
		}
	}

	return result.sort(compareReviewExportEntries);
}

function compareReviewExportEntries(left: InlineReviewExportEntry, right: InlineReviewExportEntry): number {
	return (
		left.fileOrder - right.fileOrder
		|| left.startLine - right.startLine
		|| left.createdAt.localeCompare(right.createdAt)
	);
}

/**
 * Export entries for the GitHub review threads the user opted into the batch
 * export. Threads whose anchor no longer resolves against the current diff
 * (outdated / file absent) still export — with the original path/line and no
 * snippet — so the agent sees the reviewer's words either way.
 */
function buildGithubReviewExportEntries(
	files: TaskDiffFile[],
	threads: PRReviewThread[],
	selection: Record<string, boolean>,
): InlineReviewExportEntry[] {
	const fileOrder = new Map(files.map((file, index) => [file.id, index]));
	const result: InlineReviewExportEntry[] = [];

	for (const thread of threads) {
		if (!selection[thread.id]) {
			continue;
		}
		const location = locateThread(files, thread);
		const line = thread.line ?? thread.originalLine ?? 0;
		const comment = thread.comments
			.map((item) => (item.author ? `[${item.author}] ${item.body.trim()}` : item.body.trim()))
			.join("\n\n");
		const side: InlineCommentSideKey = thread.diffSide === "LEFT" ? "oldFile" : "newFile";
		result.push({
			id: thread.id,
			anchor: { kind: "diff-line", fileId: location?.file.id ?? thread.path, filePath: thread.path, side, startLine: line, endLine: line },
			fileId: location?.file.id ?? thread.path,
			filePath: thread.path,
			side,
			startLine: line,
			endLine: line,
			comment,
			snippet: location
				? extractReviewSnippet(location.file, location.side, location.line, location.line)
				: { before: null, after: null },
			fileOrder: location ? fileOrder.get(location.file.id) ?? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER,
			createdAt: thread.comments[0]?.createdAt ?? "",
			origin: "github",
			author: thread.comments[0]?.author ?? null,
			sentAt: null,
		});
	}

	return result.sort(compareReviewExportEntries);
}

/**
 * Comments made outside the diff — on artifacts, images, previewed files, the
 * terminal — belong to the same review: they list after the diff entries and
 * ride along in the batch send, so one click hands the agent everything the
 * user said about this task's output.
 */
function buildOtherReviewExportEntries(comments: ReviewComment[]): InlineReviewExportEntry[] {
	const result: InlineReviewExportEntry[] = [];
	for (const comment of comments) {
		if (comment.anchor.kind === "diff-line") continue;
		result.push({
			id: comment.id,
			anchor: comment.anchor,
			fileId: "",
			filePath: describeReviewAnchor(comment.anchor),
			side: "newFile",
			startLine: 0,
			endLine: 0,
			comment: comment.body,
			snippet: { before: null, after: null },
			fileOrder: Number.MAX_SAFE_INTEGER,
			createdAt: comment.createdAt,
			origin: "local",
			author: null,
			conversation: comment.conversation,
			sentAt: comment.sentAt ?? null,
		});
	}
	return result;
}

function toReviewPromptEntry(entry: InlineReviewExportEntry): ReviewPromptEntry {
	return {
		id: entry.origin === "local" ? entry.id : null,
		anchor: entry.anchor,
		comment: entry.comment,
		snippet: entry.snippet,
		origin: entry.origin,
		author: entry.author,
	};
}

function buildInlineReviewXml(entries: InlineReviewExportEntry[]): string {
	return buildReviewPrompt(entries.map(toReviewPromptEntry));
}

interface MarkdownPreviewThreadEntry {
	side: InlineCommentSideKey;
	lineNumber: number;
	thread: InlineDiffCommentThread;
}

/** Every local thread on the file, ordered the way the document reads. */
function collectMarkdownPreviewThreads(comments: InlineDiffCommentFileData): MarkdownPreviewThreadEntry[] {
	const entries: MarkdownPreviewThreadEntry[] = [];
	for (const side of ["newFile", "oldFile"] as const) {
		for (const [line, slot] of Object.entries(comments[side])) {
			if (slot.data.comments.length > 0) {
				entries.push({ side, lineNumber: Number(line), thread: slot.data });
			}
		}
	}
	return entries.sort((left, right) => left.lineNumber - right.lineNumber
		|| left.side.localeCompare(right.side));
}

function commentedLinesBySide(comments: InlineDiffCommentFileData): MarkdownCommentedLines {
	const build = (slots: Record<string, { data: InlineDiffCommentThread }>): Set<number> => {
		const lines = new Set<number>();
		for (const slot of Object.values(slots)) {
			for (const comment of slot.data.comments) {
				for (let line = comment.anchor.startLine; line <= comment.anchor.endLine; line++) {
					lines.add(line);
				}
			}
		}
		return lines;
	};
	return { oldFile: build(comments.oldFile), newFile: build(comments.newFile) };
}

/** A plain-document preview shows the only side that exists for that change. */
function getMarkdownPreviewSide(file: TaskDiffFile): InlineCommentSideKey {
	return file.status === "deleted" ? "oldFile" : "newFile";
}

interface MarkdownPreviewSelection extends MarkdownSelectionAnchor {
	/** Selection end, in coordinates of the preview container. */
	top: number;
	left: number;
}

/**
 * The markdown rendered preview as a review surface: selecting prose raises an
 * `Add comment` button (a rendered document has no gutter to hover), and the
 * file's existing comments render underneath so a new one is never invisible.
 */
function MarkdownPreviewReview({
	file,
	blocks,
	previewSource,
	imageBaseDir,
	imageRootDir,
	comments,
	githubThreadCount,
	onShowSourceDiff,
	onAddComment,
	onAddAndSendComment,
	editingCommentId,
	onStartEditComment,
	onCancelEditComment,
	onSaveEditComment,
	onDeleteComment,
	onReopenComment,
	onReplyComment,
	onSendComment,
	sendingCommentIds,
	registerCommentRef,
}: {
	file: TaskDiffFile;
	blocks: MarkdownDiffBlock[] | null;
	previewSource: string;
	imageBaseDir: string | null;
	imageRootDir: string | null | undefined;
	comments: InlineDiffCommentFileData;
	githubThreadCount: number;
	onShowSourceDiff: () => void;
	onAddComment: TaskDiffFileSectionProps["onAddComment"];
	onAddAndSendComment: TaskDiffFileSectionProps["onAddAndSendComment"];
	editingCommentId: string | null;
	onStartEditComment: (commentId: string) => void;
	onCancelEditComment: () => void;
	onSaveEditComment: (commentId: string, body: string) => Promise<boolean> | undefined;
	onDeleteComment: (commentId: string) => void;
	onReopenComment: (commentId: string) => void;
	onReplyComment: (commentId: string, body: string) => Promise<boolean>;
	onSendComment: (commentId: string) => void;
	sendingCommentIds: Record<string, boolean>;
	registerCommentRef: (commentId: string, element: HTMLDivElement | null) => void;
}) {
	const t = useT();
	const containerRef = useRef<HTMLDivElement | null>(null);
	const [selection, setSelection] = useState<MarkdownPreviewSelection | null>(null);
	const draft = useReviewDraft<MarkdownPreviewSelection & DraftLines>(useContext(ReviewOwner), `md:${file.id}`);
	const commentedLines = useMemo(() => commentedLinesBySide(comments), [comments]);
	const threads = useMemo(() => collectMarkdownPreviewThreads(comments), [comments]);
	const documentSide = getMarkdownPreviewSide(file);
	const documentPath = diffFilePath(file);

	// The button follows the live selection; the composer, once open, keeps the
	// range it was opened with even after the browser drops the highlight.
	useEffect(() => {
		function readSelection() {
			const container = containerRef.current;
			if (!container) return;
			const active = window.getSelection();
			const anchor = resolveMarkdownSelection(container, active);
			if (!anchor || !active) {
				setSelection(null);
				return;
			}
			const rects = active.getRangeAt(0).getClientRects();
			const last = rects[rects.length - 1] ?? active.getRangeAt(0).getBoundingClientRect();
			const host = container.getBoundingClientRect();
			setSelection({ ...anchor, top: last.bottom - host.top, left: Math.max(0, last.left - host.left) });
		}
		document.addEventListener("selectionchange", readSelection);
		return () => document.removeEventListener("selectionchange", readSelection);
	}, []);

	useEffect(() => setSelection(null), [file.id]);

	const active = useMemo(() => draft.place && followLine(file, draft.place), [file, draft.place]);
	const comment = (at: MarkdownPreviewSelection) => draft.open({ ...at, text: sideLines(file, at.side)[at.endLine - 1] });
	const closeComposer = (saved?: Promise<boolean>) => {
		draft.close(saved);
		setSelection(null);
		window.getSelection()?.removeAllRanges();
	};

	function revealLine(line: number) {
		const container = containerRef.current;
		if (container) revealMarkdownLine(container, line);
	}

	return (
		<div className="px-4 py-4" data-testid="diff-md-preview">
			{/* The open composer overhangs this file's section, and a later sibling
			    section would paint over it: the raised z-index makes the preview its
			    own stacking context so the card stays on top and clickable. */}
			<div ref={containerRef} className={active ? "relative z-20" : "relative"}>
				{previewSource.trim()
					? blocks
						? (
							<MarkdownRichDiff
								blocks={blocks}
								imageBaseDir={imageBaseDir}
								imageRootDir={imageRootDir}
								commentedLines={commentedLines}
							/>
						)
						: (
							<MarkdownDocument
								body={toRenderableMarkdown(previewSource, documentPath)}
								imageBaseDir={imageBaseDir}
								imageRootDir={imageRootDir}
								// A fenced diagram is one block whose lines no longer line up
								// with the file's, so `.mmd` carries no line anchors.
								sourceLines={isMermaidPath(documentPath)
									? null
									: { lineOffset: 1, commentedLines: commentedLines[documentSide] }}
							/>
						)
					: <div className="text-sm text-fg-muted">{t("infoPanel.diffMdPreviewEmpty")}</div>}

				{selection && !active && (
					<button
						type="button"
						data-testid="md-preview-add-comment"
						// Held on mousedown: the click itself would clear the selection first.
						onMouseDown={(event) => {
							event.preventDefault();
							comment(selection);
						}}
						onClick={() => comment(selection)}
						style={{ top: `${selection.top + 6}px`, left: `${selection.left}px` }}
						className="absolute z-10 inline-flex h-8 items-center gap-1.5 rounded-md border border-edge bg-overlay px-2.5 text-xs font-semibold text-fg shadow-lg transition-colors hover:border-edge-active hover:bg-overlay-hover"
					>
						<span
							aria-hidden="true"
							className="text-sm-plus leading-none"
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						>
							{"\uf075"}
						</span>
						<span>{t("infoPanel.diffCommentSubmit")}</span>
					</button>
				)}

				{active && (
					<div
						style={{ top: `${active.top + 6}px` }}
						className="absolute left-0 z-10 w-[min(34rem,100%)] overflow-hidden rounded-lg border border-edge glass-float shadow-2xl"
					>
						<ReviewComposer
							key={draft.id}
							anchorLabel={`${file.displayPath} · ${formatInlineCommentLineLabel(t, active.side, active.startLine, active.endLine)}`}
							initialValue={draft.body}
							onTextChange={draft.type}
							onCancel={() => closeComposer()}
							onSubmit={(body) => {
								closeComposer(onAddComment({
									fileId: file.id,
									side: active.side,
									startLine: active.startLine,
									endLine: active.endLine,
									body,
								}));
							}}
							onSubmitAndSend={(body) => {
								closeComposer(onAddAndSendComment({
									fileId: file.id,
									side: active.side,
									startLine: active.startLine,
									endLine: active.endLine,
									body,
								}));
							}}
						/>
					</div>
				)}
			</div>

			{threads.length > 0 && (
				<section className="mt-6 space-y-2 border-t border-edge pt-4" data-testid="md-preview-comments">
					<h4 className="text-xs font-semibold text-fg-2">
						{t.plural("infoPanel.diffMdPreviewCommentCount", threads.length)}
					</h4>
					{threads.map((entry) => (
						<div key={`${entry.side}:${entry.lineNumber}`} className="rounded-lg border border-edge bg-base/60">
							{/* The thread already prints its own line label, so this row is
							    the action, not a second copy of it. */}
							<button
								type="button"
								onClick={() => revealLine(entry.lineNumber)}
								aria-label={t("infoPanel.diffMdPreviewRevealAt", {
									location: formatInlineCommentLineLabel(
										t,
										entry.side,
										entry.thread.comments[0]?.anchor.startLine ?? entry.lineNumber,
										entry.lineNumber,
									),
								})}
								className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-micro text-fg-3 transition-colors hover:text-accent"
							>
								<span
									aria-hidden="true"
									className="leading-none"
									style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
								>
									{""}
								</span>
								<span>{t("infoPanel.diffMdPreviewReveal")}</span>
							</button>
							<ReviewThreadView
								comments={entry.thread.comments}
								label={formatThreadLineLabel(t, entry.thread, entry.side, entry.lineNumber)}
								registerCommentRef={registerCommentRef}
								editingCommentId={editingCommentId}
								onStartEdit={onStartEditComment}
								onCancelEdit={onCancelEditComment}
								onSaveEdit={onSaveEditComment}
								onDeleteComment={onDeleteComment}
								onReopenComment={onReopenComment}
								onReplyComment={onReplyComment}
								onSendComment={onSendComment}
								sendingCommentIds={sendingCommentIds}
							/>
						</div>
					))}
				</section>
			)}

			{githubThreadCount > 0 && (
				<button
					type="button"
					onClick={onShowSourceDiff}
					className="mt-4 text-xs text-accent underline decoration-accent/40 underline-offset-2 transition-colors hover:decoration-accent"
				>
					{t.plural("infoPanel.diffMdPreviewGithubThreads", githubThreadCount)}
				</button>
			)}
		</div>
	);
}

function hashText(value: string): string {
	let hash = 5381;
	for (let i = 0; i < value.length; i++) {
		hash = ((hash << 5) + hash) ^ value.charCodeAt(i);
	}
	return (hash >>> 0).toString(36);
}

function getFileReadSignature(taskId: string, file: TaskDiffFile): string {
	return `${taskId}:${file.oldPath ?? ""}:${file.newPath ?? ""}:${getDiffFileContentHash(file)}`;
}

// Hash of the diff payload (hunks + both sides of content). Combined with `file.id`,
// this produces a uuid that invalidates the @git-diff-view/core File cache whenever
// the diff content actually changes — see usage in the DiffFile constructor.
export function getDiffFileContentHash(file: TaskDiffFile): string {
	const payload = `${file.hunks?.join("\n") ?? ""}\u0001${file.oldContent}\u0000${file.newContent}`;
	return hashText(payload);
}

interface StoredMdPreview {
	last?: boolean;
	files: Record<string, boolean>;
}

function readStoredMdPreview(): StoredMdPreview {
	const result: StoredMdPreview = { files: {} };
	try {
		const parsed = JSON.parse(localStorage.getItem(LS_DIFF_MD_PREVIEW) ?? "null");
		if (typeof parsed?.last === "boolean") {
			result.last = parsed.last;
		}
		if (parsed?.files && typeof parsed.files === "object") {
			for (const [key, value] of Object.entries(parsed.files)) {
				if (typeof value === "boolean") {
					result.files[key] = value;
				}
			}
		}
	} catch {
		/* unavailable or corrupt storage — fall back to defaults */
	}
	return result;
}

function writeStoredMdPreview(key: string, preview: boolean): void {
	try {
		const stored = readStoredMdPreview();
		localStorage.setItem(LS_DIFF_MD_PREVIEW, JSON.stringify({
			last: preview,
			files: { ...stored.files, [key]: preview },
		}));
	} catch {
		/* ignore quota / privacy-mode errors */
	}
}

function getSkippedFileReadSignature(taskId: string, skipped: TaskDiffSkippedFile): string {
	const payload = `${skipped.status}:${skipped.reason}:${skipped.oldSize ?? ""}:${skipped.newSize ?? ""}`;
	return `${taskId}:${skipped.oldPath ?? ""}:${skipped.newPath ?? ""}:${hashText(payload)}`;
}

function readStoredReadState(): Record<string, boolean> {
	try {
		const raw = localStorage.getItem(LS_DIFF_READ_STATE);
		if (!raw) {
			return {};
		}
		const parsed = JSON.parse(raw);
		if (parsed && typeof parsed === "object") {
			return parsed as Record<string, boolean>;
		}
	} catch {}
	return {};
}

function writeStoredReadState(state: Record<string, boolean>): void {
	try {
		localStorage.setItem(LS_DIFF_READ_STATE, JSON.stringify(state));
	} catch {}
}

function normalizeDiffPath(value: string | null | undefined): string {
	return (value ?? "")
		.replace(/^\.?\//, "")
		.replace(/^[ab]\//, "");
}

function findDiffFileByPath(files: TaskDiffFile[], path: string | undefined): TaskDiffFile | null {
	if (!path) {
		return null;
	}
	const targetPath = normalizeDiffPath(path);
	return files.find((file) => (
		normalizeDiffPath(file.id) === targetPath
		|| normalizeDiffPath(file.displayPath) === targetPath
		|| normalizeDiffPath(file.newPath) === targetPath
		|| normalizeDiffPath(file.oldPath) === targetPath
	)) ?? null;
}

function diffFilePath(file: TaskDiffFile): string {
	return file.newPath ?? file.oldPath ?? file.displayPath;
}

/** Renderable documents — markdown and `.mmd` diagrams — get a per-file
 * source-diff ↔ rendered-preview toggle (issue #1063). */
export function isMarkdownDiffFile(file: TaskDiffFile): boolean {
	return isRenderableDocPath(diffFilePath(file));
}

/** Only a two-sided change has something to colour: added/untracked files are
 * all-new and deleted files all-gone, so those preview as a plain document. A
 * `.mmd` file has no prose blocks to diff — it always previews as the diagram. */
export function isMarkdownRichDiffFile(file: TaskDiffFile): boolean {
	return isMarkdownDiffFile(file)
		&& !isMermaidPath(diffFilePath(file))
		&& file.status !== "added" && file.status !== "untracked" && file.status !== "deleted";
}

/** Preview renders what the change produced: the new content, or for deletions
 * the old content (the only side that exists). */
export function getMarkdownPreviewSource(file: TaskDiffFile): string {
	return file.status === "deleted" ? file.oldContent : file.newContent;
}

function statusClassName(status: TaskDiffFileStatus): string {
	switch (status) {
		case "added":
		case "untracked":
			return "text-success bg-success/10 border-success/25";
		case "deleted":
			return "text-danger bg-danger/10 border-danger/25";
		case "renamed":
		case "copied":
			return "text-accent bg-accent/10 border-accent/25";
		default:
			return "text-fg-2 bg-raised border-edge";
	}
}

function formatSkippedSize(size: number | null): string {
	return size === null ? "—" : formatBytes(size);
}

function statusLabelLong(status: TaskDiffFileStatus, t: (key: any, vars?: any) => string): string {
	switch (status) {
		case "added":
			return t("infoPanel.diffStatusAdded");
		case "modified":
			return t("infoPanel.diffStatusModified");
		case "deleted":
			return t("infoPanel.diffStatusDeleted");
		case "renamed":
			return t("infoPanel.diffStatusRenamed");
		case "copied":
			return t("infoPanel.diffStatusCopied");
		case "type-changed":
			return t("infoPanel.diffStatusTypeChanged");
		case "untracked":
			return t("infoPanel.diffStatusUntracked");
		default:
			return status;
	}
}

function statusLabel(status: TaskDiffFileStatus): string {
	switch (status) {
		case "added":
			return "A";
		case "modified":
			return "M";
		case "deleted":
			return "D";
		case "renamed":
			return "R";
		case "copied":
			return "C";
		case "type-changed":
			return "T";
		case "untracked":
			return "?";
		default:
			return "•";
	}
}

function getFileDiffStats(file: TaskDiffFile): { insertions: number; deletions: number } {
	return { insertions: file.insertions, deletions: file.deletions };
}

function diffFileFullPath(file: TaskDiffFile | TaskDiffSkippedFile): string {
	return file.newPath ?? file.oldPath ?? file.displayPath;
}

// The backend assembles `files` by concatenating tracked-modified entries with untracked entries
// (see git.ts: `[...entries, ...untrackedEntries]`). This makes the right-panel list order out of
// sync with the alphabetical file tree on the left. Sorting both lists by their full path keeps
// the tree click → right-panel scroll mapping monotonic.
function sortTaskDiffResponse(response: TaskDiffResponse): TaskDiffResponse {
	const byPath = (left: TaskDiffFile | TaskDiffSkippedFile, right: TaskDiffFile | TaskDiffSkippedFile) =>
		diffFileFullPath(left).localeCompare(diffFileFullPath(right));
	return {
		...response,
		files: [...response.files].sort(byPath),
		skippedFiles: [...response.skippedFiles].sort(byPath),
	};
}

function buildDiffTree(files: TaskDiffFile[], skippedFiles: TaskDiffSkippedFile[]): DiffTreeNode[] {
	const root: DiffTreeNode[] = [];

	function findOrCreateFolder(children: DiffTreeNode[], name: string, path: string): DiffTreeFolderNode {
		const existing = children.find((child): child is DiffTreeFolderNode => child.type === "folder" && child.name === name);
		if (existing) {
			return existing;
		}
		const nextFolder: DiffTreeFolderNode = {
			type: "folder",
			key: `folder:${path}`,
			name,
			path,
			children: [],
		};
		children.push(nextFolder);
		return nextFolder;
	}

	function sortNodes(nodes: DiffTreeNode[]): DiffTreeNode[] {
		nodes.sort((left, right) => {
			if (left.type !== right.type) {
				return left.type === "folder" ? -1 : 1;
			}
			return left.name.localeCompare(right.name);
		});
		for (const node of nodes) {
			if (node.type === "folder") {
				sortNodes(node.children);
			}
		}
		return nodes;
	}

	function insertFileNode(fullPath: string, node: DiffTreeFileNode): void {
		const segments = fullPath.split("/").filter(Boolean);
		if (segments.length === 0) {
			return;
		}
		let currentChildren = root;
		let currentPath = "";
		for (let index = 0; index < segments.length - 1; index++) {
			const segment = segments[index];
			currentPath = currentPath ? `${currentPath}/${segment}` : segment;
			currentChildren = findOrCreateFolder(currentChildren, segment, currentPath).children;
		}
		currentChildren.push({ ...node, name: segments[segments.length - 1] });
	}

	for (const file of files) {
		const fullPath = file.newPath ?? file.oldPath ?? file.displayPath;
		insertFileNode(fullPath, {
			type: "file",
			key: `file:${file.id}`,
			name: "",
			path: fullPath,
			fileId: file.id,
			status: file.status,
		});
	}

	for (const skipped of skippedFiles) {
		const fullPath = skipped.newPath ?? skipped.oldPath ?? skipped.displayPath;
		insertFileNode(fullPath, {
			type: "file",
			key: `file:${skipped.id}`,
			name: "",
			path: fullPath,
			fileId: skipped.id,
			status: skipped.status,
			skipped: skipped.reason,
		});
	}

	return sortNodes(root);
}

// Depth-first fileId order that matches how the left tree renders (folders first, then files,
// alphabetical within each). The right panel and skipped list follow this so their order can
// never diverge from the tree the user reads top-to-bottom.
export function flattenDiffTree(nodes: DiffTreeNode[]): string[] {
	const fileIds: string[] = [];
	for (const node of nodes) {
		if (node.type === "folder") {
			fileIds.push(...flattenDiffTree(node.children));
		} else {
			fileIds.push(node.fileId);
		}
	}
	return fileIds;
}

function TaskDiffFileSection({
	file,
	worktreePath,
	diffLib,
	resolvedTheme,
	viewMode,
	searchQuery,
	isCurrentPathMatch,
	searchReveal,
	comments,
	eager,
	expanded,
	isRead,
	onAddComment,
	onAddAndSendComment,
	editingCommentId,
	onStartEditComment,
	onCancelEditComment,
	onSaveEditComment,
	onDeleteComment,
	onReopenComment,
	onReplyComment,
	onSendComment,
	sendingCommentIds,
	onToggleExpanded,
	onToggleRead,
	mdPreview,
	onToggleMdPreview,
	registerCommentRef,
	sectionRef,
	githubThreads,
	githubExportSelection,
	onToggleThreadExport,
	onSendThreadToAgent,
	threadSendStates,
}: TaskDiffFileSectionProps) {
	const t = useT();
	const fileStats = getFileDiffStats(file);
	const [outdatedOpen, setOutdatedOpen] = useState(false);
	const [activated, setActivated] = useState(eager);
	const [diffFile, setDiffFile] = useState<DiffInstance | null>(null);
	const [buildError, setBuildError] = useState<string | null>(null);
	const [copiedPath, setCopiedPath] = useState(false);
	const hostRef = useRef<HTMLDivElement | null>(null);
	const diffInstanceRef = useRef<DiffInstance | null>(null);
	const builtModesRef = useRef<Set<DiffViewMode>>(new Set());
	const isFirstExpandedEffectRef = useRef(true);
	const copiedPathResetRef = useRef<number | null>(null);
	const dragHostRef = useRef<HTMLDivElement | null>(null);
	const widgetHookRef = useRef<{ getReadonlyState: () => { setWidget: (arg: { side?: number; lineNumber?: number }) => void } } | null>(null);
	const gutterDragRef = useRef<{ side: InlineCommentSideKey; sideNum: number; anchor: number; current: number } | null>(null);
	const [pendingRange, setPendingRange] = useState<{ side: InlineCommentSideKey; startLine: number; endLine: number } | null>(null);
	const draft = useReviewDraft<DraftLines>(useContext(ReviewOwner), `diff:${file.id}`);

	const clearRangeHighlight = useCallback(() => {
		dragHostRef.current
			?.querySelectorAll(".dev3-diff-line-range")
			.forEach((row) => row.classList.remove("dev3-diff-line-range"));
	}, []);

	// Read the side + line number from a gutter cell. Handles both layouts:
	//  - split:   cell `.diff-line-{old,new}-num` with a `[data-line-num]` span
	//  - unified: cell `.diff-line-num` with `[data-line-old-num]`/`[data-line-new-num]` spans
	// `lockedSide` constrains which side to read in unified mode (and is used to
	// reject rows that belong to the other side in split mode).
	const readGutterCell = useCallback((cell: Element | null, lockedSide?: InlineCommentSideKey): { side: InlineCommentSideKey; line: number } | null => {
		if (!cell) {
			return null;
		}
		const readAttr = (attr: string): number => Number(cell.querySelector(`[${attr}]`)?.getAttribute(attr) ?? NaN);
		if (cell.classList.contains("diff-line-old-num")) {
			const line = readAttr("data-line-num");
			return Number.isFinite(line) ? { side: "oldFile", line } : null;
		}
		if (cell.classList.contains("diff-line-new-num")) {
			const line = readAttr("data-line-num");
			return Number.isFinite(line) ? { side: "newFile", line } : null;
		}
		// Unified: pick the locked side, else prefer the new side when present.
		const oldLine = readAttr("data-line-old-num");
		const newLine = readAttr("data-line-new-num");
		if (lockedSide === "oldFile") {
			return Number.isFinite(oldLine) ? { side: "oldFile", line: oldLine } : null;
		}
		if (lockedSide === "newFile") {
			return Number.isFinite(newLine) ? { side: "newFile", line: newLine } : null;
		}
		if (Number.isFinite(newLine)) {
			return { side: "newFile", line: newLine };
		}
		return Number.isFinite(oldLine) ? { side: "oldFile", line: oldLine } : null;
	}, []);

	const applyRangeHighlight = useCallback((side: InlineCommentSideKey, a: number, b: number) => {
		const host = dragHostRef.current;
		if (!host) {
			return;
		}
		const lo = Math.min(a, b);
		const hi = Math.max(a, b);
		host.querySelectorAll(".dev3-diff-line-range").forEach((row) => row.classList.remove("dev3-diff-line-range"));
		host.querySelectorAll(".diff-line-old-num, .diff-line-new-num, .diff-line-num").forEach((cell) => {
			const info = readGutterCell(cell, side);
			if (info && info.side === side && info.line >= lo && info.line <= hi) {
				cell.closest(".diff-line")?.classList.add("dev3-diff-line-range");
			}
		});
	}, [readGutterCell]);

	// Re-apply the range highlight after React commits (the library re-renders the
	// table rows when the composer widget opens, which wipes manually-added classes).
	useEffect(() => {
		if (pendingRange) {
			applyRangeHighlight(pendingRange.side, pendingRange.startLine, pendingRange.endLine);
		} else {
			clearRangeHighlight();
		}
	}, [pendingRange, diffFile, applyRangeHighlight, clearRangeHighlight]);

	const handleGutterMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
		if (event.button !== 0) {
			return;
		}
		const target = event.target as HTMLElement;
		// Let the hover "+" widget handle single-line comments.
		if (target.closest(".diff-add-widget, .diff-add-widget-wrapper")) {
			return;
		}
		const numCell = target.closest(".diff-line-old-num, .diff-line-new-num, .diff-line-num");
		const anchorInfo = readGutterCell(numCell);
		if (!anchorInfo) {
			return;
		}
		const sideKey = anchorInfo.side;
		const sideNum = sideKey === "oldFile" ? diffLib.SplitSide.old : diffLib.SplitSide.new;
		const lineValue = anchorInfo.line;
		// Prevent native text selection while dragging across the gutter.
		event.preventDefault();
		gutterDragRef.current = { side: sideKey, sideNum, anchor: lineValue, current: lineValue };
		setPendingRange(null);
		dragHostRef.current?.classList.add("dev3-diff-selecting");
		applyRangeHighlight(sideKey, lineValue, lineValue);

		const onMove = (moveEvent: MouseEvent) => {
			const drag = gutterDragRef.current;
			if (!drag) {
				return;
			}
			const row = (moveEvent.target as HTMLElement | null)?.closest(".diff-line");
			if (!row || !dragHostRef.current?.contains(row)) {
				return;
			}
			const cell = row.querySelector(".diff-line-old-num, .diff-line-new-num, .diff-line-num");
			const info = readGutterCell(cell, drag.side);
			if (!info || info.side !== drag.side || info.line === drag.current) {
				return;
			}
			drag.current = info.line;
			applyRangeHighlight(drag.side, drag.anchor, info.line);
		};

		const onUp = () => {
			document.removeEventListener("mousemove", onMove);
			document.removeEventListener("mouseup", onUp);
			const drag = gutterDragRef.current;
			gutterDragRef.current = null;
			dragHostRef.current?.classList.remove("dev3-diff-selecting");
			if (!drag) {
				return;
			}
			const lo = Math.min(drag.anchor, drag.current);
			const hi = Math.max(drag.anchor, drag.current);
			if (lo === hi) {
				// No range dragged — leave single-line commenting to the "+" widget.
				clearRangeHighlight();
				return;
			}
			setPendingRange({ side: drag.side, startLine: lo, endLine: hi });
			widgetHookRef.current?.getReadonlyState().setWidget({ side: drag.sideNum, lineNumber: hi });
		};

		document.addEventListener("mousemove", onMove);
		document.addEventListener("mouseup", onUp);
	}, [diffLib, readGutterCell, applyRangeHighlight, clearRangeHighlight]);

	useEffect(() => {
		setActivated(eager);
		isFirstExpandedEffectRef.current = true;
	}, [eager, file.id]);

	useEffect(() => {
		diffInstanceRef.current = null;
		builtModesRef.current = new Set();
		setDiffFile(null);
		setBuildError(null);
	}, [diffLib, file.hunks, file.id, file.newContent, file.newPath, file.oldContent, file.oldPath]);

	useEffect(() => () => {
		if (copiedPathResetRef.current !== null) {
			window.clearTimeout(copiedPathResetRef.current);
		}
	}, []);

	useEffect(() => {
		if (isFirstExpandedEffectRef.current) {
			isFirstExpandedEffectRef.current = false;
			return;
		}
		if (expanded) {
			setActivated(true);
		}
	}, [expanded]);

	useEffect(() => {
		if (activated) {
			return;
		}

		const element = hostRef.current;
		if (!element) {
			return;
		}
		if (typeof IntersectionObserver === "undefined") {
			setActivated(true);
			return;
		}

		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						setActivated(true);
						observer.disconnect();
						break;
					}
				}
			},
			{ rootMargin: "2000px 0px" },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [activated]);

	// Search covers lines folded inside collapsed context, so the current hit
	// expands the file when its line is not rendered.
	const searchRevealRef = useRef(searchReveal);
	searchRevealRef.current = searchReveal;
	const revealSearchHit = useCallback(() => {
		const instance = diffInstanceRef.current;
		const reveal = searchRevealRef.current;
		if (!instance || !reveal || !builtModesRef.current.has(viewMode)) {
			return;
		}
		if (isLineRenderedInDiff(instance, viewMode, diffLib.SplitSide, reveal.side, reveal.line)) {
			return;
		}
		instance.onAllExpand(viewMode);
	}, [diffLib, viewMode]);
	useEffect(() => {
		revealSearchHit();
	}, [diffFile, searchReveal, revealSearchHit]);

	useEffect(() => {
		if (!activated) {
			return;
		}

		let cancelled = false;

		const timer = window.setTimeout(() => {
			try {
				let nextDiffFile = diffInstanceRef.current;
				if (!nextDiffFile) {
					const oldPath = file.oldPath ?? file.newPath ?? "/dev/null";
					const newPath = file.newPath ?? file.oldPath ?? "/dev/null";
					// The @git-diff-view/core cache is keyed by uuid alone (ignores file content).
					// Using a stable `file.id` across re-renders returns a stale cached File after
					// the branch is rebased or the diff changes. Mix a content hash into the uuid
					// so the cache invalidates when the old/new content or hunks change.
					const diffCacheUuid = `${file.id}:${getDiffFileContentHash(file)}`;
					nextDiffFile = file.hunks
						? new diffLib.DiffFile(oldPath, file.oldContent, newPath, file.newContent, file.hunks, undefined, undefined, diffCacheUuid)
						: diffLib.generateDiffFile(oldPath, file.oldContent, newPath, file.newContent);
					nextDiffFile.initTheme(resolvedTheme);
					nextDiffFile.initRaw();
					// Populate syntax-highlight data up front so the first render of
					// <DiffView diffViewHighlight> already reads colored tokens. The
					// library's own post-mount initSyntax + notifyAll does not reliably
					// re-render the memoized line rows, leaving the diff unhighlighted.
					nextDiffFile.initSyntax();
					diffInstanceRef.current = nextDiffFile;
				} else {
					nextDiffFile.initTheme(resolvedTheme);
				}
				if (!builtModesRef.current.has(viewMode)) {
					if (viewMode === "split") {
						nextDiffFile.buildSplitDiffLines();
					} else {
						nextDiffFile.buildUnifiedDiffLines();
					}
					builtModesRef.current.add(viewMode);
				}
				if (!cancelled) {
					revealSearchHit();
					setBuildError(null);
					setDiffFile(nextDiffFile);
				}
			} catch (err) {
				if (!cancelled) {
					setBuildError(String(err));
					setDiffFile(null);
				}
			}
		}, 0);

		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [activated, diffLib, file.hunks, file.id, file.newContent, file.newPath, file.oldContent, file.oldPath, resolvedTheme, viewMode]);

	const DiffView = diffLib.DiffView;
	const diffMode = viewMode === "split" ? diffLib.DiffModeEnum.Split : diffLib.DiffModeEnum.Unified;
	const diffRenderKey = `${file.id}:${viewMode}:${resolvedTheme}:${getDiffFileContentHash(file)}`;
	const copiedFilePath = getCopiedFilePath(worktreePath, file);
	const isMdFile = isMarkdownDiffFile(file);
	const showMdPreview = isMdFile && mdPreview;
	const mdPreviewSource = getMarkdownPreviewSource(file);
	// Two-sided changes preview as a GitHub-style rich diff (added blocks green,
	// removed blocks red); pure adds/deletes have nothing to compare against.
	const mdRichDiffBlocks = useMarkdownDiffBlocks(file.oldContent, file.newContent);
	const mdDiffBlocks = isMarkdownRichDiffFile(file) ? mdRichDiffBlocks : null;
	// An unfinished comment opens at its lines again: after a restart, and after the diff was drawn anew.
	const draftPlace = draft.place;
	useEffect(() => {
		if (!draftPlace || !diffFile || showMdPreview) return;
		const { side, startLine, endLine } = followLine(file, draftPlace);
		if (startLine !== endLine) setPendingRange({ side, startLine, endLine });
		widgetHookRef.current?.getReadonlyState().setWidget({ side: side === "oldFile" ? diffLib.SplitSide.old : diffLib.SplitSide.new, lineNumber: endLine });
		// Only what redraws the diff, never the draft's own typing.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [diffFile, diffRenderKey, expanded, showMdPreview, draft.revision]);
	// Images the document references live next to it in the worktree; without a
	// worktree (project diff) there is nothing on disk to point at.
	const mdImageBaseDir = worktreePath ? copiedFilePath.slice(0, copiedFilePath.lastIndexOf("/")) : null;

	// The built diff instance is the only honest source of "is this line on
	// screen" (the backend ships hunks: null — the library computes the diff
	// itself), so the inline-vs-outdated partition waits for diffFile.
	const githubPartition = useMemo(() => {
		if (!githubThreads?.length || !diffFile) {
			return null;
		}
		return partitionThreadsForDiff(githubThreads, (side, line) =>
			isLineRenderedInDiff(diffFile, viewMode, diffLib.SplitSide, side, line));
	}, [githubThreads, diffFile, viewMode, diffLib]);
	// Threads on a file whose diff never finished building must not vanish:
	// until the partition exists they all count as unanchored.
	const githubOutdatedThreads = githubPartition?.outdated ?? githubThreads ?? [];

	// The diff library takes one extend-data slot per side+line, so local
	// comments and GitHub threads anchored to the same line merge into one
	// payload and render stacked inside renderExtendLine.
	const extendData = useMemo(() => {
		const merged: { oldFile: Record<string, { data: ExtendLineData }>; newFile: Record<string, { data: ExtendLineData }> } = {
			oldFile: {},
			newFile: {},
		};
		for (const side of ["oldFile", "newFile"] as const) {
			for (const [line, slot] of Object.entries(comments[side])) {
				merged[side][line] = { data: { local: slot.data } };
			}
			const githubSide = githubPartition?.inline[side];
			if (githubSide) {
				for (const [line, threads] of Object.entries(githubSide)) {
					merged[side][line] = { data: { ...merged[side][line]?.data, github: threads } };
				}
			}
		}
		return merged;
	}, [comments, githubPartition]);

	function handleCopyPath() {
		navigator.clipboard.writeText(copiedFilePath).then(() => {
			setCopiedPath(true);
			if (copiedPathResetRef.current !== null) {
				window.clearTimeout(copiedPathResetRef.current);
			}
			copiedPathResetRef.current = window.setTimeout(() => {
				setCopiedPath(false);
				copiedPathResetRef.current = null;
			}, 1500);
		}).catch(() => {});
	}

	return (
		<div
			ref={(element) => {
				hostRef.current = element;
				sectionRef(element);
			}}
			className={`border border-edge rounded-xl ${isRead ? "bg-elevated" : "bg-raised"}`}
			data-file-id={file.id}
			data-scroll-anchor-pending={expanded && !showMdPreview && !buildError && !diffFile ? "" : undefined}
		>
			{/* Its own query container: what squeezes this row is the pane, not the
			    window — a phone viewport can hold a full-width diff, while a desktop
			    window with both side panels open holds a ~300px one. */}
			<div className={`sticky top-0 z-10 px-4 py-3 border-b border-edge flex flex-wrap items-center gap-3 backdrop-blur [container-type:inline-size] ${isRead ? "bg-elevated/95" : "bg-raised/95"}`}>
				{/* basis keeps the identity column from collapsing: without it the
				    trailing controls win the space at medium widths and the path
				    shrinks to a one-character-per-line column instead of wrapping.
				    Last resort under ~22rem of pane: stack instead of starving. */}
				<div className="min-w-0 flex-1 basis-[15rem] flex items-center gap-2 [@container(max-width:22rem)]:flex-wrap">
					<span className={`inline-flex items-center justify-center min-w-[1.5rem] px-1.5 py-0.5 rounded-md border text-micro font-bold ${statusClassName(file.status)}`}>
						{statusLabel(file.status)}
					</span>

					{/* Warning, not danger: danger already means "deleted" one badge to the
					    left, and most edits to these files are legitimate. This says "read
					    the commands", not "something is broken". */}
					{isExecutableConfigPath(file.newPath ?? file.oldPath ?? file.displayPath) && (
						<Tooltip content={t("infoPanel.diffExecConfig")} detail={t("ttip.infoPanel.diffExecConfig")}>
							<span
								data-testid="diff-exec-config-badge"
								data-help-id="diff.exec-config"
								className="inline-flex flex-shrink-0 items-center gap-1 px-1.5 py-0.5 rounded-md border text-micro font-bold bg-warning/10 text-warning-strong border-warning/25"
							>
								<span aria-hidden>⚠</span>
								{/* The word costs the file name ~39px. Under ~28rem of pane it
								    goes screen-reader-only: the sign plus its tooltip carry the
								    warning, and the name a reviewer navigates by wins the room. */}
								<span className="[@container(max-width:28rem)]:sr-only">
									{t("infoPanel.diffExecConfigBadge")}
								</span>
							</span>
						</Tooltip>
					)}

					{/* Path, copy and +/− travel as one wrap unit with `basis: auto`, so the
					    narrowest panes drop the whole group onto its own full-width row
					    instead of starving the file name down to a few characters. */}
					<div className="min-w-0 flex-auto flex items-center gap-2">
						<button
							onClick={onToggleExpanded}
							aria-expanded={expanded}
							className="min-w-0 flex items-center text-left hover:text-fg transition-colors"
							title={file.displayPath}
						>
							{(() => {
								// One line at every width, never a multi-row wrap: the
								// directory part truncates away while the basename always
								// stays visible (it is what identifies the file).
								const slashIdx = file.displayPath.lastIndexOf("/");
								const dirPart = slashIdx >= 0 ? file.displayPath.slice(0, slashIdx + 1) : "";
								const basePart = slashIdx >= 0 ? file.displayPath.slice(slashIdx + 1) : file.displayPath;
								return (
									<span
										data-testid="diff-file-header-path"
										className={`min-w-0 flex w-full items-baseline font-mono text-sm ${isRead ? "text-fg-muted line-through decoration-1" : "text-fg"}${isCurrentPathMatch ? " dev3-diff-search-current-hit" : ""}`}
									>
										{dirPart && (
											<span className="min-w-0 truncate opacity-70">
												{renderHighlightedText(dirPart, searchQuery, false)}
											</span>
										)}
										<span className="min-w-0 max-w-full shrink-0 truncate">
											{renderHighlightedText(basePart, searchQuery, isCurrentPathMatch)}
										</span>
									</span>
								);
							})()}
						</button>

						{/* Quiet ghost square: a bordered, filled box here out-sized the
						    file identity it sits next to (the status badge and the +/− pill
						    are both ~22px). Touch keeps the 44px target. */}
						<button
							type="button"
							onClick={handleCopyPath}
							aria-label={copiedPath
								? t("infoPanel.diffFilePathCopied", { file: copiedFilePath })
								: t("infoPanel.diffCopyFilePath", { file: copiedFilePath })}
							title={copiedPath
								? t("infoPanel.diffFilePathCopied", { file: copiedFilePath })
								: t("infoPanel.diffCopyFilePath", { file: copiedFilePath })}
							className={`inline-flex h-11 w-11 md:h-7 md:w-7 flex-shrink-0 items-center justify-center rounded-md transition-colors ${
								copiedPath ? "text-success" : "text-fg-3 hover:bg-elevated-hover hover:text-fg"
							}`}
						>
							<span
								aria-hidden="true"
								className="text-sm-plus leading-none"
								style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
							>
								{copiedPath ? "\uF00C" : "\uF4BB"}
							</span>
						</button>

						{(fileStats.insertions > 0 || fileStats.deletions > 0) && (
							<span className="inline-flex items-center gap-1.5 rounded-md border border-edge bg-base/80 px-2 py-0.5 text-micro font-mono">
								{fileStats.insertions > 0 && <span className="text-success">+{fileStats.insertions}</span>}
								{fileStats.deletions > 0 && <span className="text-danger">−{fileStats.deletions}</span>}
							</span>
						)}
					</div>
				</div>

				{isMdFile && (
					<button
						type="button"
						onClick={onToggleMdPreview}
						aria-pressed={mdPreview}
						aria-label={t("infoPanel.diffMdPreviewFile", { file: file.displayPath })}
						title={t("infoPanel.diffMdPreviewFile", { file: file.displayPath })}
						className={`task-anim inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors ${mdPreview ? "border-accent/30 bg-accent/10 text-accent hover:bg-accent/20" : "secondary-lift text-fg-2"}`}
					>
						<EyeIcon className="w-[0.95rem] h-[0.95rem] flex-shrink-0" />
						<span>{t("infoPanel.diffMdPreview")}</span>
					</button>
				)}

				<label className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${isRead ? "border-success/30 bg-success/10 text-success" : "secondary-lift text-fg-2"}`}>
					<input
						type="checkbox"
						checked={isRead}
						onChange={onToggleRead}
						aria-label={t("infoPanel.diffReadFile", { file: file.displayPath })}
						className="sr-only"
					/>
					<span
						aria-hidden="true"
						className={`inline-flex h-4 w-4 items-center justify-center rounded-[4px] border text-micro leading-none ${isRead ? "border-success bg-success text-base-ink" : "border-edge bg-base text-transparent"}`}
					>
						{"\u2713"}
					</span>
					<span>{t("infoPanel.diffRead")}</span>
				</label>

				<button
					onClick={onToggleExpanded}
					aria-label={expanded ? t("infoPanel.diffCollapseFile", { file: file.displayPath }) : t("infoPanel.diffExpandFile", { file: file.displayPath })}
					aria-expanded={expanded}
					className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center secondary-lift rounded-md border text-base-sm leading-none text-fg-2 transition-colors"
				>
					{expanded ? "\u25BE" : "\u25B8"}
				</button>
			</div>

			{expanded && (
				showMdPreview ? (
					<MarkdownPreviewReview
						file={file}
						blocks={mdDiffBlocks}
						previewSource={mdPreviewSource}
						imageBaseDir={mdImageBaseDir}
						imageRootDir={worktreePath}
						comments={comments}
						githubThreadCount={githubThreads?.length ?? 0}
						onShowSourceDiff={onToggleMdPreview}
						onAddComment={onAddComment}
						onAddAndSendComment={onAddAndSendComment}
						editingCommentId={editingCommentId}
						onStartEditComment={onStartEditComment}
						onCancelEditComment={onCancelEditComment}
						onSaveEditComment={onSaveEditComment}
						onDeleteComment={onDeleteComment}
						onReopenComment={onReopenComment}
						onReplyComment={onReplyComment}
						onSendComment={onSendComment}
						sendingCommentIds={sendingCommentIds}
						registerCommentRef={registerCommentRef}
					/>
				) : buildError ? (
					<div className="px-4 py-5 text-sm text-danger">{buildError}</div>
				) : diffFile ? (
					<>
					<div ref={dragHostRef} className="dev3-diff-drag-host" onMouseDown={handleGutterMouseDown}>
					<DiffView
						key={diffRenderKey}
						diffFile={diffFile}
						diffViewTheme={resolvedTheme}
						diffViewMode={diffMode}
						diffViewWrap={false}
						diffViewHighlight={true}
						diffViewAddWidget
						extendData={extendData}
						onCreateUseWidgetHook={(hook: typeof widgetHookRef.current) => { widgetHookRef.current = hook; }}
						renderWidgetLine={({ lineNumber, side, onClose }: { lineNumber: number; side: number; onClose: () => void }) => {
							const sideKey = getInlineCommentSideKey(side, diffLib.SplitSide);
							const isPendingRange = pendingRange?.side === sideKey && pendingRange.endLine === lineNumber;
							const startLine = isPendingRange ? pendingRange.startLine : lineNumber;
							const closeComposer = (saved?: Promise<boolean>) => {
								draft.close(saved);
								onClose();
								setPendingRange(null);
								clearRangeHighlight();
							};
							return (
								<ReviewComposer
									key={`${draft.id}:${sideKey}:${lineNumber}`}
									anchorLabel={`${file.displayPath} · ${formatInlineCommentLineLabel(t, sideKey, startLine, lineNumber)}`}
									initialValue={draft.body}
									onTextChange={(body) => draft.write({ side: sideKey, startLine, endLine: lineNumber, text: sideLines(file, sideKey)[lineNumber - 1] }, body)}
									onCancel={() => closeComposer()}
									onSubmit={(body) => {
										closeComposer(onAddComment({
											fileId: file.id,
											side: sideKey,
											startLine,
											endLine: lineNumber,
											body,
										}));
									}}
									onSubmitAndSend={(body) => {
										closeComposer(onAddAndSendComment({
											fileId: file.id,
											side: sideKey,
											startLine,
											endLine: lineNumber,
											body,
										}));
									}}
								/>
							);
						}}
						renderExtendLine={({ data, lineNumber, side }: { data?: ExtendLineData; lineNumber: number; side: number }) => (
							<>
								{data?.github?.map((thread) => (
									<GithubThreadView
										key={thread.id}
										thread={thread}
										exportSelected={!!githubExportSelection[thread.id]}
										onToggleExport={onToggleThreadExport}
										onSendToAgent={onSendThreadToAgent}
										sendState={threadSendStates[thread.id]}
										registerRef={registerCommentRef}
									/>
								))}
								{data?.local && (
									<ReviewThreadView
										comments={data.local.comments}
										label={formatThreadLineLabel(t, data.local, getInlineCommentSideKey(side, diffLib.SplitSide), lineNumber)}
										registerCommentRef={registerCommentRef}
										editingCommentId={editingCommentId}
										onStartEdit={onStartEditComment}
										onCancelEdit={onCancelEditComment}
										onSaveEdit={onSaveEditComment}
										onDeleteComment={onDeleteComment}
										onReopenComment={onReopenComment}
										onReplyComment={onReplyComment}
										onSendComment={onSendComment}
										sendingCommentIds={sendingCommentIds}
									/>
								)}
							</>
						)}
						className="diff-tailwindcss-wrapper"
					/>
					</div>
					<OutdatedThreadsGroup
						threads={githubOutdatedThreads}
						open={outdatedOpen}
						onToggle={() => setOutdatedOpen((current) => !current)}
						exportSelection={githubExportSelection}
						onToggleExport={onToggleThreadExport}
						onSendToAgent={onSendThreadToAgent}
						sendStates={threadSendStates}
						registerRef={registerCommentRef}
					/>
					</>
				) : (
					<div className="p-4 space-y-3 animate-pulse">
						<div className="h-4 w-36 rounded bg-elevated" />
						<div className="h-24 rounded bg-base" />
					</div>
				)
			)}
		</div>
	);
}

function TaskDiffViewer({ task, project, request, onBack, navigationGuardRef }: TaskDiffViewerProps) {
	const t = useT();
	const resolvedTheme = useResolvedTheme();
	const toolbarRef = useRef<HTMLDivElement | null>(null);
	// The toolbar also registers as chrome the toast stack starts below.
	const setToolbarNode = useCallback((node: HTMLDivElement | null) => {
		toolbarRef.current = node;
		const release = toastClearanceRef(node);
		return () => {
			release?.();
			toolbarRef.current = null;
		};
	}, []);
	const scrollRegionRef = useRef<HTMLDivElement | null>(null);
	const sectionsRootRef = useRef<HTMLDivElement | null>(null);
	const scrollAnchorRef = useRef<ReturnType<typeof anchorScrollRegion> | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
	const fileButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
	const pendingScrollFrameRef = useRef<number | null>(null);
	const scrollSpyFrameRef = useRef<number | null>(null);
	const pendingCommentScrollFrameRef = useRef<number | null>(null);
	const pendingSearchScrollFrameRef = useRef<number | null>(null);
	const activeSearchMatchRef = useRef<DiffSearchMatch | null>(null);
	const commentRefs = useRef<Record<string, HTMLDivElement | null>>({});
	const [diffLib, setDiffLib] = useState<DiffLibrary | null>(null);
	const [payload, setPayload] = useState<TaskDiffResponse | null>(null);
	const [currentRequest, setCurrentRequest] = useState<TaskInlineDiffRequest>(() => applyPreferredDiffMode(request));
	const [requestVersion, setRequestVersion] = useState(0);
	// `recent` mode's trailing-commit count. Deliberately NOT persisted: it resets
	// to DEFAULT_RECENT_COUNT on every open so the default is always "last commit".
	const [recentCount, setRecentCount] = useState(DEFAULT_RECENT_COUNT);
	const [recentMenuOpen, setRecentMenuOpen] = useState(false);
	const recentMenuRef = useRef<HTMLDivElement | null>(null);
	const recentCaretRef = useRef<HTMLButtonElement | null>(null);
	const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
	const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});
	const [readFiles, setReadFiles] = useState<Record<string, boolean>>({});
	const [activeFileId, setActiveFileId] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [showLoadingState, setShowLoadingState] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [viewMode, setViewMode] = useState<DiffViewMode | null>(null);
	// Per-file markdown source-diff ↔ rendered-preview switch. Session entries come
	// from user toggles and the search flip; the stored snapshot is read once at
	// mount, so a toggle never changes other files until the next open.
	const [mdPreviewFiles, setMdPreviewFiles] = useState<Record<string, boolean>>({});
	const [storedMdPreview] = useState(readStoredMdPreview);
	function resolveMdPreview(file: TaskDiffFile, session: Record<string, boolean>): boolean {
		return session[file.id]
			?? storedMdPreview.files[`${task.id}:${getReviewFilePath(file)}`]
			?? storedMdPreview.last
			?? true;
	}
	// The review lives on the task record and is shared with the artifact viewer
	// and the agent's CLI; this viewer only projects it onto the widget map.
	const review = useTaskReview(task, project.id);
	const { sendReply } = useReviewSend(task.id, project.id, review);
	const inlineComments = useMemo(() => buildInlineCommentsState(review.comments), [review.comments]);
	const importLegacyReview = review.importMany;
	const [copiedReviewXml, setCopiedReviewXml] = useState(false);
	const [reviewSendState, setReviewSendState] = useState<"sending" | "sent" | undefined>();
	// In-flight per-comment sends. The "sent" half of the state is not here: it
	// lives on the comment itself (`sentAt`) so it survives reload with the review.
	const [sendingCommentIds, setSendingCommentIds] = useState<Record<string, boolean>>({});
	const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
	// GitHub PR review layer (read-only). Fetched once per diff open when the
	// task carries a sticky PR; the refresh button re-fetches with force. The
	// export selection and send states are deliberately session-local — unlike
	// local comments, the source of truth lives on GitHub.
	const [prComments, setPrComments] = useState<TaskPRCommentsPayload | null>(null);
	const [prCommentsError, setPrCommentsError] = useState<string | null>(null);
	const [prCommentsRefreshing, setPrCommentsRefreshing] = useState(false);
	const [showResolvedThreads, setShowResolvedThreads] = useState(false);
	const [githubExportSelection, setGithubExportSelection] = useState<Record<string, boolean>>({});
	const [threadSendStates, setThreadSendStates] = useState<Record<string, ThreadSendState>>({});
	const prFetchSeqRef = useRef(0);
	const [isSearchOpen, setIsSearchOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [activeSearchId, setActiveSearchId] = useState<string | null>(null);
	const [searchActivation, setSearchActivation] = useState(0);
	const [filesCollapsed, setFilesCollapsed] = useState<boolean>(() => readFilesCollapsed());
	// Narrow (phone / narrow window): the 22rem files aside cannot sit beside the
	// diff — it would starve the diff to a sliver. Instead the diff owns the full
	// width and the file list moves into a bottom sheet behind a "Files" button.
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const [filesSheetOpen, setFilesSheetOpen] = useState(false);
	const [modeSheetOpen, setModeSheetOpen] = useState(false);
	// Split view is unusable at phone width (two code columns); force Unified on
	// narrow, and close the files sheet if the viewport widens back out.
	useEffect(() => {
		if (narrow && viewMode === "split") setViewMode("unified");
		if (!narrow) {
			setFilesSheetOpen(false);
			setModeSheetOpen(false);
		}
	}, [narrow, viewMode]);
	const [includeTests, setIncludeTests] = useIncludeTestsInDiff();
	// Dismiss the recent-commits preset popover on outside click or Escape.
	useEffect(() => {
		if (!recentMenuOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node;
			if (recentMenuRef.current?.contains(target) || recentCaretRef.current?.contains(target)) {
				return;
			}
			setRecentMenuOpen(false);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				setRecentMenuOpen(false);
				recentCaretRef.current?.focus();
			}
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [recentMenuOpen]);
	const toggleFilesCollapsed = useCallback(() => {
		setFilesCollapsed((prev) => {
			const next = !prev;
			writeFilesCollapsed(next);
			return next;
		});
	}, []);
	const visibleFiles = useMemo(
		() => (payload ? (includeTests ? payload.files : payload.files.filter((f) => !isTestFile(f.displayPath))) : []),
		[payload, includeTests],
	);
	const visibleSkippedFiles = useMemo(
		() => (payload ? (includeTests ? payload.skippedFiles : payload.skippedFiles.filter((f) => !isTestFile(f.displayPath))) : []),
		[payload, includeTests],
	);
	const hiddenTestCount = payload
		? (payload.files.length - visibleFiles.length) + (payload.skippedFiles.length - visibleSkippedFiles.length)
		: 0;
	const visibleSummary = useMemo(() => {
		if (!payload) return { files: 0, insertions: 0, deletions: 0 };
		if (includeTests) return payload.summary;
		let insertions = 0;
		let deletions = 0;
		for (const file of visibleFiles) {
			const stats = getFileDiffStats(file);
			insertions += stats.insertions;
			deletions += stats.deletions;
		}
		return { files: visibleFiles.length + visibleSkippedFiles.length, insertions, deletions };
	}, [payload, includeTests, visibleFiles, visibleSkippedFiles]);
	const fileTree = useMemo(
		() => (payload ? buildDiffTree(visibleFiles, visibleSkippedFiles) : []),
		[payload, visibleFiles, visibleSkippedFiles],
	);
	// Render the right panel and skipped list in the tree's depth-first order so they always
	// match the left file tree the user scans top-to-bottom (folders-first tree order != flat
	// path sort whenever a file and a subfolder share a directory level).
	const { orderedVisibleFiles, orderedVisibleSkippedFiles } = useMemo(() => {
		const fileOrder = flattenDiffTree(fileTree);
		const filesById = new Map(visibleFiles.map((file) => [file.id, file]));
		const skippedById = new Map(visibleSkippedFiles.map((file) => [file.id, file]));
		const orderedFiles: TaskDiffFile[] = [];
		const orderedSkipped: TaskDiffSkippedFile[] = [];
		for (const fileId of fileOrder) {
			const file = filesById.get(fileId);
			if (file) {
				orderedFiles.push(file);
				continue;
			}
			const skipped = skippedById.get(fileId);
			if (skipped) {
				orderedSkipped.push(skipped);
			}
		}
		return { orderedVisibleFiles: orderedFiles, orderedVisibleSkippedFiles: orderedSkipped };
	}, [fileTree, visibleFiles, visibleSkippedFiles]);
	const reviewExportEntries = payload
		? [
			...buildInlineReviewExportEntries(visibleFiles, inlineComments),
			...buildGithubReviewExportEntries(visibleFiles, prComments?.threads ?? [], githubExportSelection),
			...buildOtherReviewExportEntries(review.comments),
		].sort(compareReviewExportEntries)
		: [];
	// Comments already sent one-by-one stay listed (greyed, marked) but leave the
	// payload, so a later batch send never re-delivers what the agent already has.
	const pendingReviewExportEntries = reviewExportEntries.filter((entry) => entry.sentAt === null);
	const sentReviewCommentCount = reviewExportEntries.length - pendingReviewExportEntries.length;
	const reviewExportXml = buildInlineReviewXml(pendingReviewExportEntries);
	useEffect(() => {
		setReviewSendState(undefined);
	}, [reviewExportXml]);

	const fetchPrComments = useCallback((force: boolean) => {
		if (task.prNumber == null) {
			return;
		}
		const seq = ++prFetchSeqRef.current;
		setPrCommentsRefreshing(true);
		api.request.getTaskPrComments({ taskId: task.id, projectId: project.id, force })
			.then((result) => {
				if (prFetchSeqRef.current !== seq) return;
				setPrComments(result);
				setPrCommentsError(null);
			})
			.catch((err) => {
				if (prFetchSeqRef.current !== seq) return;
				setPrCommentsError(String(err));
			})
			.finally(() => {
				if (prFetchSeqRef.current === seq) setPrCommentsRefreshing(false);
			});
	}, [project.id, task.id, task.prNumber]);

	useEffect(() => {
		setPrComments(null);
		setPrCommentsError(null);
		setGithubExportSelection({});
		setThreadSendStates({});
		fetchPrComments(false);
	}, [fetchPrComments]);

	// GitHub threads anchor onto PR-diff line numbers, which only the branch
	// mode renders; other modes surface a "view in Branch diff" hint instead.
	const githubThreadGroups = useMemo(() => {
		if (!prComments || currentRequest.mode !== "branch") {
			return null;
		}
		return groupGithubThreadsByFile(visibleFiles, prComments.threads, { showResolved: showResolvedThreads });
	}, [prComments, currentRequest.mode, visibleFiles, showResolvedThreads]);
	// "N unresolved comments" in the PR status popover deep-links here: arm on
	// every request that carries the flag, consume (below) once both the diff and
	// the PR comment payload are in. Mode switches drop the flag, so a jump never
	// replays after the user starts navigating on their own.
	const threadFocusPendingRef = useRef(false);
	useEffect(() => {
		threadFocusPendingRef.current = !!currentRequest.focusFirstUnresolvedThread;
	}, [currentRequest]);
	const searchMatches = useMemo(
		() => (payload ? buildDiffSearchMatches(orderedVisibleFiles, searchQuery, viewMode ?? "unified") : []),
		[payload, searchQuery, orderedVisibleFiles, viewMode],
	);
	// Keyed by id, not index: a new query yields a new list, and a stale index would point at a foreign hit.
	const activeSearchIndex = searchMatches.findIndex((match) => match.id === activeSearchId);
	const currentSearchMatch = searchMatches[activeSearchIndex] ?? null;
	// A fresh object per activation, so stepping back onto a hit re-expands a file the user folded again.
	const searchReveal = useMemo<DiffSearchReveal | null>(() => (
		currentSearchMatch?.kind === "content" && currentSearchMatch.side && currentSearchMatch.lineNumber !== null
			? { fileId: currentSearchMatch.fileId, side: currentSearchMatch.side, line: currentSearchMatch.lineNumber, nonce: searchActivation }
			: null
	), [currentSearchMatch, searchActivation]);

	// The inline review is persisted on the task record, so leaving the viewer
	// never discards anything — close immediately without a
	// "discard review?" prompt.
	const requestClose = useCallback(() => {
		onBack();
	}, [onBack]);

	// The review used to be treated as "unsaved until copied", gating navigation
	// behind the shared unsaved-changes modal. Persistence makes the clipboard a
	// transport rather than the store, so the diff viewer is never dirty: clear any
	// guard a previous surface left on the shared ref.
	useEffect(() => {
		if (!navigationGuardRef) {
			return;
		}
		navigationGuardRef.current = null;
		return () => {
			navigationGuardRef.current = null;
		};
	}, [navigationGuardRef]);

	// Reviews used to live in localStorage; sweep what is left of that store.
	useEffect(() => {
		pruneLegacyReviews();
	}, []);

	const isInitialRequestSyncRef = useRef(true);

	useEffect(() => {
		setCurrentRequest(applyPreferredDiffMode(request));
		// N is per-open, never persisted: every fresh diff open starts at "last commit".
		setRecentCount(DEFAULT_RECENT_COUNT);
		if (isInitialRequestSyncRef.current) {
			isInitialRequestSyncRef.current = false;
			return;
		}
		setRequestVersion((version) => version + 1);
	}, [request]);

	useEffect(() => {
		let cancelled = false;

		api.request.getGlobalSettings()
			.then((settings) => {
				if (!cancelled) {
					setViewMode(resolveDiffViewMode(settings.defaultDiffViewMode, window.screen.availWidth));
				}
			})
			.catch(() => {
				if (!cancelled) {
					setViewMode(resolveAutoDiffViewMode(window.screen.availWidth));
				}
			});

		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			const isMetaFind = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f";
			if (isMetaFind) {
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation?.();
				setIsSearchOpen(true);
				window.requestAnimationFrame(() => {
					const input = searchInputRef.current;
					if (!input) {
						return;
					}
					input.focus();
					input.select();
				});
				return;
			}

			if (event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey) {
				return;
			}

			if (isSearchOpen) {
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation?.();
				if (searchQuery.trim()) {
					setSearchQuery("");
					setActiveSearchId(null);
				} else {
					setIsSearchOpen(false);
				}
				return;
			}

			event.preventDefault();
			event.stopPropagation();
			event.stopImmediatePropagation?.();
			requestClose();
		};

		window.addEventListener("keydown", onKeyDown, { capture: true });
		return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
	}, [isSearchOpen, requestClose, searchQuery]);

	useEffect(() => () => {
		if (pendingScrollFrameRef.current !== null) {
			window.cancelAnimationFrame(pendingScrollFrameRef.current);
		}
		if (pendingCommentScrollFrameRef.current !== null) {
			window.cancelAnimationFrame(pendingCommentScrollFrameRef.current);
		}
		if (pendingSearchScrollFrameRef.current !== null) {
			window.cancelAnimationFrame(pendingSearchScrollFrameRef.current);
		}
	}, []);

	useEffect(() => {
		let cancelled = false;

		Promise.all([
			import("@git-diff-view/react"),
			import("@git-diff-view/file"),
			import("@git-diff-view/core"),
		]).then(([reactLib, fileLib, coreLib]) => {
			if (cancelled) {
				return;
			}
			// The highlighter is a shared singleton; raise its line cap so large
			// files get syntax-highlighted instead of falling back to plain text.
			coreLib.highlighter.setMaxLineToIgnoreSyntax(SYNTAX_HIGHLIGHT_MAX_LINES);
			setDiffLib({
				DiffView: reactLib.DiffView,
				DiffFile: reactLib.DiffFile,
				DiffModeEnum: reactLib.DiffModeEnum,
				SplitSide: reactLib.SplitSide,
				generateDiffFile: fileLib.generateDiffFile,
			});
		}).catch((err) => {
			if (cancelled) {
				return;
			}
			setError(String(err));
			setLoading(false);
		});

		return () => {
			cancelled = true;
		};
	}, []);

	const isBusy = loading || !diffLib || !viewMode;

	useEffect(() => {
		if (!isBusy) {
			setShowLoadingState(false);
			return;
		}

		const timer = window.setTimeout(() => setShowLoadingState(true), 300);
		return () => window.clearTimeout(timer);
	}, [isBusy]);

	useEffect(() => {
		let cancelled = false;

		setLoading(true);
		setError(null);
		setPayload(null);

		api.request.getTaskDiff({
			taskId: task.id,
			projectId: project.id,
			mode: currentRequest.mode,
			compareRef: currentRequest.compareRef,
			compareLabel: currentRequest.compareLabel,
			count: currentRequest.mode === "recent" ? recentCount : undefined,
		}).then((result) => {
			if (cancelled) {
				return;
			}
			setPayload(sortTaskDiffResponse(result));
			setLoading(false);
		}).catch((err) => {
			if (cancelled) {
				return;
			}
			setError(String(err));
			setLoading(false);
		});

		return () => {
			cancelled = true;
		};
	}, [currentRequest.compareLabel, currentRequest.compareRef, currentRequest.mode, recentCount, project.id, requestVersion, task.id]);

	useEffect(() => {
		if (!payload) {
			setCollapsedFolders({});
			setExpandedFiles({});
			setReadFiles({});
			setActiveFileId(null);
			setEditingCommentId(null);
			return;
		}

		const storedReadState = readStoredReadState();
		const nextReadFiles: Record<string, boolean> = Object.fromEntries(
			payload.files.map((file) => [file.id, !!storedReadState[getFileReadSignature(task.id, file)]]),
		);
		for (const skipped of payload.skippedFiles) {
			nextReadFiles[skipped.id] = !!storedReadState[getSkippedFileReadSignature(task.id, skipped)];
		}
		const nextExpandedFiles = Object.fromEntries(
			payload.files.map((file) => [file.id, !nextReadFiles[file.id]]),
		);
		const focusedFile = currentRequest.focusFile ? findDiffFileByPath(payload.files, currentRequest.focusFile) : null;
		const initialActiveFileId = focusedFile?.id ?? orderedVisibleFiles[0]?.id ?? payload.files[0]?.id ?? null;
		setCollapsedFolders({});
		setExpandedFiles(nextExpandedFiles);
		setReadFiles(nextReadFiles);
		setActiveFileId(initialActiveFileId);
		setEditingCommentId(null);
		// A review this browser still holds from before comments lived on the task
		// record is carried over once. The old key is the only other copy, so it
		// goes only once the task record has actually taken the import.
		const legacy = readLegacyReview(task.id);
		if (legacy.length > 0) {
			const legacyTaskId = task.id;
			void importLegacyReview(legacy).then((saved) => {
				if (saved) dropLegacyReview(legacyTaskId);
			});
		}
	}, [currentRequest.focusFile, importLegacyReview, payload, task.id]);

	useEffect(() => {
		const region = scrollRegionRef.current;
		if (!region) return;
		const handle = anchorScrollRegion(region, "[data-file-id]");
		scrollAnchorRef.current = handle;
		return () => handle.dispose();
	}, []);

	// Scroll spy: as the user scrolls the diff, highlight the file whose section is currently
	// under the reading line (just below the sticky toolbar). rAF-throttled; only commits a
	// state change when the active file actually changes.
	useEffect(() => {
		const region = scrollRegionRef.current;
		if (!region || orderedVisibleFiles.length === 0) {
			return;
		}
		const computeActiveFile = () => {
			scrollSpyFrameRef.current = null;
			const regionTop = region.getBoundingClientRect().top;
			const toolbarHeight = toolbarRef.current?.getBoundingClientRect().height ?? 0;
			const readingLine = regionTop + toolbarHeight + 8;
			let candidate: string | null = orderedVisibleFiles[0]?.id ?? null;
			for (const file of orderedVisibleFiles) {
				const section = sectionRefs.current[file.id];
				if (!section) {
					continue;
				}
				if (section.getBoundingClientRect().top - 1 <= readingLine) {
					candidate = file.id;
				} else {
					break;
				}
			}
			if (candidate) {
				setActiveFileId((prev) => (prev === candidate ? prev : candidate));
			}
		};
		const onScroll = () => {
			if (scrollSpyFrameRef.current !== null) {
				return;
			}
			scrollSpyFrameRef.current = window.requestAnimationFrame(computeActiveFile);
		};
		region.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			region.removeEventListener("scroll", onScroll);
			if (scrollSpyFrameRef.current !== null) {
				window.cancelAnimationFrame(scrollSpyFrameRef.current);
				scrollSpyFrameRef.current = null;
			}
		};
	}, [orderedVisibleFiles]);

	// Keep the active file in view in the left tree whether it changed via the scroll spy or a
	// jump. block:"nearest" only nudges the left list (a sibling of the diff scroll region).
	useEffect(() => {
		if (!activeFileId) {
			return;
		}
		fileButtonRefs.current[activeFileId]?.scrollIntoView({ block: "nearest" });
	}, [activeFileId]);

	function addInlineComment({
		fileId,
		side,
		startLine,
		endLine,
		body,
	}: {
		fileId: string;
		side: InlineCommentSideKey;
		startLine: number;
		endLine: number;
		body: string;
	}) {
		const trimmedBody = body.trim();
		if (!trimmedBody) {
			return null;
		}

		const lo = Math.min(startLine, endLine);
		const hi = Math.max(startLine, endLine);
		const file = visibleFiles.find((item) => item.id === fileId);
		const nextComment: InlineDiffComment = {
			// A UUID, not a path-derived id: `dev3 review` resolves 8-character prefixes.
			id: crypto.randomUUID(),
			body: trimmedBody,
			createdAt: new Date().toISOString(),
			anchor: { kind: "diff-line", fileId, filePath: file ? getReviewFilePath(file) : fileId, side, startLine: lo, endLine: hi },
		};
		return { id: nextComment.id, saved: review.add(nextComment) };
	}

	/**
	 * Composer fast lane: park the comment, ship it to the agent, drop it on
	 * success. The comment lands in the review first so a failed send leaves it
	 * recoverable instead of vaporising what the reviewer typed.
	 */
	function addAndSendInlineComment(params: {
		fileId: string;
		side: InlineCommentSideKey;
		startLine: number;
		endLine: number;
		body: string;
	}) {
		const file = visibleFiles.find((item) => item.id === params.fileId);
		const added = addInlineComment(params);
		if (!file || !added) {
			return;
		}
		const commentId = added.id;
		const lo = Math.min(params.startLine, params.endLine);
		const hi = Math.max(params.startLine, params.endLine);
		const entry: InlineReviewExportEntry = {
			id: commentId,
			anchor: { kind: "diff-line", fileId: file.id, filePath: getReviewFilePath(file), side: params.side, startLine: lo, endLine: hi },
			fileId: file.id,
			filePath: getReviewFilePath(file),
			side: params.side,
			startLine: lo,
			endLine: hi,
			comment: params.body.trim(),
			snippet: extractReviewSnippet(file, params.side, lo, hi),
			fileOrder: 0,
			createdAt: new Date().toISOString(),
			origin: "local",
			author: null,
			sentAt: null,
		};
		setSendingCommentIds((current) => ({ ...current, [commentId]: true }));
		api.request.sendAgentMessageNow({ taskId: task.id, projectId: project.id, text: buildInlineReviewXml([entry]) })
			.then((result) => {
				// Marked, never deleted: a resolved RPC proves the keys were handed
				// over, not that the agent ingested them, so the text must survive.
				review.markSent([commentId]);
				// Held behind the agent's open prompt: the host's toast says so instead.
				if (!heldBehindPrompt(result)) toast.success(result?.spilledPath
					? t("infoPanel.diffReviewSendCommentSuccessFile", { path: result.spilledPath })
					: t("infoPanel.diffReviewSendCommentSuccess"), { taskId: task.id, keepsCorner: true });
			})
			.catch((err) => {
				toast.error(t("infoPanel.diffReviewSendCommentFailed", { error: String(err) }), { taskId: task.id });
			})
			.finally(() => {
				setSendingCommentIds((current) => {
					const next = { ...current };
					delete next[commentId];
					return next;
				});
			});
		return added.saved;
	}

	function toggleThreadExport(threadId: string) {
		setGithubExportSelection((current) => ({ ...current, [threadId]: !current[threadId] }));
	}

	function sendThreadToAgent(thread: PRReviewThread) {
		const prompt = buildThreadFixPrompt(thread, locateThread(visibleFiles, thread));
		setThreadSendStates((current) => ({ ...current, [thread.id]: "sending" }));
		api.request.sendAgentMessageNow({ taskId: task.id, projectId: project.id, text: prompt, composed: true })
			.then((result) => {
				setThreadSendStates((current) => ({ ...current, [thread.id]: "sent" }));
				// Held behind the agent's open prompt: the host's toast says so instead.
				if (!heldBehindPrompt(result)) toast.success(result?.spilledPath
					? t("infoPanel.prSendToAgentSuccessFile", { path: result.spilledPath })
					: t("infoPanel.prSendToAgentSuccess"), { taskId: task.id });
			})
			.catch((err) => {
				setThreadSendStates((current) => ({ ...current, [thread.id]: undefined }));
				toast.error(t("infoPanel.prSendToAgentFailed", { error: String(err) }), { taskId: task.id });
			});
	}

	function replyToInlineComment(commentId: string, body: string): Promise<boolean> {
		const comment = review.comments.find((item) => item.id === commentId);
		return comment ? sendReply(comment, body) : Promise.resolve(false);
	}

	function sendInlineCommentToAgent(commentId: string) {
		const entry = reviewExportEntries.find((item) => item.id === commentId);
		if (!entry || sendingCommentIds[commentId]) {
			return;
		}
		const prompt = buildInlineReviewXml([entry]);
		setSendingCommentIds((current) => ({ ...current, [commentId]: true }));
		api.request.sendAgentMessageNow({ taskId: task.id, projectId: project.id, text: prompt, conversation: entry.conversation })
			.then((result) => {
				review.markSent([commentId]);
				// Held behind the agent's open prompt: the host's toast says so instead.
				if (!heldBehindPrompt(result)) toast.success(result?.spilledPath
					? t("infoPanel.diffReviewSendCommentSuccessFile", { path: result.spilledPath })
					: t("infoPanel.diffReviewSendCommentSuccess"), { taskId: task.id, keepsCorner: true });
			})
			.catch((err) => {
				toast.error(t("infoPanel.diffReviewSendCommentFailed", { error: String(err) }), { taskId: task.id });
			})
			.finally(() => {
				setSendingCommentIds((current) => {
					const next = { ...current };
					delete next[commentId];
					return next;
				});
			});
	}

	function handleCopyReviewXml() {
		const snapshot = reviewExportXml;
		navigator.clipboard.writeText(snapshot).then(() => {
			setCopiedReviewXml(true);
			window.setTimeout(() => setCopiedReviewXml(false), 1500);
		}).catch(() => {});
	}

	function handleSendReviewToAgent() {
		if (pendingReviewExportEntries.length === 0) {
			return;
		}
		setReviewSendState("sending");
		Promise.all(byConversation(pendingReviewExportEntries).map(async (part) => {
			const result = await api.request.sendAgentMessageNow({ taskId: task.id, projectId: project.id, text: buildInlineReviewXml(part), conversation: part[0].conversation });
			const sentIds = part.filter((entry) => entry.origin === "local").map((entry) => entry.id);
			// Sent comments are marked, never destroyed. A resolved RPC only means
			// the keys reached the terminal — the agent's TUI can still drop them —
			// so wiping here silently ate reviews that never arrived.
			void review.markSent(sentIds);
			return result;
		}))
			.then((results) => {
				setReviewSendState("sent");
				const result = results.find(heldBehindPrompt) ?? results.find((each) => each?.spilledPath) ?? results[0];
				setEditingCommentId(null);
				// Held behind the agent's open prompt: the host's toast says so instead.
				if (!heldBehindPrompt(result)) toast.success(result?.spilledPath
					? t("infoPanel.diffReviewExportSendSuccessFile", { path: result.spilledPath })
					: t("infoPanel.diffReviewExportSendSuccess"), { taskId: task.id });
			})
			.catch((err) => {
				setReviewSendState(undefined);
				toast.error(t("infoPanel.diffReviewExportSendFailed", { error: String(err) }), { taskId: task.id });
			});
	}

	function handleResetReview() {
		confirm({
			title: t("infoPanel.diffReviewResetConfirmTitle"),
			message: t("infoPanel.diffReviewResetConfirmMessage"),
			confirmLabel: t("infoPanel.diffReviewResetConfirmLabel"),
			danger: true,
		})
			.then((confirmed) => {
				if (!confirmed) {
					return;
				}
				review.clear();
				setEditingCommentId(null);
			})
			.catch(() => {});
	}

	function registerCommentRef(commentId: string, element: HTMLDivElement | null) {
		commentRefs.current[commentId] = element;
	}

	useEffect(() => {
		if (!payload || !currentRequest.focusFile) {
			return;
		}
		const targetFile = findDiffFileByPath(payload.files, currentRequest.focusFile);
		if (!targetFile) {
			return;
		}
		setExpandedFiles((current) => ({
			...current,
			[targetFile.id]: true,
		}));
		setActiveFileId(targetFile.id);
		scrollToFile(targetFile.id, { behavior: "smooth", retries: 4 });
	}, [currentRequest.focusFile, payload]);

	// Consume the armed thread-focus flag: jump to the first unresolved GitHub
	// thread in rendered-file order. Deliberately NOT consumed while either the
	// diff or the PR comments are still loading — whichever arrives last triggers
	// the jump. Threads on files outside the diff live in the Conversation block,
	// which already sits at the top of the freshly opened viewer.
	useEffect(() => {
		if (!threadFocusPendingRef.current || !payload || !githubThreadGroups) {
			return;
		}
		threadFocusPendingRef.current = false;
		for (const file of visibleFiles) {
			const firstUnresolved = githubThreadGroups.byFile[file.id]?.find((thread) => !thread.isResolved);
			if (firstUnresolved) {
				scrollToComment(firstUnresolved.id, file.id);
				return;
			}
		}
	}, [payload, githubThreadGroups, visibleFiles]);

	useEffect(() => {
		setCopiedReviewXml(false);
	}, [reviewExportXml]);

	useEffect(() => {
		if (!searchQuery.trim()) {
			setActiveSearchId(null);
			activeSearchMatchRef.current = null;
			cancelPendingSearchScroll();
			return;
		}
		if (searchMatches.length === 0) {
			cancelPendingSearchScroll();
			return;
		}
		// Typing keeps the current hit when it survives, else moves to the next one in diff order.
		const previous = activeSearchMatchRef.current;
		if (!previous) {
			activateSearchMatch(0);
			return;
		}
		const survivor = searchMatches.find((match) => match.id === previous.id);
		if (survivor) {
			activeSearchMatchRef.current = survivor;
			return;
		}
		// Positions are recomputed against the current files: the list may come from a reload or a filter change.
		const fileIndex = new Map(orderedVisibleFiles.map((file, index) => [file.id, index]));
		const previousFile = fileIndex.get(previous.fileId);
		const next = previousFile === undefined ? -1 : searchMatches.findIndex((match) => (
			(fileIndex.get(match.fileId) ?? -1) - previousFile || match.candidateIndex - previous.candidateIndex
		) >= 0);
		activateSearchMatch(Math.max(next, 0));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [searchMatches, searchQuery]);

	useEffect(() => {
		const root = scrollRegionRef.current;
		clearDiffSearchDecorations(root);
		if (!root || !searchQuery.trim()) {
			return;
		}

		const paint = () => {
			clearDiffSearchDecorations(root);
			const currentElement = currentSearchMatch ? findSearchMatchElement(currentSearchMatch) : null;
			const currentCell = currentElement
				? (currentElement.matches(DIFF_CODE_CELL_SELECTOR) ? currentElement : currentElement.querySelector<HTMLElement>(DIFF_CODE_CELL_SELECTOR))
				: null;
			currentElement?.classList.add("dev3-diff-search-current-line");

			// The current row goes first so a hit past the cap still gets its (active) highlight.
			const ranges: Range[] = [];
			const collect = (cell: HTMLElement) => {
				const found = collectJoinedFindRanges(cell, searchQuery, DIFF_OPERATOR_SELECTOR, MAX_FIND_MATCHES - ranges.length);
				if (found.length > 0) {
					cell.closest<HTMLElement>("[data-line], tr, .diff-line")?.classList.add("dev3-diff-search-match-line");
					ranges.push(...found);
				}
			};
			if (currentCell) {
				collect(currentCell);
			}
			const activeIndex = ranges.length > 0 ? 0 : -1;
			for (const cell of root.querySelectorAll<HTMLElement>(DIFF_CODE_CELL_SELECTOR)) {
				if (ranges.length >= MAX_FIND_MATCHES) {
					break;
				}
				if (cell !== currentCell) {
					collect(cell);
				}
			}
			paintFindRanges(ranges, activeIndex, DIFF_FIND_HIGHLIGHTS);
		};
		// A bad range must never reach the error boundary and take the window down.
		const decorate = () => {
			try {
				paint();
			} catch (error) {
				console.warn("[diff-search] highlight failed", error);
			}
		};

		decorate();
		// Lazy build, "expand all" and view-mode switches replace the rows after this effect ran.
		let frame: number | null = null;
		const observer = new MutationObserver(() => {
			frame ??= window.requestAnimationFrame(() => {
				frame = null;
				decorate();
			});
		});
		observer.observe(sectionsRootRef.current ?? root, { childList: true, subtree: true });

		return () => {
			observer.disconnect();
			if (frame !== null) {
				window.cancelAnimationFrame(frame);
			}
			clearDiffSearchDecorations(root);
			clearFindHighlights(DIFF_FIND_HIGHLIGHTS);
		};
	}, [currentSearchMatch, searchQuery, expandedFiles, viewMode]);

	function getScrollOffset(fileId: string): number | null {
		const scrollRegion = scrollRegionRef.current;
		const section = sectionRefs.current[fileId];
		if (!scrollRegion || !section) {
			return null;
		}
		const scrollRegionRect = scrollRegion.getBoundingClientRect();
		const sectionRect = section.getBoundingClientRect();
		const toolbarHeight = toolbarRef.current?.getBoundingClientRect().height ?? 0;
		return sectionRect.top - scrollRegionRect.top - toolbarHeight - 8;
	}

	function cancelPendingScroll() {
		if (pendingScrollFrameRef.current !== null) {
			window.cancelAnimationFrame(pendingScrollFrameRef.current);
			pendingScrollFrameRef.current = null;
		}
	}

	function cancelPendingCommentScroll() {
		if (pendingCommentScrollFrameRef.current !== null) {
			window.cancelAnimationFrame(pendingCommentScrollFrameRef.current);
			pendingCommentScrollFrameRef.current = null;
		}
	}

	function cancelPendingSearchScroll() {
		if (pendingSearchScrollFrameRef.current !== null) {
			window.cancelAnimationFrame(pendingSearchScrollFrameRef.current);
			pendingSearchScrollFrameRef.current = null;
		}
	}

	function alignFileScroll(
		fileId: string,
		behavior: ScrollBehavior,
		retriesLeft: number,
		onSettled?: () => void,
	) {
		const scrollRegion = scrollRegionRef.current;
		const offset = getScrollOffset(fileId);
		if (!scrollRegion || offset === null) {
			pendingScrollFrameRef.current = null;
			onSettled?.();
			return;
		}

		if (Math.abs(offset) <= 4) {
			pendingScrollFrameRef.current = null;
			onSettled?.();
			return;
		}

		scrollRegion.scrollTo({
			top: Math.max(0, scrollRegion.scrollTop + offset),
			behavior,
		});
		scrollAnchorRef.current?.reanchor();

		if (retriesLeft <= 0) {
			pendingScrollFrameRef.current = null;
			onSettled?.();
			return;
		}

		pendingScrollFrameRef.current = window.requestAnimationFrame(() => {
			alignFileScroll(fileId, "auto", retriesLeft - 1, onSettled);
		});
	}

	function scrollToFile(
		fileId: string,
		options?: { expand?: boolean; behavior?: ScrollBehavior; retries?: number; onSettled?: () => void },
	) {
		cancelPendingScroll();
		if (options?.expand) {
			setExpandedFiles((current) => ({
				...current,
				[fileId]: true,
			}));
		}
		setActiveFileId(fileId);
		const behavior = options?.behavior ?? "smooth";
		const retries = options?.retries ?? 3;
		const onSettled = options?.onSettled;
		pendingScrollFrameRef.current = window.requestAnimationFrame(() => {
			alignFileScroll(fileId, behavior, retries, onSettled);
		});
	}

	function scrollToComment(commentId: string, fileId: string) {
		cancelPendingCommentScroll();
		const startCommentScroll = () => {
			let attemptsLeft = 10;
			const tryScroll = () => {
				const element = commentRefs.current[commentId];
				if (element) {
					element.scrollIntoView({
						behavior: "smooth",
						block: "start",
					});
					scrollAnchorRef.current?.reanchor();
					pendingCommentScrollFrameRef.current = null;
					return;
				}
				attemptsLeft -= 1;
				if (attemptsLeft <= 0) {
					pendingCommentScrollFrameRef.current = null;
					return;
				}
				pendingCommentScrollFrameRef.current = window.requestAnimationFrame(tryScroll);
			};
			pendingCommentScrollFrameRef.current = window.requestAnimationFrame(tryScroll);
		};
		scrollToFile(fileId, {
			expand: true,
			behavior: "smooth",
			retries: 4,
			onSettled: startCommentScroll,
		});
	}

	function findSearchMatchElement(match: DiffSearchMatch): HTMLElement | null {
		const section = sectionRefs.current[match.fileId];
		if (!section || match.kind !== "content") {
			return null;
		}

		if (match.lineNumber === null || !match.side) {
			const query = match.text.toLocaleLowerCase();
			const textTarget = Array.from(section.querySelectorAll<HTMLElement>(DIFF_CODE_CELL_SELECTOR))
				.find((element) => (element.textContent ?? "").toLocaleLowerCase().includes(query));
			return textTarget?.closest<HTMLElement>("[data-line], tr, .diff-line") ?? textTarget ?? null;
		}

		const sideName = match.side === "oldFile" ? "old" : "new";
		const gutter = viewMode === "unified"
			? `[data-line-${sideName}-num="${match.lineNumber}"]`
			: `.diff-line-${sideName}-num [data-line-num="${match.lineNumber}"]`;
		const target = section.querySelector<HTMLElement>(gutter);
		return target?.closest<HTMLElement>("[data-line], tr, .diff-line") ?? null;
	}

	/** Brings the hit word into view only when it is not already fully visible; false when its row is not rendered. */
	function scrollSearchHitIntoView(match: DiffSearchMatch): boolean {
		const row = findSearchMatchElement(match);
		if (!row) {
			return false;
		}
		const cell = row.matches(DIFF_CODE_CELL_SELECTOR) ? row : row.querySelector<HTMLElement>(DIFF_CODE_CELL_SELECTOR);
		const range = cell ? collectJoinedFindRanges(cell, searchQuery, DIFF_OPERATOR_SELECTOR, 1)[0] : undefined;
		const target = range?.startContainer.parentElement ?? row;
		const region = scrollRegionRef.current;
		const box = target.closest(".diff-table-scroll-container") ?? region;
		const rect = range?.getBoundingClientRect?.();
		if (region && box && rect && (rect.width > 0 || rect.height > 0)) {
			const regionRect = region.getBoundingClientRect();
			const boxRect = box.getBoundingClientRect();
			// The line-number cell is sticky, so a word scrolled under it is hidden even inside the box.
			const gutterRight = row.querySelector(".diff-line-num, .diff-line-old-num, .diff-line-new-num")?.getBoundingClientRect().right ?? 0;
			const left = Math.max(boxRect.left, gutterRight);
			const top = regionRect.top + (toolbarRef.current?.getBoundingClientRect().height ?? 0);
			// Instant and measured from the word: a long token would never be centred by scrolling its span.
			// It goes first so the smooth vertical scroll below cannot override it.
			if (rect.left < left || rect.right > boxRect.right) {
				box.scrollLeft += (rect.left + rect.right) / 2 - (left + boxRect.right) / 2;
			}
			if (rect.top < top || rect.bottom > regionRect.bottom) {
				target.scrollIntoView({ behavior: "smooth", block: "center" });
				scrollAnchorRef.current?.reanchor();
			}
			return true;
		}
		target.scrollIntoView({ behavior: "smooth", block: "center" });
		scrollAnchorRef.current?.reanchor();
		return true;
	}

	function queueSearchMatchScroll(match: DiffSearchMatch) {
		cancelPendingSearchScroll();
		let attemptsLeft = 60;
		const tryScroll = () => {
			if (scrollSearchHitIntoView(match)) {
				pendingSearchScrollFrameRef.current = null;
				return;
			}
			attemptsLeft -= 1;
			if (attemptsLeft <= 0) {
				pendingSearchScrollFrameRef.current = null;
				return;
			}
			pendingSearchScrollFrameRef.current = window.requestAnimationFrame(tryScroll);
		};
		pendingSearchScrollFrameRef.current = window.requestAnimationFrame(tryScroll);
	}

	function activateSearchMatch(index: number) {
		if (searchMatches.length === 0) {
			return;
		}
		const nextIndex = ((index % searchMatches.length) + searchMatches.length) % searchMatches.length;
		const match = searchMatches[nextIndex];
		if (!match) {
			return;
		}
		setActiveSearchId(match.id);
		setSearchActivation((current) => current + 1);
		activeSearchMatchRef.current = match;
		// A content hit only exists in the source diff DOM — a file left in
		// markdown preview mode flips back so the hit can be decorated and scrolled to.
		if (match.kind === "content") {
			const matchFile = payload?.files.find((candidate) => candidate.id === match.fileId);
			if (matchFile) {
				setMdPreviewFiles((current) => (resolveMdPreview(matchFile, current) ? { ...current, [matchFile.id]: false } : current));
			}
			cancelPendingSearchScroll();
			if (scrollSearchHitIntoView(match)) {
				return;
			}
		}
		scrollToFile(match.fileId, {
			expand: true,
			behavior: "smooth",
			retries: 4,
			onSettled: () => {
				if (match.kind === "content") {
					queueSearchMatchScroll(match);
				}
			},
		});
	}

	function stepSearchMatch(direction: -1 | 1) {
		if (searchMatches.length === 0) {
			return;
		}
		activateSearchMatch(activeSearchIndex + direction);
	}

	function startEditingComment(commentId: string) {
		setEditingCommentId(commentId);
		setCopiedReviewXml(false);
	}

	function cancelEditingComment() {
		setEditingCommentId(null);
	}

	function updateInlineComment(commentId: string, body: string) {
		const trimmedBody = body.trim();
		if (!trimmedBody) {
			return;
		}

		cancelEditingComment();
		return review.update(commentId, trimmedBody);
	}

	function deleteInlineComment(commentId: string) {
		review.remove(commentId);
		cancelEditingComment();
	}

	function reopenInlineComment(commentId: string) {
		review.reopen(commentId);
	}

	function collapseFilePreservingStickyAnchor(fileId: string) {
		const offset = getScrollOffset(fileId);
		const finishCollapse = () => {
			setExpandedFiles((current) => ({
				...current,
				[fileId]: false,
			}));
		};

		if (offset === null || offset >= -4) {
			finishCollapse();
			return;
		}

		cancelPendingScroll();
		setActiveFileId(fileId);
		pendingScrollFrameRef.current = window.requestAnimationFrame(() => {
			alignFileScroll(fileId, "auto", 3, finishCollapse);
		});
	}

	function toggleFolderCollapsed(folderKey: string) {
		setCollapsedFolders((current) => ({
			...current,
			[folderKey]: !(current[folderKey] ?? false),
		}));
	}

	function toggleFileExpanded(fileId: string) {
		const currentlyExpanded = expandedFiles[fileId] ?? true;
		if (currentlyExpanded) {
			collapseFilePreservingStickyAnchor(fileId);
			return;
		}
		setExpandedFiles((current) => ({
			...current,
			[fileId]: true,
		}));
	}

	function toggleFileRead(fileId: string) {
		if (!payload) {
			return;
		}
		const targetFile = payload.files.find((file) => file.id === fileId);
		const targetSkipped = targetFile ? null : payload.skippedFiles.find((s) => s.id === fileId);
		if (!targetFile && !targetSkipped) {
			return;
		}
		const signature = targetFile
			? getFileReadSignature(task.id, targetFile)
			: getSkippedFileReadSignature(task.id, targetSkipped!);
		const nextRead = !(readFiles[fileId] ?? false);
		const storedReadState = readStoredReadState();
		if (nextRead) {
			storedReadState[signature] = true;
		} else {
			delete storedReadState[signature];
		}
		writeStoredReadState(storedReadState);
		setReadFiles((current) => ({
			...current,
			[fileId]: nextRead,
		}));
		if (targetSkipped) {
			return;
		}
		if (nextRead) {
			collapseFilePreservingStickyAnchor(fileId);
			return;
		}
		setExpandedFiles((expanded) => ({
			...expanded,
			[fileId]: true,
		}));
	}

	function setAllFilesExpanded(nextExpanded: boolean) {
		if (!payload) {
			return;
		}
		setExpandedFiles((prev) => ({
			...prev,
			...Object.fromEntries(visibleFiles.map((file) => [file.id, nextExpanded])),
		}));
	}

	function setAllFilesRead(nextRead: boolean) {
		if (!payload) {
			return;
		}
		const storedReadState = readStoredReadState();
		for (const file of payload.files) {
			const signature = getFileReadSignature(task.id, file);
			if (nextRead) {
				storedReadState[signature] = true;
			} else {
				delete storedReadState[signature];
			}
		}
		for (const skipped of payload.skippedFiles) {
			const signature = getSkippedFileReadSignature(task.id, skipped);
			if (nextRead) {
				storedReadState[signature] = true;
			} else {
				delete storedReadState[signature];
			}
		}
		writeStoredReadState(storedReadState);
		setReadFiles((prev) => {
			const next = { ...prev };
			for (const file of payload.files) {
				next[file.id] = nextRead;
			}
			for (const skipped of payload.skippedFiles) {
				next[skipped.id] = nextRead;
			}
			return next;
		});
		setExpandedFiles((prev) => ({
			...prev,
			...Object.fromEntries(visibleFiles.map((file) => [file.id, nextRead ? false : true])),
		}));
	}

	const totalFileCount = payload ? visibleFiles.length + visibleSkippedFiles.length : 0;
	const readCount = payload
		? [...visibleFiles, ...visibleSkippedFiles].filter((f) => readFiles[f.id]).length
		: 0;
	const allFilesExpanded = payload ? visibleFiles.every((file) => expandedFiles[file.id] ?? true) : false;
	const allFilesRead = payload
		? totalFileCount > 0
			&& visibleFiles.every((file) => readFiles[file.id] ?? false)
			&& visibleSkippedFiles.every((skipped) => readFiles[skipped.id] ?? false)
		: false;
	const hasSearchQuery = searchQuery.trim().length > 0;
	const searchStatusLabel = hasSearchQuery
		? (searchMatches.length > 0 ? `${Math.max(activeSearchIndex, 0) + 1} / ${searchMatches.length}` : t("infoPanel.diffSearchNoMatches"))
		: null;
	const searchSideLabel = searchMatches.length > 0 && currentSearchMatch?.kind === "content" && currentSearchMatch.change
		? t(currentSearchMatch.change === "-" ? "infoPanel.diffSearchSideOld" : currentSearchMatch.change === "+" ? "infoPanel.diffSearchSideNew" : "infoPanel.diffSearchSideBoth")
		: null;

	function renderFileTreeNode(node: DiffTreeNode, depth = 0, onFileClick?: () => void): ReactElement {
		if (node.type === "folder") {
			const collapsed = collapsedFolders[node.key] ?? false;
			const isCurrentPathMatch = currentSearchMatch?.kind === "path" && currentSearchMatch.filePath === node.path;
			return (
				<div key={node.key}>
					<button
						onClick={() => toggleFolderCollapsed(node.key)}
						aria-label={collapsed
							? t("infoPanel.diffExpandFolder", { folder: node.path })
							: t("infoPanel.diffCollapseFolder", { folder: node.path })}
						className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm text-fg-2 hover:bg-elevated-hover transition-colors"
						style={{ paddingLeft: `${depth * 0.55 + 0.35}rem` }}
					>
						<span className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center text-base-lg leading-none text-fg-muted">
							{collapsed ? "\u25B8" : "\u25BE"}
						</span>
						<span className="text-base leading-none text-fg-muted" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>
							{"\uF07B"}
						</span>
						<span className={`min-w-0 truncate font-medium${isCurrentPathMatch ? " dev3-diff-search-current-hit" : ""}`}>
							{renderHighlightedText(node.name, searchQuery, isCurrentPathMatch)}
						</span>
					</button>
					{!collapsed && (
						<div>
							{node.children.map((child) => renderFileTreeNode(child, depth + 1, onFileClick))}
						</div>
					)}
				</div>
			);
		}

		const isRead = readFiles[node.fileId] ?? false;
		const isActive = activeFileId === node.fileId;
		const isSkipped = node.skipped !== undefined;
		const isCurrentPathMatch = currentSearchMatch?.kind === "path" && currentSearchMatch.fileId === node.fileId;
		return (
			<button
				key={node.key}
				ref={(element) => {
					fileButtonRefs.current[node.fileId] = element;
				}}
				onClick={() => { scrollToFile(node.fileId, { expand: true }); onFileClick?.(); }}
				aria-label={t("infoPanel.diffOpenFile", { file: node.path })}
				className={`flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm transition-colors ${
					isActive
						? "bg-accent/15 text-fg border border-accent/30"
						: "text-fg-2 hover:bg-elevated-hover border border-transparent"
				}`}
				style={{ paddingLeft: `${depth * 0.55 + 1.15}rem` }}
			>
				<span className={`inline-flex items-center justify-center min-w-[1.1rem] rounded border px-1 py-0.5 text-nano font-bold ${statusClassName(node.status)}`}>
					{statusLabel(node.status)}
				</span>
				<span className={`min-w-0 truncate font-mono ${isRead ? "text-fg-muted line-through decoration-1" : ""} ${isSkipped ? "italic" : ""}${isCurrentPathMatch ? " dev3-diff-search-current-hit" : ""}`}>
					{renderHighlightedText(node.name, searchQuery, isCurrentPathMatch)}
				</span>
				{isSkipped && (
					<span
						aria-hidden="true"
						className="ml-auto shrink-0 text-base-sm leading-none text-fg-muted"
						style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						title={node.skipped === "binary"
							? t("infoPanel.diffSkippedReasonBinary")
							: t("infoPanel.diffSkippedReasonLarge")}
					>
						{"\u{F0219}"}
					</span>
				)}
			</button>
		);
	}

	function switchDiffMode(mode: TaskInlineDiffRequest["mode"]) {
		setRecentMenuOpen(false);
		if (mode === currentRequest.mode) {
			return;
		}
		writePreferredDiffMode(mode);
		// `uncommitted` and `recent` derive their comparison entirely from HEAD /
		// the working tree, so they must not carry over a stale compareRef/label.
		if (mode === "uncommitted" || mode === "recent") {
			setCurrentRequest({
				mode,
				focusFile: currentRequest.focusFile,
			});
			return;
		}
		setCurrentRequest({
			mode,
			compareRef: request.compareRef,
			compareLabel: request.compareLabel,
			focusFile: currentRequest.focusFile,
		});
	}

	// Pick a preset from the ▾ popover: set N and activate recent mode in one action.
	function selectRecentCount(count: number) {
		writePreferredDiffMode("recent");
		setRecentCount(count);
		setRecentMenuOpen(false);
		if (currentRequest.mode !== "recent") {
			setCurrentRequest({ mode: "recent", focusFile: currentRequest.focusFile });
		}
		recentCaretRef.current?.focus();
	}

	function renderToolbarButton(label: string, active: boolean, onClick: () => void, padClass = "py-0.5") {
		return (
			<button
				onClick={onClick}
				className={`px-2.5 ${padClass} rounded-md border text-micro font-semibold transition-colors ${
					active
						? "bg-accent-fill text-white border-accent"
						: "bg-raised text-fg-2 border-edge hover:bg-elevated-hover"
				}`}
			>
				{label}
			</button>
		);
	}

	// ---- Toolbar pieces shared between the desktop row and the narrow layout ----

	const diffSubtitleLabel = currentRequest.mode === "uncommitted"
		? t("infoPanel.diffWorkingTreeBase")
		: currentRequest.mode === "recent"
			? (payload && payload.recentCount === 0
				? t("infoPanel.diffRecentNone")
				: t.plural("infoPanel.diffRecentLabel", payload?.recentCount ?? recentCount))
			: t("infoPanel.diffComparedTo", { ref: payload?.compareLabel || currentRequest.compareLabel || currentRequest.compareRef || "HEAD" });

	function renderRecentCombo(padClass = "py-0.5") {
		const recentActive = currentRequest.mode === "recent";
		return (
			<div className="relative inline-flex">
				<div
					className={`inline-flex items-stretch rounded-md border text-micro font-semibold transition-colors ${
						recentActive
							? "bg-accent-fill text-white border-accent"
							: "bg-raised text-fg-2 border-edge hover:bg-elevated-hover"
					}`}
				>
					<button
						type="button"
						onClick={() => switchDiffMode("recent")}
						aria-pressed={recentActive}
						className={`px-2.5 ${padClass} rounded-l-md`}
						data-testid="diff-mode-recent"
					>
						{t.plural("infoPanel.diffRecentLabel", recentCount)}
					</button>
					<button
						ref={recentCaretRef}
						type="button"
						onClick={() => setRecentMenuOpen((open) => !open)}
						aria-label={t("infoPanel.diffRecentPresetsAria")}
						aria-haspopup="menu"
						aria-expanded={recentMenuOpen}
						title={t("infoPanel.diffRecentPresetsAria")}
						className={`flex items-center px-1.5 rounded-r-md border-l ${
							recentActive ? "border-white/30" : "border-edge"
						}`}
						data-testid="diff-mode-recent-caret"
					>
						<span className="text-micro leading-none">{"▾"}</span>
					</button>
				</div>
				{recentMenuOpen && (
					<div
						ref={recentMenuRef}
						role="menu"
						aria-label={t("infoPanel.diffRecentPresetsAria")}
						className="absolute right-0 top-full z-20 mt-1 min-w-[9rem] rounded-md border border-edge glass-float py-1 shadow-lg"
						data-testid="diff-mode-recent-menu"
					>
						{RECENT_COUNT_PRESETS.map((preset) => {
							const selected = recentActive && preset === recentCount;
							return (
								<button
									key={preset}
									type="button"
									role="menuitemradio"
									aria-checked={selected}
									onClick={() => selectRecentCount(preset)}
									className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-micro font-medium transition-colors ${
										selected ? "text-accent" : "text-fg-2 hover:bg-elevated-hover"
									}`}
									data-testid={`diff-recent-preset-${preset}`}
								>
									<span>{t.plural("infoPanel.diffRecentLabel", preset)}</span>
									{selected && (
										<span aria-hidden="true" className="text-xs leading-none">{"✓"}</span>
									)}
								</button>
							);
						})}
					</div>
				)}
			</div>
		);
	}

	// The four diff modes are mutually exclusive, and four long labels plus the
	// tests toggle cannot share a phone row — they stacked into a second row.
	// One trigger naming the active mode opens a sheet with all four (bible
	// §12.3 Diff viewer, §12.6 shed-never-stack).
	const activeModeLabel = currentRequest.mode === "uncommitted"
		? t("infoPanel.uncommittedDiff")
		: currentRequest.mode === "unpushed"
			? t("infoPanel.unpushedDiff")
			: currentRequest.mode === "recent"
				? t.plural("infoPanel.diffRecentLabel", recentCount)
				: t("infoPanel.diffBranch");

	function renderNarrowModeTrigger() {
		return (
			<button
				type="button"
				onClick={() => setModeSheetOpen(true)}
				aria-haspopup="dialog"
				aria-expanded={modeSheetOpen}
				data-testid="diff-mode-trigger"
				className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-accent bg-accent-fill px-2.5 py-1.5 text-micro font-semibold text-white"
			>
				<span className="truncate">{activeModeLabel}</span>
				<span aria-hidden="true" className="text-micro leading-none">{"▾"}</span>
			</button>
		);
	}

	function renderModeSheet() {
		const modes: Array<{ key: TaskInlineDiffRequest["mode"]; label: string }> = [
			{ key: "branch", label: t("infoPanel.diffBranch") },
			{ key: "uncommitted", label: t("infoPanel.uncommittedDiff") },
			{ key: "unpushed", label: t("infoPanel.unpushedDiff") },
		];
		return (
			<BottomSheet
				open={modeSheetOpen}
				onClose={() => setModeSheetOpen(false)}
				title={t("infoPanel.diffModeSheetTitle")}
				testId="diff-mode-sheet"
			>
				<div className="flex flex-col gap-2">
					{modes.map(({ key, label }) => (
						<button
							key={key}
							type="button"
							role="menuitemradio"
							aria-checked={currentRequest.mode === key}
							data-testid={`diff-mode-sheet-${key}`}
							onClick={() => {
								setModeSheetOpen(false);
								switchDiffMode(key);
							}}
							className={`flex items-center gap-3 rounded-lg border px-3 py-3 text-left text-sm font-medium transition-colors ${
								currentRequest.mode === key
									? "border-accent/40 bg-accent/10 text-accent"
									: "border-edge bg-raised text-fg-2"
							}`}
						>
							<span className="flex-1">{label}</span>
							{currentRequest.mode === key && <span aria-hidden="true">{"✓"}</span>}
						</button>
					))}
					{/* "Last N commits" is one mode with a count, so its presets stay
					    inline here instead of becoming three more sheet rows. */}
					<div className="rounded-lg border border-edge bg-raised px-3 py-2">
						<div className="mb-2 text-dense font-semibold uppercase tracking-wider text-fg-muted">
							{t.plural("infoPanel.diffRecentLabel", recentCount)}
						</div>
						<div className="flex flex-wrap gap-2">
							{RECENT_COUNT_PRESETS.map((preset) => {
								const selected = currentRequest.mode === "recent" && preset === recentCount;
								return (
									<button
										key={preset}
										type="button"
										role="menuitemradio"
										aria-checked={selected}
										data-testid={`diff-mode-sheet-recent-${preset}`}
										onClick={() => {
											setModeSheetOpen(false);
											selectRecentCount(preset);
										}}
										className={`rounded-md border px-3 py-2 text-micro font-semibold transition-colors ${
											selected ? "border-accent bg-accent-fill text-white" : "border-edge bg-elevated text-fg-2"
										}`}
									>
										{t.plural("infoPanel.diffRecentLabel", preset)}
									</button>
								);
							})}
						</div>
					</div>
				</div>
			</BottomSheet>
		);
	}

	function renderModeToggles(padClass = "py-0.5") {
		return (
			<>
				{renderToolbarButton(t("infoPanel.diffBranch"), currentRequest.mode === "branch", () => switchDiffMode("branch"), padClass)}
				{renderToolbarButton(t("infoPanel.uncommittedDiff"), currentRequest.mode === "uncommitted", () => switchDiffMode("uncommitted"), padClass)}
				{renderToolbarButton(t("infoPanel.unpushedDiff"), currentRequest.mode === "unpushed", () => switchDiffMode("unpushed"), padClass)}
				{renderRecentCombo(padClass)}
			</>
		);
	}

	function renderTestsToggle() {
		return (
			<label
				className={`git-anim inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-micro font-mono cursor-pointer transition-colors ${
					includeTests
						? "bg-raised text-fg-2 border-edge hover:bg-elevated-hover"
						: "bg-accent/10 text-accent border-accent/30 hover:bg-accent/20"
				}`}
				title={hiddenTestCount > 0 || includeTests
					? t("infoPanel.diffIncludeTestsTooltip")
					: t("infoPanel.diffIncludeTestsTooltipNoTests")}
				data-testid="diff-toolbar-include-tests"
			>
				<input
					type="checkbox"
					className="sr-only"
					checked={includeTests}
					onChange={(e) => setIncludeTests(e.target.checked)}
					aria-label={t("infoPanel.diffIncludeTestsAria")}
				/>
				<span>{includeTests ? t("infoPanel.diffIncludeTests") : t("infoPanel.diffExcludeTests")}</span>
				<IncludeTestsIcon className="w-[0.95rem] h-[0.95rem] flex-shrink-0" off={!includeTests} />
			</label>
		);
	}

	/** Icon-only form of the same toggle, nested inside the summary chip. */
	function renderTestsSegment() {
		return (
			<>
				<span className="h-4 w-px shrink-0 bg-edge" aria-hidden="true" />
				<button
					type="button"
					data-testid="diff-toolbar-include-tests-segment"
					onClick={() => setIncludeTests(!includeTests)}
					aria-label={t("infoPanel.diffIncludeTestsAria")}
					aria-pressed={includeTests}
					title={hiddenTestCount > 0 || includeTests
						? t("infoPanel.diffIncludeTestsTooltip")
						: t("infoPanel.diffIncludeTestsTooltipNoTests")}
					className={`git-anim flex shrink-0 items-center justify-center self-stretch rounded-r-md px-1.5 transition-colors ${
						includeTests ? "text-fg-3 hover:bg-elevated-hover hover:text-fg-2" : "bg-accent/10 text-accent hover:bg-accent/20"
					}`}
				>
					<IncludeTestsIcon className="w-[0.95rem] h-[0.95rem]" off={!includeTests} />
				</button>
			</>
		);
	}

	function renderInfoChips() {
		if (!payload) return null;
		const binaryCount = visibleSkippedFiles.filter((f) => f.reason === "binary").length;
		const largeCount = visibleSkippedFiles.filter((f) => f.reason === "too-large").length;
		return (
			<>
				{totalFileCount !== payload.summary.files && (
					<span className="px-2 py-1 rounded-md bg-raised text-fg-3 border border-edge text-micro">
						{t("infoPanel.diffShownCount", {
							shown: String(totalFileCount),
							total: String(payload.summary.files),
						})}
					</span>
				)}
				{payload.fallbackReason === "no-upstream" && (
					<span className="px-2 py-1 rounded-md bg-warning/10 text-warning-strong border border-warning/25 text-micro">
						{t("infoPanel.diffFallbackNoUpstream", { ref: payload.compareLabel })}
					</span>
				)}
				{binaryCount > 0 && (
					<span className="px-2 py-1 rounded-md bg-raised text-fg-3 border border-edge text-micro">
						{t.plural("infoPanel.diffBinaryCount", binaryCount)}
					</span>
				)}
				{largeCount > 0 && (
					<span className="px-2 py-1 rounded-md bg-raised text-fg-3 border border-edge text-micro">
						{t.plural("infoPanel.diffLargeCount", largeCount)}
					</span>
				)}
			</>
		);
	}

	function toggleSearchOpen() {
		if (isSearchOpen) {
			setIsSearchOpen(false);
			setSearchQuery("");
			setActiveSearchId(null);
			return;
		}
		setIsSearchOpen(true);
		window.requestAnimationFrame(() => {
			const input = searchInputRef.current;
			if (!input) {
				return;
			}
			input.focus();
			input.select();
		});
	}

	function renderSearchToggle(narrowSize: boolean) {
		return (
			<button
				type="button"
				onClick={toggleSearchOpen}
				aria-label={t("infoPanel.diffSearchOpen")}
				title={`${t("infoPanel.diffSearchOpen")} (⌘F)`}
				className={`inline-flex items-center justify-center rounded-md border text-micro font-semibold transition-colors ${
					narrowSize ? "h-9 w-9 shrink-0" : "px-2.5 py-0.5"
				} ${
					isSearchOpen
						? "border-accent bg-accent-fill text-white"
						: "border-edge bg-raised text-fg-2 hover:bg-elevated-hover"
				}`}
			>
				<span
					aria-hidden="true"
					className="text-sm-plus leading-none"
					style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
				>
					{""}
				</span>
			</button>
		);
	}

	function renderSearchBox(fullWidth: boolean) {
		return (
			<div
				className={`items-center gap-1.5 rounded-md border border-edge bg-raised px-2 py-1 ${
					fullWidth ? "flex w-full" : "inline-flex min-w-[18rem] max-w-[32rem]"
				}`}
			>
				<div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-edge bg-base px-2 focus-within:border-accent/60 transition-colors">
					{/* Nerd Font draws this glyph high in its em box, so box-centering alone
					    leaves it ~2px above the query's optical center — nudge it back down. */}
					<span
						aria-hidden="true"
						className="shrink-0 translate-y-[2px] text-sm-plus leading-none text-fg-muted"
						style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
					>
						{""}
					</span>
					<input
						ref={searchInputRef}
						type="text"
						value={searchQuery}
						onChange={(event) => {
							setSearchQuery(event.target.value);
						}}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								event.stopPropagation();
								stepSearchMatch(event.shiftKey ? -1 : 1);
								return;
							}
							if (event.key === "Escape") {
								event.preventDefault();
								event.stopPropagation();
								if (searchQuery.trim()) {
									setSearchQuery("");
									setActiveSearchId(null);
								} else {
									setIsSearchOpen(false);
								}
							}
						}}
						placeholder={t("infoPanel.diffSearchPlaceholder")}
						className="h-7 min-w-0 flex-1 bg-transparent text-xs font-medium text-fg outline-none placeholder:text-fg-muted"
					/>
				</div>
				{searchStatusLabel && (
					<span
						className={`inline-flex h-7 shrink-0 items-center rounded-md border px-2 text-micro font-mono ${
							searchMatches.length > 0
								? "border-edge bg-base text-fg-2"
								: "border-warning/25 bg-warning/10 text-warning-strong"
						}`}
					>
						{searchStatusLabel}
						{searchSideLabel && <span className="ml-1 text-fg-muted">{` · ${searchSideLabel}`}</span>}
					</span>
				)}
				<div className="inline-flex shrink-0 items-center gap-1">
					<button
						type="button"
						onClick={() => stepSearchMatch(-1)}
						disabled={searchMatches.length === 0}
						aria-label={t("infoPanel.diffSearchPrev")}
						title={t("infoPanel.diffSearchPrev")}
						className="inline-flex h-7 w-7 items-center justify-center secondary-lift rounded-md border border-edge bg-base text-fg-2 transition-colors hover:bg-elevated-hover disabled:cursor-not-allowed disabled:text-fg-muted"
					>
						{"▲"}
					</button>
					<button
						type="button"
						onClick={() => stepSearchMatch(1)}
						disabled={searchMatches.length === 0}
						aria-label={t("infoPanel.diffSearchNext")}
						title={t("infoPanel.diffSearchNext")}
						className="inline-flex h-7 w-7 items-center justify-center secondary-lift rounded-md border border-edge bg-base text-fg-2 transition-colors hover:bg-elevated-hover disabled:cursor-not-allowed disabled:text-fg-muted"
					>
						{"▼"}
					</button>
				</div>
				<button
					type="button"
					onClick={() => {
						setIsSearchOpen(false);
						setSearchQuery("");
						setActiveSearchId(null);
					}}
					aria-label={t("infoPanel.diffSearchClose")}
					title={t("infoPanel.diffSearchClose")}
					className="inline-flex h-7 w-7 shrink-0 items-center justify-center secondary-lift rounded-md border text-fg-2 transition-colors"
				>
					{"✕"}
				</button>
			</div>
		);
	}

	function renderFilesSheetTrigger(narrowSize: boolean) {
		if (totalFileCount === 0) return null;
		return (
			<button
				type="button"
				onClick={() => setFilesSheetOpen(true)}
				data-testid="diff-files-sheet-trigger"
				className={`inline-flex items-center gap-1.5 rounded-md border border-edge bg-raised text-fg-2 text-micro font-semibold hover:bg-elevated-hover transition-colors ${
					narrowSize ? "h-9 shrink-0 px-2.5" : "px-2.5 py-1"
				}`}
			>
				<span aria-hidden="true" className="text-sm-plus leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F0645}"}</span>
				<span>{t("infoPanel.diffFiles")} ({totalFileCount})</span>
			</button>
		);
	}

	function renderState(message: string, extra?: string) {
		return (
			<div className="flex-1 min-h-0 flex items-center justify-center p-6">
				<div className="max-w-xl w-full bg-glass-card border border-edge rounded-xl p-6 space-y-2 text-center">
					<div className="text-lg font-semibold text-fg">{message}</div>
					{extra && <p className="text-sm text-fg-3">{extra}</p>}
				</div>
			</div>
		);
	}

	return (
		<div
			className="h-full flex flex-col"
			data-inline-diff="true"
			data-holds-toasts=""
		>
			<div ref={setToolbarNode} className="sticky top-0 z-20 border-b border-edge bg-glass-panel px-4 py-2" data-testid="inline-diff-toolbar">
				{narrow ? (
					<div className="flex flex-col gap-2">
						{/* Row 1: nav + identity + entry points. The full "Back to Terminal"
						    label and the summary chip would crush the title at phone width, so
						    back collapses to an icon, the \u00b1stats fold into the subtitle, and
						    the file count lives on the Files trigger. */}
						<div className="flex items-center gap-2 min-w-0">
							<button
								onClick={requestClose}
								aria-label={t("infoPanel.backToTerminal")}
								title={t("infoPanel.backToTerminal")}
								className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 transition-colors"
							>
								<span className="text-base-lg leading-none" aria-hidden="true">{"\u2190"}</span>
							</button>
							<div className="min-w-0 flex-1">
								<div className="text-sm font-semibold leading-tight text-fg">{t("infoPanel.diffViewer")}</div>
								<div className="truncate text-micro leading-tight text-fg-3" data-testid="diff-narrow-subtitle">
									<span>{diffSubtitleLabel}</span>
									{payload && (
										<>
											<span className="text-fg-muted">{" \u00b7 "}</span>
											<span className="text-success">+{visibleSummary.insertions}</span>
											{" "}
											<span className="text-danger">{"\u2212"}{visibleSummary.deletions}</span>
										</>
									)}
								</div>
							</div>
							{renderSearchToggle(true)}
							{renderFilesSheetTrigger(true)}
						</div>
						{/* Search gets its own full-width row while open. The mode/filter
						    row is NOT pinned here — it renders at the top of the scroll
						    region below, so it scrolls away and leaves the screen to the
						    diff (the pinned part stays one slim row). */}
						{isSearchOpen && (
							<div data-testid="diff-narrow-search-row">
								{renderSearchBox(true)}
							</div>
						)}
					</div>
				) : (
				// Sheds, never stacks (bible §12.6). A narrowed desktop window used to
				// wrap this into two rows, which moves every control mid-click. Order,
				// lowest priority first: info chips → the ± summary → the tests toggle
				// and help dot → the "Back to Terminal" label. The modes and
				// Unified/Split always survive; the title block is the shrinkable one.
				<div className="flex flex-nowrap items-center gap-2 min-w-0 [container-type:inline-size]">
					<button
						onClick={requestClose}
						title={t("infoPanel.backToTerminal")}
						aria-label={t("infoPanel.backToTerminal")}
						className="header-anim inline-flex shrink-0 items-center gap-2 px-3 py-1 rounded-md border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 transition-colors text-sm font-semibold"
					>
						<BackIcon className="w-4 h-4 flex-shrink-0" />
						<span className="hidden [@container(min-width:900px)]:inline">{t("infoPanel.backToTerminal")}</span>
					</button>
					<div className="min-w-0 flex-1 pr-2">
						<div className="truncate text-sm font-semibold leading-tight text-fg">{t("infoPanel.diffViewer")}</div>
						<div className="truncate text-micro leading-tight text-fg-3">
							{diffSubtitleLabel}
						</div>
					</div>
					{payload && (
						<>
							{/* The tests filter is a segment of this readout, not a chip beside
							    it: it only ever changes these numbers. */}
							<span
								className="hidden shrink-0 [@container(min-width:820px)]:inline-flex items-stretch rounded-md bg-raised border border-edge hover:border-edge-active transition-colors"
								data-testid="diff-toolbar-summary"
							>
								<span className="inline-flex items-center gap-1.5 px-2 py-1 text-micro font-mono text-fg-2">
									<span>{t.plural("infoPanel.diffFileCount", visibleSummary.files)}</span>
									<span className="text-success">+{visibleSummary.insertions}</span>
									<span className="text-danger">−{visibleSummary.deletions}</span>
								</span>
								{renderTestsSegment()}
							</span>
							<span className="hidden [@container(min-width:1120px)]:contents">
								{renderInfoChips()}
							</span>
						</>
					)}
					<span className="contents [&>*]:shrink-0">{renderModeToggles()}</span>
					<span className="hidden [@container(min-width:820px)]:contents">
						<HelpSpot topicId="diff.modes" />
					</span>
					<div className="ml-auto flex shrink-0 items-center gap-2">
						{renderSearchToggle(false)}
						{isSearchOpen && renderSearchBox(false)}
						{renderToolbarButton(t("infoPanel.diffUnified"), viewMode === "unified", () => setViewMode("unified"))}
						{renderToolbarButton(t("infoPanel.diffSplit"), viewMode === "split", () => setViewMode("split"))}
					</div>
				</div>
				)}
			</div>

			<div className="flex-1 min-h-0 flex overflow-hidden">
				{!narrow && !error && !isBusy && payload && totalFileCount > 0 && filesCollapsed && (
					<button
						type="button"
						onClick={toggleFilesCollapsed}
						aria-label={t("infoPanel.diffFilesExpand")}
						title={t("infoPanel.diffFilesExpand")}
						data-testid="diff-files-expand-strip"
						className="task-anim group flex w-7 shrink-0 flex-col items-center gap-2 border-r border-edge bg-raised/35 py-2 text-fg-3 transition-colors hover:bg-raised/60 hover:text-fg"
					>
						<FileTreeIcon className="w-4 h-4 flex-shrink-0" />
						<span
							aria-hidden="true"
							className="text-sm-plus leading-none"
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						>
							{"›"}
						</span>
						<span className="rotate-180 text-dense font-semibold uppercase tracking-wider [writing-mode:vertical-rl]">
							{t("infoPanel.diffFiles")}
						</span>
					</button>
				)}
				{!narrow && !error && !isBusy && payload && totalFileCount > 0 && !filesCollapsed && (
					<aside className="w-[22rem] shrink-0 border-r border-edge bg-glass-panel flex flex-col min-h-0">
							<div className="shrink-0 px-3 pt-2 pb-2">
								<button
									type="button"
									onClick={toggleFilesCollapsed}
									aria-label={t("infoPanel.diffFilesCollapse")}
									title={t("infoPanel.diffFilesCollapse")}
									data-testid="diff-files-collapse-button"
									className="mb-2 inline-flex h-7 w-full items-center justify-center gap-2 secondary-lift rounded-md border text-micro font-semibold uppercase tracking-wider text-fg-3 transition-colors hover:text-fg"
								>
									<span
										aria-hidden="true"
										className="text-base-sm leading-none"
										style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
									>
										{"«"}
									</span>
									<span>{t("infoPanel.diffFilesCollapse")}</span>
								</button>
								<div className="space-y-2">
									<div className="rounded-lg border border-edge bg-glass-card px-3 py-2 space-y-2">
										{/* One title line carries the count and every action: the
										    export card is a rare-use cluster and used to eat a
										    third of the aside with two full-width buttons. */}
										<div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
											<span className="whitespace-nowrap text-micro uppercase tracking-wider text-fg-muted font-semibold">
												{t("infoPanel.diffReviewExport")}
											</span>
											<HelpSpot topicId="diff.review" />
											{reviewExportEntries.length > 0 && (
												<span data-testid="review-export-count" className="font-mono text-micro text-fg-3">
													{pendingReviewExportEntries.length}
													{sentReviewCommentCount > 0 && (
														<span data-testid="review-export-sent-count" className="text-success">
															{` · ${t.plural("infoPanel.diffReviewSentCount", sentReviewCommentCount)}`}
														</span>
													)}
												</span>
											)}
											{reviewExportEntries.length > 0 && (
												<span className="ml-auto flex shrink-0 items-center gap-1">
													<Tooltip
														content={t("infoPanel.diffReviewExportCopyTooltipTitle")}
														detail={t("infoPanel.diffReviewExportCopyTooltip")}
													>
														<button
															type="button"
															onClick={handleCopyReviewXml}
															disabled={pendingReviewExportEntries.length === 0}
															data-testid="review-copy-button"
															className={`inline-flex h-7 items-center justify-center gap-1.5 rounded-md border px-2 text-micro font-semibold transition-colors ${
																copiedReviewXml
																	? "border-success/40 bg-success/15 text-success"
																	: "border-accent bg-accent-fill text-white hover:bg-accent-fill-hover disabled:cursor-not-allowed disabled:border-edge disabled:bg-base disabled:text-fg-muted"
															}`}
														>
															<span
																aria-hidden="true"
																className="text-sm-plus leading-none"
																style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
															>
																{"\u{F0198}"}
															</span>
															<span>{copiedReviewXml ? t("infoPanel.diffReviewExportCopied") : t("infoPanel.diffReviewExportCopy")}</span>
														</button>
													</Tooltip>
													<Tooltip
														content={t("infoPanel.diffReviewExportSendTooltipTitle")}
														detail={t("infoPanel.diffReviewExportSendTooltip")}
													>
														<button
															type="button"
															onClick={handleSendReviewToAgent}
															disabled={pendingReviewExportEntries.length === 0 || reviewSendState === "sending"}
															data-testid="review-send-button"
															className={`inline-flex h-7 items-center justify-center gap-1.5 rounded-md border px-2 text-micro font-semibold transition-colors ${
																reviewSendState === "sent"
																	? "border-success/40 bg-success/10 text-success"
																	: "secondary-lift border-edge bg-base text-fg-2 hover:bg-elevated-hover disabled:cursor-not-allowed disabled:text-fg-muted"
															}`}
														>
															<span
																aria-hidden="true"
																className="text-sm-plus leading-none"
																style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
															>
																{""}
															</span>
															<span>
																{reviewSendState === "sending"
																	? t("infoPanel.diffReviewExportSendSending")
																	: reviewSendState === "sent"
																		? t("infoPanel.diffReviewExportSendSent")
																		: t("infoPanel.diffReviewExportSend")}
															</span>
														</button>
													</Tooltip>
													<button
														type="button"
														onClick={handleResetReview}
														data-testid="review-reset-button"
														aria-label={t("infoPanel.diffReviewReset")}
														title={t("infoPanel.diffReviewReset")}
														className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-danger/30 bg-transparent text-danger transition-colors hover:bg-danger/10"
													>
														<span
															aria-hidden="true"
															className="text-sm-plus leading-none"
															style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
														>
															{"\uf1f8"}
														</span>
													</button>
												</span>
											)}
										</div>
										{reviewExportEntries.length === 0 && (
											<p className="text-micro leading-snug text-fg-3">
												{t("infoPanel.diffReviewExportEmpty")}
											</p>
										)}

										{reviewExportEntries.length > 0 && (
											<div
												className="max-h-64 space-y-2 overflow-y-auto pr-1"
												data-testid="review-export-list"
											>
												{reviewExportEntries.map((entry, index) => {
													const isEditing = editingCommentId === entry.id;

													return (
														<div
															key={entry.id}
															role={isEditing ? undefined : "button"}
															tabIndex={isEditing ? undefined : 0}
															onClick={isEditing ? undefined : () => scrollToComment(entry.id, entry.fileId)}
															onKeyDown={isEditing ? undefined : (event) => {
																if (event.key !== "Enter" && event.key !== " ") {
																	return;
																}
																event.preventDefault();
																scrollToComment(entry.id, entry.fileId);
															}}
															aria-label={isEditing ? undefined : t("infoPanel.diffReviewCommentItemOf", { number: String(index + 1), total: String(reviewExportEntries.length) })}
															data-testid={entry.sentAt ? "review-export-item-sent" : "review-export-item"}
															className={`rounded-lg border px-3 py-2 space-y-2 ${
																isEditing
																	? "border-accent/40 bg-accent/10"
																	: `border-edge bg-raised/65 cursor-pointer transition-colors hover:border-accent/30 hover:bg-accent/5 focus:ring-1 focus:ring-accent/40${entry.sentAt ? " opacity-60" : ""}`
															}`}
														>
															<div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
																<span>{t("infoPanel.diffReviewCommentItemOf", { number: String(index + 1), total: String(reviewExportEntries.length) })}</span>
																{entry.origin === "github" && (
																	<span className="inline-flex items-center gap-1 rounded border border-edge bg-base px-1 py-px text-dense font-semibold text-fg-3" data-testid="review-export-github-marker">
																		<span
																			aria-hidden="true"
																			className="text-micro leading-none"
																			style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
																		>
																			{""}
																		</span>
																		<span className="streamer-private">{entry.author ?? "GitHub"}</span>
																	</span>
																)}
																{entry.sentAt && (
																	<span className="inline-flex items-center rounded border border-success/40 bg-success/10 px-1 py-px text-dense font-semibold text-success" data-testid="review-export-sent-marker">
																		{t("infoPanel.diffReviewSendCommentSent")}
																	</span>
																)}
															</div>

															<div className="rounded-md border border-edge bg-base/75 px-2.5 py-2 text-sm leading-snug text-fg whitespace-normal break-words">
																{getReviewCommentPreview(entry.comment)}
															</div>
														</div>
													);
												})}
											</div>
										)}
									</div>

									<div className="rounded-lg border border-edge bg-glass-card px-3 py-2 space-y-1.5">
									<div className="flex items-center justify-between gap-2 px-1">
										<span className="flex items-center gap-1.5">
											<span className="text-micro uppercase tracking-wider text-fg-muted font-semibold">
												{t("infoPanel.diffFiles")}
											</span>
											<HelpSpot topicId="diff.files-aside" />
										</span>
										<span className="text-micro text-fg-3 font-mono">
											{readCount}/{totalFileCount} {t("infoPanel.diffRead")}
										</span>
									</div>
									<div className="grid grid-cols-2 gap-2">
										<button
											onClick={() => setAllFilesExpanded(!allFilesExpanded)}
											className="inline-flex h-7 items-center justify-center secondary-lift rounded-md border px-2 text-dense font-medium text-fg-2 transition-colors"
										>
											{allFilesExpanded ? t("infoPanel.diffCollapseAll") : t("infoPanel.diffExpandAll")}
										</button>
										<button
											onClick={() => setAllFilesRead(!allFilesRead)}
											className="inline-flex h-7 items-center justify-center secondary-lift rounded-md border px-2 text-dense font-medium text-fg-2 transition-colors"
										>
											{allFilesRead ? t("infoPanel.diffMarkAllUnread") : t("infoPanel.diffMarkAllRead")}
										</button>
									</div>
								</div>
								</div>
							</div>
							<div className="flex-1 min-h-0 overflow-auto px-3 pb-2">
								<div className="space-y-1">
									{fileTree.map((node) => renderFileTreeNode(node))}
								</div>
							</div>
					</aside>
				)}

				{narrow && renderModeSheet()}

				{narrow && !error && !isBusy && payload && totalFileCount > 0 && (
					<BottomSheet
						open={filesSheetOpen}
						onClose={() => setFilesSheetOpen(false)}
						title={t("infoPanel.diffFiles")}
						testId="diff-files-sheet"
					>
						<div className="mb-2 flex items-center justify-end px-1">
							<span className="text-micro text-fg-3 font-mono">
								{readCount}/{totalFileCount} {t("infoPanel.diffRead")}
							</span>
						</div>
						<div className="mb-3 grid grid-cols-2 gap-2">
							<button
								onClick={() => setAllFilesExpanded(!allFilesExpanded)}
								className="inline-flex h-9 items-center justify-center secondary-lift rounded-md border px-2 text-xs font-medium text-fg-2 transition-colors"
							>
								{allFilesExpanded ? t("infoPanel.diffCollapseAll") : t("infoPanel.diffExpandAll")}
							</button>
							<button
								onClick={() => setAllFilesRead(!allFilesRead)}
								className="inline-flex h-9 items-center justify-center secondary-lift rounded-md border px-2 text-xs font-medium text-fg-2 transition-colors"
							>
								{allFilesRead ? t("infoPanel.diffMarkAllUnread") : t("infoPanel.diffMarkAllRead")}
							</button>
						</div>
						<div className="space-y-1">
							{fileTree.map((node) => renderFileTreeNode(node, 0, () => setFilesSheetOpen(false)))}
						</div>
					</BottomSheet>
				)}

				<div ref={scrollRegionRef} className="flex-1 min-w-0 overflow-auto px-4 pt-1 pb-4 [overflow-anchor:none]" data-testid="inline-diff-scroll-region">
				{narrow && (
					/* Sheds, never stacks (bible §12.6). Four mode chips plus the tests
					   toggle wrapped into a second row on a phone; the modes are now one
					   trigger + sheet, and the informational chips drop below 360px. */
					<div className="flex flex-nowrap items-center gap-1.5 pb-2 pt-1 min-w-0 [container-type:inline-size]">
						{renderNarrowModeTrigger()}
						{payload && renderTestsToggle()}
						<span className="hidden [@container(min-width:360px)]:contents">
							{renderInfoChips()}
						</span>
						<HelpSpot topicId="diff.modes" />
					</div>
				)}
				{error && renderState(t("infoPanel.diffLoadFailed"), error)}

				{!error && isBusy && showLoadingState && (
					<div className="space-y-4">
						{Array.from({ length: 3 }).map((_, index) => (
							<div key={index} className="border border-edge rounded-xl bg-glass-card p-4 space-y-3 animate-pulse">
								<div className="h-4 w-40 rounded bg-elevated" />
								<div className="h-28 rounded bg-base" />
							</div>
						))}
					</div>
				)}

				{!error && !isBusy && payload && visibleFiles.length === 0 && visibleSkippedFiles.length === 0 && hiddenTestCount > 0 && (
					<div
						className="flex-1 min-h-0 flex items-center justify-center p-6"
						data-testid="diff-only-tests-empty-state"
					>
						<div className="max-w-xl w-full bg-glass-card border border-edge rounded-xl p-6 space-y-3 text-center">
							<div className="text-lg font-semibold text-fg">
								{t("infoPanel.diffOnlyTestsTitle")}
							</div>
							<p className="text-sm text-fg-3">
								{t.plural("infoPanel.diffOnlyTestsBody", hiddenTestCount)}
							</p>
							<button
								type="button"
								onClick={() => setIncludeTests(true)}
								className="inline-flex h-8 items-center justify-center rounded-md border border-accent/30 bg-accent/10 px-3 text-xs font-semibold text-accent transition-colors hover:bg-accent/20"
								data-testid="diff-only-tests-enable-button"
							>
								{t("infoPanel.diffOnlyTestsEnable")}
							</button>
						</div>
					</div>
				)}

				{/* An empty diff means "nothing changed" only when the comparison ran.
				    A compare ref that is not in this repo, or one that shares no
				    history with HEAD, produces the same emptiness and must say so
				    instead. */}
				{!error && !isBusy && payload && visibleFiles.length === 0 && visibleSkippedFiles.length === 0 && hiddenTestCount === 0 && (
					payload.fallbackReason === "missing-compare-ref"
						? renderState(
							t("infoPanel.diffMissingCompareRef"),
							t("infoPanel.diffMissingCompareRefBody", { ref: payload.compareLabel }),
						)
						: payload.fallbackReason === "no-merge-base"
						? renderState(
							t("infoPanel.diffNoMergeBase"),
							t("infoPanel.diffNoMergeBaseBody", { ref: payload.compareLabel }),
						)
						: renderState(
							t("infoPanel.diffNoChanges"),
							t("infoPanel.diffNoChangesBody"),
						)
				)}

				{!error && !isBusy && payload && (
					<PrConversationBlock
						payload={prComments}
						refreshing={prCommentsRefreshing}
						error={prCommentsError}
						onRefresh={() => fetchPrComments(true)}
						showResolved={showResolvedThreads}
						onToggleShowResolved={() => setShowResolvedThreads((current) => !current)}
						unmappedThreads={githubThreadGroups?.unmapped ?? []}
						threadActions={{
							exportSelection: githubExportSelection,
							onToggleExport: toggleThreadExport,
							onSendToAgent: sendThreadToAgent,
							sendStates: threadSendStates,
							registerRef: registerCommentRef,
						}}
						diffMode={currentRequest.mode}
						onSwitchToBranchDiff={() => switchDiffMode("branch")}
					/>
				)}

				{!error && !isBusy && payload && diffLib && viewMode && visibleFiles.length > 0 && (
					<ReviewOwner value={task.id}>
					<div ref={sectionsRootRef} className="space-y-5">
						{orderedVisibleFiles.map((file, index) => (
							<TaskDiffFileSection
								// The same file of another task is another diff, with its own open comment.
								key={`${task.id}:${file.id}`}
								file={file}
								worktreePath={task.opsWorktree ? task.worktreePath : task.attachedRepo ?? task.worktreePath}
								diffLib={diffLib}
								resolvedTheme={resolvedTheme}
								viewMode={viewMode}
								searchQuery={searchQuery}
								isCurrentPathMatch={currentSearchMatch?.kind === "path" && currentSearchMatch.fileId === file.id}
								searchReveal={searchReveal?.fileId === file.id ? searchReveal : null}
								comments={inlineComments[file.id] ?? createEmptyInlineCommentFileData()}
								eager={index < EAGER_FILE_COUNT}
								expanded={expandedFiles[file.id] ?? true}
								isRead={readFiles[file.id] ?? false}
								onAddComment={(params) => addInlineComment(params)?.saved}
							onAddAndSendComment={addAndSendInlineComment}
								editingCommentId={editingCommentId}
								onStartEditComment={startEditingComment}
								onCancelEditComment={cancelEditingComment}
								onSaveEditComment={updateInlineComment}
								onDeleteComment={deleteInlineComment}
								onReopenComment={reopenInlineComment}
								onReplyComment={replyToInlineComment}
								onSendComment={sendInlineCommentToAgent}
								sendingCommentIds={sendingCommentIds}
								onToggleExpanded={() => toggleFileExpanded(file.id)}
								onToggleRead={() => toggleFileRead(file.id)}
								mdPreview={resolveMdPreview(file, mdPreviewFiles)}
								onToggleMdPreview={() => {
									const next = !resolveMdPreview(file, mdPreviewFiles);
									const headerStuck = (getScrollOffset(file.id) ?? 0) < -4;
									setMdPreviewFiles((current) => ({ ...current, [file.id]: next }));
									writeStoredMdPreview(`${task.id}:${getReviewFilePath(file)}`, next);
									if (headerStuck) {
										scrollToFile(file.id, { behavior: "auto" });
									}
								}}
								registerCommentRef={registerCommentRef}
								sectionRef={(element) => {
									sectionRefs.current[file.id] = element;
								}}
								githubThreads={githubThreadGroups?.byFile[file.id]}
								githubExportSelection={githubExportSelection}
								onToggleThreadExport={toggleThreadExport}
								onSendThreadToAgent={sendThreadToAgent}
								threadSendStates={threadSendStates}
							/>
						))}
					</div>
					</ReviewOwner>
				)}

				{!error && !isBusy && payload && visibleSkippedFiles.length > 0 && (
					<div className={visibleFiles.length > 0 ? "mt-5" : ""} data-testid="diff-skipped-files">
						<div className="rounded-xl border border-edge bg-glass-card">
							<div className="px-3 py-2 border-b border-edge flex items-center gap-2">
								<span
									aria-hidden="true"
									className="text-base leading-none text-fg-3"
									style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
								>
									{"\u{F0219}"}
								</span>
								<span className="text-xs font-semibold text-fg">
									{t("infoPanel.diffSkippedFilesTitle")}
								</span>
								<span className="text-micro text-fg-3 font-mono">
									{visibleSkippedFiles.length}
								</span>
							</div>
							<ul className="divide-y divide-edge">
								{orderedVisibleSkippedFiles.map((skipped) => {
									const isRead = readFiles[skipped.id] ?? false;
									const isActive = activeFileId === skipped.id;
									return (
										<li
											key={skipped.id}
											ref={(element) => {
												sectionRefs.current[skipped.id] = element;
											}}
											className={`px-3 py-2 flex items-center gap-2 text-xs ${
												isActive ? "bg-accent/10" : ""
											}`}
										>
											<span
												title={statusLabelLong(skipped.status, t)}
												className={`px-1.5 py-0.5 rounded-md border text-dense font-bold ${statusClassName(skipped.status)}`}
											>
												{statusLabel(skipped.status)}
											</span>
											<span
												className={`min-w-0 flex-1 truncate font-mono text-fg-2 ${
													isRead ? "text-fg-muted line-through decoration-1" : ""
												}`}
												title={skipped.displayPath}
											>
												{(skipped.status === "renamed" || skipped.status === "copied") && skipped.oldPath && skipped.newPath
													? (
														<>
															<span className="text-fg-muted">{skipped.oldPath}</span>
															<span className="mx-1.5 text-fg-3">{"→"}</span>
															<span>{skipped.newPath}</span>
														</>
													)
													: skipped.displayPath}
											</span>
											<span className="shrink-0 font-mono text-fg-3 text-micro tabular-nums">
												{formatSkippedSize(skipped.oldSize)}
												<span className="mx-1.5 text-fg-muted">{"→"}</span>
												{formatSkippedSize(skipped.newSize)}
											</span>
											<span className={`shrink-0 px-1.5 py-0.5 rounded-md border text-dense ${
												skipped.reason === "binary"
													? "bg-accent/10 text-accent border-accent/25"
													: "bg-warning/10 text-warning-strong border-warning/25"
											}`}>
												{skipped.reason === "binary"
													? t("infoPanel.diffSkippedReasonBinary")
													: t("infoPanel.diffSkippedReasonLarge")}
											</span>
											<label className="shrink-0 inline-flex items-center gap-1.5 text-dense text-fg-3 cursor-pointer select-none">
												<input
													type="checkbox"
													checked={isRead}
													onChange={() => toggleFileRead(skipped.id)}
													aria-label={t("infoPanel.diffReadFile", { file: skipped.displayPath })}
													className="h-3.5 w-3.5 cursor-pointer"
												/>
												<span>{t("infoPanel.diffRead")}</span>
											</label>
										</li>
									);
								})}
							</ul>
						</div>
					</div>
				)}
			</div>
			</div>
		</div>
	);
}

export default TaskDiffViewer;
