import { createContext, Fragment, useContext, useMemo, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { useT } from "../i18n";
import { activateTaskPrRef } from "../task-ref-open";
import { findRefsInText, formatRef, refUri, type TaskPrRef } from "../../shared/task-refs";
import { findGitHubRefsInText, formatGitHubRef, gitHubRefUrl, type GitHubRef } from "../../shared/github-refs";
import type { TaskPRBadgeInfo } from "../../shared/types";
import { useTaskPrRefPreview } from "../task-ref-preview";
import { TaskRefHoverCard } from "./TaskRefPreviewCard";
import TaskPrStatusPopover from "./TaskPrStatusPopover";

/**
 * A reference reads as the board's own chip (the card's `#seq` ink on an accent
 * tint), so it is visibly a task or PR and not just a coloured word. Inline, not
 * inline-flex: the chip has to sit on the text's baseline and wrap with it. A PR
 * also gets the card's PR glyph, painted by `.task-ref-pr` so copying skips it.
 */
const REF_CHIP_CLASS = "inline cursor-pointer rounded-[0.3125rem] border-0 bg-accent/10 px-1 py-px align-baseline font-mono font-semibold text-accent [box-decoration-break:clone] transition-[color,background-color] duration-150 ease-out hover:bg-accent/20 hover:text-accent-emphasis focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent";

interface TaskRefScope {
	/** Project a bare reference belongs to — the project of the surrounding text. */
	projectId?: string;
	taskId?: string;
}

/**
 * Where a bare reference resolves when the renderer cannot pass it down — inside
 * markdown, whose link component knows nothing about the task it renders for.
 */
export const TaskRefScopeContext = createContext<TaskRefScope>({});

interface TaskRefLinkProps {
	taskRef: TaskPrRef;
	contextProjectId?: string;
	taskId?: string;
	/** A markdown link's own label; defaults to the token. */
	children?: ReactNode;
	/** False inside a preview card: a nested card would close its parent on the way in. */
	preview?: boolean;
}

/**
 * One `<seq:N>` / `<pr:N>` reference as an inline link. The label drops the angle
 * brackets (`seq:115`, `pr:2187`) so it reads as a link, not markup, while staying
 * the same token agents write. A task opens in the app, a PR on GitHub; hovering
 * previews either one.
 */
export function TaskRefLink({ taskRef, contextProjectId, taskId, children, preview = true }: TaskRefLinkProps) {
	const t = useT();
	const scope = useContext(TaskRefScopeContext);
	const projectId = contextProjectId ?? scope.projectId;
	const errorTaskId = taskId ?? scope.taskId;
	const token = formatRef(taskRef);
	const uri = refUri(taskRef);
	const onClick = (event: MouseEvent) => {
		// Refs sit inside clickable rows and cards; the link wins the click.
		event.preventDefault();
		event.stopPropagation();
		void activateTaskPrRef(uri, { t, contextProjectId: projectId, taskId: errorTaskId });
	};
	const link = (
		<button
			type="button"
			onClick={onClick}
			className={`${REF_CHIP_CLASS} ${taskRef.kind === "pr" ? "task-ref-pr" : ""}`}
			aria-label={t(taskRef.kind === "task" ? "taskRef.openTask" : "taskRef.openPr", { ref: token })}
			data-task-ref={uri}
			data-task-ref-preview={preview ? undefined : "off"}
		>
			{children ?? uri}
		</button>
	);
	if (!preview) return link;
	return taskRef.kind === "task"
		? <TaskRefHoverCard refUri={uri} contextProjectId={projectId}>{link}</TaskRefHoverCard>
		: <PrRefPopover number={taskRef.number} refUri={uri} contextProjectId={projectId}>{link}</PrRefPopover>;
}

/**
 * An `owner/repo#N` mention as the same chip, opening on GitHub. Hover reads the
 * issue or PR through gh, lazily, as the board's GitHub account.
 */
export function GitHubRefLink({ githubRef, label, contextProjectId, preview = true }: {
	githubRef: GitHubRef;
	/** The mention as the author wrote it (`o/r#0001`); defaults to the canonical token. */
	label?: string;
	contextProjectId?: string;
	preview?: boolean;
}) {
	const t = useT();
	const scope = useContext(TaskRefScopeContext);
	const projectId = contextProjectId ?? scope.projectId;
	const token = formatGitHubRef(githubRef);
	// A real link: Cmd/middle-click and the URL on hover work; `!no-underline` beats markdown's `a` rule.
	const link = (
		<a
			href={gitHubRefUrl(githubRef)}
			target="_blank"
			rel="noopener noreferrer"
			onClick={(event: MouseEvent) => event.stopPropagation()}
			className={`${REF_CHIP_CLASS} task-ref-gh !no-underline`}
			aria-label={t("githubRef.open", { ref: label ?? token })}
			data-github-ref={token}
			data-task-ref-preview={preview ? undefined : "off"}
		>
			{label ?? token}
		</a>
	);
	return preview ? <TaskRefHoverCard refUri={token} contextProjectId={projectId}>{link}</TaskRefHoverCard> : link;
}

/** A `<pr:N>` gets the same status popover as a card's PR badge, loaded on first open. */
function PrRefPopover({ number, refUri: uri, contextProjectId, children }: { number: number; refUri: string; contextProjectId?: string; children: ReactElement }) {
	const { state, load, refresh } = useTaskPrRefPreview(uri, contextProjectId);
	const preview = state.status === "ready" && state.preview?.kind === "pr" ? state.preview : null;
	const prInfo: TaskPRBadgeInfo = preview?.badge ?? { number, url: preview?.target.url ?? "" };
	return (
		<TaskPrStatusPopover
			prInfo={prInfo}
			onOpen={load}
			onRefresh={async () => {
				const fresh = await refresh();
				return fresh?.kind === "pr" && fresh.badge != null;
			}}
		>
			{children}
		</TaskPrStatusPopover>
	);
}

export type TaskTextPart = string | { ref: TaskPrRef; key: number } | { github: GitHubRef; raw: string; key: number };

/** Split plain text into strings, task / PR references and GitHub mentions. Pure, so it is unit-testable. */
export function splitTaskRefs(text: string): TaskTextPart[] {
	const tokens: Array<{ start: number; end: number; part: TaskTextPart }> = [
		...findRefsInText(text).map((m) => ({ start: m.start, end: m.end, part: { ref: m.ref, key: m.start } })),
		...findGitHubRefsInText(text).map((m) => ({ start: m.start, end: m.end, part: { github: m.ref, raw: m.raw, key: m.start } })),
	].sort((a, b) => a.start - b.start);
	const parts: TaskTextPart[] = [];
	let cursor = 0;
	for (const token of tokens) {
		if (token.start < cursor) continue;
		if (token.start > cursor) parts.push(text.slice(cursor, token.start));
		parts.push(token.part);
		cursor = token.end;
	}
	if (cursor < text.length) parts.push(text.slice(cursor));
	return parts;
}

interface TaskRefTextProps {
	text: string;
	contextProjectId?: string;
	taskId?: string;
	preview?: boolean;
}

/**
 * Agent-written plain text with every `<seq:N>` / `<pr:N>` and `owner/repo#N` turned into a link.
 * Renders inline fragments only, so it drops into any existing `whitespace-pre-wrap`
 * container without changing its layout.
 */
export function TaskRefText({ text, contextProjectId, taskId, preview }: TaskRefTextProps): ReactNode {
	const parts = useMemo(() => splitTaskRefs(text), [text]);
	if (parts.length === 1 && typeof parts[0] === "string") return parts[0];
	return parts.map((part, i) => {
		if (typeof part === "string") return <Fragment key={`t${i}`}>{part}</Fragment>;
		if ("github" in part) return <GitHubRefLink key={`g${part.key}`} githubRef={part.github} label={part.raw} contextProjectId={contextProjectId} preview={preview} />;
		return <TaskRefLink key={`r${part.key}`} taskRef={part.ref} contextProjectId={contextProjectId} taskId={taskId} preview={preview} />;
	});
}
