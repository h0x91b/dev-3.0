import { harnessOwnerTaskId } from "../../../shared/harness-chats";
import { storedReplyMedia } from "../../../shared/reply-media";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { createMermaidPlugin } from "@streamdown/mermaid";
import type { MermaidConfig } from "mermaid";
import remarkBreaks from "remark-breaks";
import {
	Streamdown,
	defaultRemarkPlugins,
	type Components,
	type CustomRenderer,
	type MermaidErrorComponentProps,
} from "streamdown";
import { useResolvedTheme } from "../../hooks/useResolvedTheme";
import { useT } from "../../i18n";
import { MarkdownImage, MarkdownImageProvider } from "./markdown-images";
import { type ReplyFiles, ReplyFilesContext, useReplyFiles } from "./reply-files";
import { createSourceLineComponents } from "./markdown-source-lines";
import { isDrivePath, isRelativeUrl } from "../../../shared/relative-url";
import { remarkProtectRelativeUrls, safeLinkHref, unprotect } from "./markdown-urls";
import { escapePathEmphasis, parsePathLinkUrl, remarkBarePathLinks, remarkBareTaskRefs, remarkHtmlAsText } from "./markdown-task-text";
import { pathLinkLabel } from "../../text-path-links";
import { parseRefUri } from "../../../shared/task-refs";
import { parsePathRefUri, pathRefUri } from "../../../shared/path-refs";
import { parseSettingsRefUri } from "../../settings-refs";
import { SettingsRefLink } from "../SettingsRefLink";
import { GitHubRefLink, PathLink, TaskRefLink, TaskRefScopeContext } from "../TaskRefText";
import { useHarnessCodeRenderers } from "../../harness-slots/markdown-blocks";
import { INLINE_BLOCK_RENDERER } from "../../harness/inline-blocks/InlineUiBlock";
import { CommentsChip } from "../../harness/MessageImages";
import { openMediaComments, openReplyMedia, TaskMediaContext } from "../../harness/reply-media";
import { toast } from "../../toast";
import { CHART_RENDERERS } from "../../harness/inline-charts/renderers";
import { parseGitHubRef } from "../../../shared/github-refs";
import { ReplyCell, ReplyHeaderCell, ReplyTable, replyCodePre } from "./reply-blocks";
import { placeReplyBlocks } from "./reply-layout";
import "./reply-layout.css";
import { replyCodeHighlighter } from "./reply-syntax";
import { CHAT_TEXT_ATTR, REPLY_QUOTE_ATTR, REPLY_ENTRY_ATTR, REPLY_STREAMING_ATTR } from "../../harness/reply-selection";

const mermaidPlugin = createMermaidPlugin();
const plugins = { mermaid: mermaidPlugin };
const documentRemarkPlugins = [...Object.values(defaultRemarkPlugins), remarkProtectRelativeUrls];
const commentRemarkPlugins = [...documentRemarkPlugins, remarkBreaks];
// Plain-text authors: HTML stays literal and bare refs become links before the
// URL protector runs, so those links ride its reference token.
const taskTextRemarkPlugins = [
	...Object.values(defaultRemarkPlugins),
	remarkHtmlAsText,
	remarkBareTaskRefs,
	remarkBarePathLinks,
	remarkProtectRelativeUrls,
	remarkBreaks,
];
const allowedTags = {
	details: [],
	summary: [],
	ins: [],
	input: ["type", "checked", "disabled"],
};

function tokenColor(token: string): string | undefined {
	const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
	if (!value) return undefined;

	const channels = value.split(/\s+/);
	if (channels.length === 3 && channels.every((channel) => /^\d+(?:\.\d+)?%?$/.test(channel))) {
		return `rgb(${channels.join(", ")})`;
	}
	return value;
}

function createMermaidConfig(): MermaidConfig {
	const tokens: Record<string, string> = {
		background: "--surface-base",
		primaryColor: "--surface-elevated",
		primaryTextColor: "--text-primary",
		primaryBorderColor: "--border-active",
		secondaryColor: "--surface-raised",
		secondaryTextColor: "--text-primary",
		secondaryBorderColor: "--border-default",
		tertiaryColor: "--surface-overlay",
		tertiaryTextColor: "--text-primary",
		tertiaryBorderColor: "--border-active",
		lineColor: "--text-tertiary",
		textColor: "--text-primary",
		mainBkg: "--surface-elevated",
		nodeBorder: "--border-active",
		clusterBkg: "--surface-raised",
		clusterBorder: "--border-default",
		edgeLabelBackground: "--surface-base",
		titleColor: "--text-primary",
	};
	const themeVariables = Object.fromEntries(
		Object.entries(tokens).flatMap(([name, token]) => {
			const color = tokenColor(token);
			return color ? [[name, color]] : [];
		}),
	);

	return {
		startOnLoad: false,
		securityLevel: "strict",
		suppressErrorRendering: true,
		theme: "base",
		look: "neo",
		htmlLabels: true,
		fontFamily: getComputedStyle(document.body).fontFamily || undefined,
		sequence: {
			useMaxWidth: false,
			wrap: true,
		},
		themeVariables,
	};
}

interface MarkdownRendererConfig {
	mermaid: MermaidConfig;
	theme: "dark" | "light";
}

export function useMarkdownRendererConfig(): MarkdownRendererConfig {
	const theme = useResolvedTheme();
	const mermaid = useMemo(createMermaidConfig, [theme]);
	return useMemo(() => ({ mermaid, theme }), [mermaid, theme]);
}

function MermaidSourceFallback({ chart }: MermaidErrorComponentProps) {
	return (
		<pre data-mermaid-state="error">
			<code className="language-mermaid">{chart}</code>
		</pre>
	);
}

function ExternalMarkdownLink({ children, ...props }: ComponentProps<"a">) {
	return (
		<a {...props} target="_blank" rel="noopener noreferrer">
			{children}
		</a>
	);
}

/** A web address for an `<img>`: http(s) only, never a same-origin path that would carry the session's cookie. Streamdown's hardening drops other schemes first; this holds if it changes. */
export function remoteImageUrl(src: string | undefined): URL | null {
	if (!src || isRelativeUrl(src)) return null;
	try {
		const url = new URL(src);
		return url.protocol === "http:" || url.protocol === "https:" ? url : null;
	} catch {
		return null;
	}
}

/** A remote image stays a placeholder until the reader asks for it: loading it on view would tell its host. */
function ClickToLoadImage({ url, alt }: { url: URL; alt: string | undefined }) {
	const t = useT();
	const [load, setLoad] = useState(false);
	const label = alt || t("harness.imageUntitled");
	if (load) return <img src={url.href} alt={alt ?? ""} referrerPolicy="no-referrer" className="max-h-96 max-w-full rounded-md" data-testid="harness-remote-image-loaded" />;
	return (
		<span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-raised px-2 py-1 align-middle text-xs not-italic" data-testid="harness-remote-image">
			<span className="min-w-0 truncate text-fg-2">{label}</span>
			<span className="min-w-0 truncate font-mono text-fg-muted">{url.host}</span>
			<button
				type="button"
				onClick={() => setLoad(true)}
				aria-label={t("harness.loadImageNamed", { label })}
				className="rounded px-1.5 py-0.5 text-accent shadow-[0_0_0_1px_rgb(var(--border-default))] hover:bg-raised-hover hover:text-accent-emphasis max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				{t("harness.loadImage")}
			</button>
		</span>
	);
}

/** A picture inside a link stays the link's. */
const InLinkContext = createContext(false);

/** A file the reply names: the host reads it only from inside the task's worktree, symlinks resolved (review 2572 B1). */
function WorktreeImage({ src, alt }: { src: string; alt: string | undefined }) {
	const t = useT();
	const images = useContext(ReplyFilesContext);
	const inLink = useContext(InLinkContext);
	const { media, review } = useContext(TaskMediaContext);
	const [opening, setOpening] = useState(false);
	const [image, setImage] = useState<Awaited<ReturnType<ReplyFiles["readImage"]>> | undefined>(undefined);
	useEffect(() => {
		if (!images) return setImage(null);
		let current = true;
		void images.readImage(src).then((read) => current && setImage(read));
		return () => {
			current = false;
		};
	}, [images, src]);
	const label = <span>{t("harness.image", { label: alt || src })}</span>;
	if (image === undefined) return <span className="text-fg-muted" data-testid="harness-worktree-image-loading">{label}</span>;
	if (image === null) return label;
	const picture = <img src={image.dataUrl} alt={alt ?? ""} title={src} className="max-h-96 max-w-full rounded-md" data-testid="harness-worktree-image" />;
	if (!images || inLink) return picture;
	const open = (trigger: HTMLElement) => {
		setOpening(true);
		openReplyMedia({ projectId: images.projectId, taskId: images.taskId, files: [{ src, alt, version: image.version }], at: 0, trigger })
			.then(([id]) => id || toast.error(t("harness.mediaCopyFailed")))
			.catch(() => toast.error(t("harness.mediaCopyFailed")))
			.finally(() => setOpening(false));
	};
	return (
		<button type="button" aria-haspopup="dialog" aria-label={t("harness.mediaOpenImage", { label: alt || src })} aria-busy={opening} onClick={(event) => !opening && open(event.currentTarget)} className="relative inline-block max-w-full cursor-zoom-in rounded-md align-middle" data-testid="harness-worktree-image-open">
			{picture}
			<CommentsChip count={openMediaComments(review, storedReplyMedia(media, image.version)?.id)} />
		</button>
	);
}

/**
 * An image in text an agent wrote: a worktree file is read from disk, a web address loads on a click, and
 * anything else (a file outside the worktree, `data:`) stays its label. Nothing is fetched on view.
 */
function GatedImage({ src, alt }: { src: string | undefined; alt: string | undefined }) {
	const t = useT();
	if (src && isRelativeUrl(src)) return <WorktreeImage src={src} alt={alt} />;
	const url = remoteImageUrl(src);
	if (url) return <ClickToLoadImage url={url} alt={alt} />;
	return <span>{t("harness.image", { label: alt || src || "" })}</span>;
}

export interface MarkdownSourceLines {
	/** 1-based file line the rendered source starts on (whole documents pass 1). */
	lineOffset: number;
	/** File lines carrying a review comment, so their block is marked in place. */
	commentedLines?: ReadonlySet<number> | null;
}

interface MarkdownContentProps {
	body: string;
	document?: boolean;
	imageBaseDir?: string | null;
	imageRootDir?: string | null;
	rendererConfig: MarkdownRendererConfig;
	/** Stamps every prose block with its source line range, for selection comments. */
	sourceLines?: MarkdownSourceLines | null;
	/** Marks body rows of a table with `data-diff-kind`, one entry per row after the header. */
	tableRows?: readonly string[];
	/** Agent-written plain text (a task description): literal HTML, bare `seq:N` refs linked. */
	taskText?: boolean;
	/** Text still arriving: an unclosed fence or emphasis renders as it will once complete. */
	streaming?: boolean;
	/** Text an agent wrote: images load from the worktree (`imageBaseDir`) or on a click, never on view. */
	gatedImages?: boolean;
	/** Extension renderers for fenced code (`harnessMarkdownBlocks`); `codeRenderersKey` changes with the set. */
	codeRenderers?: CustomRenderer[];
	codeRenderersKey?: string;
	/** An agent's reply: every fence gets a header with its language and Copy, a wide table scrolls in its frame. */
	codeFrames?: boolean;
}

/** Lines the header and delimiter rows take before the first body row. */
const TABLE_HEAD_LINES = 2;

export function MarkdownContent({
	body,
	document: isDocument = false,
	imageBaseDir,
	imageRootDir,
	rendererConfig,
	sourceLines,
	tableRows,
	taskText = false,
	streaming = false,
	gatedImages = false,
	codeRenderers,
	codeRenderersKey = "",
	codeFrames = false,
}: MarkdownContentProps) {
	const lineOffset = sourceLines?.lineOffset ?? null;
	const commentedLines = sourceLines?.commentedLines ?? null;
	const rowSignature = tableRows?.join(",") ?? "";
	// An agent's reply: extension fence renderers, and in framed replies the theme-token syntax highlighter.
	const replyPlugins = useMemo(
		() => (codeRenderers || codeFrames ? { ...(codeRenderers && { renderers: codeRenderers }), ...(codeFrames && { code: replyCodeHighlighter }) } : undefined),
		[codeRenderersKey, codeFrames],
	);
	const components = useMemo<Components>(() => ({
		...(lineOffset === null ? {} : createSourceLineComponents(lineOffset, commentedLines)),
		...(tableRows && {
			tr: ({ node, className, ...props }) => {
				const line = node?.position?.start.line;
				const kind = line === undefined ? undefined : tableRows[line - TABLE_HEAD_LINES - 1];
				return <tr {...props} className={`border-border ${className ?? ""}`} data-streamdown="table-row" data-diff-kind={kind} />;
			},
		}),
		a: ({ node: _node, href, children, ...props }) => {
			const target = unprotect(href);
			const taskRef = target ? parseRefUri(target) : null;
			if (taskRef) return <TaskRefLink taskRef={taskRef}>{children}</TaskRefLink>;
			const settingsRef = target ? parseSettingsRefUri(target) : null;
			// Its own label, not the author's; outside task text (a PR comment) the words stay words.
			if (settingsRef) return taskText ? <SettingsRefLink name={settingsRef} /> : <>{children}</>;
			// Only a mention the task text minted (label = token): `[x](docs/a.md#2)` stays a relative link.
			const githubRef = taskText && target && children === target ? parseGitHubRef(target) : null;
			if (githubRef) return <GitHubRefLink githubRef={githubRef} label={target} />;
			// Tokens are dev3's own task text; PR Markdown from outside authors never probes the disk.
			const pathRef = taskText && target ? parsePathRefUri(target) : null;
			if (pathRef) {
				const { line, ...file } = pathRef;
				// Always the real path: link text from an untrusted author must not disguise the file.
				return <PathLink path={pathRefUri(file)} line={line} label={`${file.path}${line ? `:${line}` : ""}`}>{children}</PathLink>;
			}
			if (taskText && target && (isRelativeUrl(target) || isDrivePath(target)) && !target.startsWith("#")) {
				const { path, line } = parsePathLinkUrl(target);
				const text = typeof children === "string" ? children : undefined;
				const label = text ? pathLinkLabel(text) : undefined;
				return <PathLink path={path} line={line} label={label === text ? undefined : label}><InLinkContext.Provider value>{children}</InLinkContext.Provider></PathLink>;
			}
			return <ExternalMarkdownLink {...props} href={safeLinkHref(target)}><InLinkContext.Provider value>{children}</InLinkContext.Provider></ExternalMarkdownLink>;
		},
		img: ({ node: _node, src, ...props }) => gatedImages ? <GatedImage src={unprotect(src)} alt={props.alt} /> : (
			<MarkdownImage
				{...props}
				src={unprotect(src)}
				imageBaseDir={imageBaseDir}
				imageRootDir={imageRootDir}
			/>
		),
		input: ({ node: _node, ...props }) => <input {...props} disabled />,
		strong: ({ node: _node, ...props }) => <strong {...props} />,
		...(codeFrames && {
			pre: replyCodePre(new Set(codeRenderers?.flatMap((renderer) => renderer.language) ?? [])),
			table: ReplyTable,
			td: ReplyCell,
			th: ReplyHeaderCell,
		}),
	}), [imageBaseDir, imageRootDir, lineOffset, commentedLines, rowSignature, taskText, gatedImages, codeFrames, codeRenderersKey]);

	// Streamdown's memo comparator ignores `components`, so a changed set of
	// commented lines or table row kinds only repaints through the key.
	const commentedSignature = commentedLines?.size
		? [...commentedLines].sort((a, b) => a - b).join(",")
		: "";

	return (
		<Streamdown
			key={`${rendererConfig.theme}:${isDocument}:${taskText}:${gatedImages}:${codeFrames}:${codeRenderersKey}:${imageBaseDir ?? ""}:${imageRootDir ?? ""}:${lineOffset ?? ""}:${commentedSignature}:${rowSignature}`}
			mode={streaming ? "streaming" : "static"}
			isAnimating={streaming}
			dir="auto"
			// `space-y-0` zeroes `margin-top` on every block but the first, and it
			// outranks the stylesheet — a document needs its own top margins to put
			// more air above a heading than below it, so it opts out.
			// A task description keeps Streamdown's default block rhythm (`space-y-4`).
			// An agent's reply sets its blocks 10px apart, as the conversation mockup does.
			className={isDocument ? "dev3-md-doc" : codeFrames ? "space-y-2.5" : taskText ? undefined : "space-y-0"}
			components={components}
			controls={false}
			lineNumbers={false}
			// Link safety off: it interposes a confirmation modal on every external
			// link. Streamdown's URL hardener still runs; on top of it `unprotect`
			// and `safeLinkHref` in `markdown-urls.ts` decide what may reach `href`.
			linkSafety={{ enabled: false }}
			allowedTags={allowedTags}
			// Mermaid in an agent's reply is not Streamdown's: its labels and shapes could load images on view (review 2572 B2),
			// so `CHART_RENDERERS` draw it in an isolated frame. An extension's fence renderer is full trust (docs/extensions.md).
			plugins={gatedImages ? replyPlugins : plugins}
			mermaid={gatedImages ? undefined : { config: rendererConfig.mermaid, errorComponent: MermaidSourceFallback }}
			remarkPlugins={taskText ? taskTextRemarkPlugins : isDocument ? documentRemarkPlugins : commentRemarkPlugins}
		>
			{body}
		</Streamdown>
	);
}

export function MarkdownDocument({ body, className, imageBaseDir, imageRootDir, sourceLines }: {
	body: string;
	className?: string;
	/** Directory of the document, so repo-relative images can be read off disk. */
	imageBaseDir?: string | null;
	/** Checkout root, for root-relative image paths (`/docs/shot.png`). */
	imageRootDir?: string | null;
	/** Set to make prose blocks addressable by source line (selection comments). */
	sourceLines?: MarkdownSourceLines | null;
}) {
	const rendererConfig = useMarkdownRendererConfig();
	return (
		<div
			className={`dev3-pr-md min-w-0 text-sm leading-relaxed text-fg${className ? ` ${className}` : ""}`}
			data-testid="markdown-document"
		>
			<MarkdownImageProvider resetKey={body}>
				<MarkdownContent
					body={body}
					document
					imageBaseDir={imageBaseDir}
					imageRootDir={imageRootDir}
					rendererConfig={rendererConfig}
					sourceLines={sourceLines}
				/>
			</MarkdownImageProvider>
		</div>
	);
}

export function CommentMarkdown({ body }: { body: string }) {
	const rendererConfig = useMarkdownRendererConfig();
	return (
		<div
			className="dev3-pr-md min-w-0 text-sm leading-relaxed text-fg"
			data-testid="pr-comment-markdown"
		>
			<MarkdownContent body={body} rendererConfig={rendererConfig} />
		</div>
	);
}

const COMPACT_TONE = { answer: "text-fg-2", thought: "text-fg-3" } as const;

/**
 * A harness agent's reply (design D4): task-text rules, so its HTML stays literal text. The text is partly
 * attacker-influenced (the agent reads web pages), so no image is fetched on view.
 */
export function HarnessReplyMarkdown({
	body,
	projectId,
	taskId,
	streaming = false,
	extensionBlocks = true,
	compact,
	quotable = false,
	entryId,
}: {
	body: string;
	projectId: string;
	taskId: string;
	streaming?: boolean;
	/** The agent's own reply text: a selection in it may be quoted into a review comment. */
	quotable?: boolean;
	/** The stored message the text is from: a discussion may hang on it. */
	entryId?: string;
	/** False for Markdown an extension's own block renders through `block.Markdown`: no renderer recursion. */
	extensionBlocks?: boolean;
	/** A reply nested in a card (a subagent's answer, a thought): the same rules in the card's small type and tone. */
	compact?: "answer" | "thought";
}) {
	const rendererConfig = useMarkdownRendererConfig();
	const scope = useMemo(() => ({ projectId, taskId: harnessOwnerTaskId(taskId) }), [projectId, taskId]);
	const images = useReplyFiles(projectId, taskId);
	const Nested = useMemo(() => function NestedReplyMarkdown({ body: nested }: { body: string }) {
		return <HarnessReplyMarkdown body={String(nested ?? "")} projectId={projectId} taskId={taskId} extensionBlocks={false} />;
	}, [projectId, taskId]);
	// ```mermaid and ```echarts end the chain of any trusted extension that registered them (docs/extensions.md).
	const code = useHarnessCodeRenderers(projectId, scope.taskId, Nested, extensionBlocks, CHART_RENDERERS);
	// ```dev3 is dev3's own inline UI block: always first, so no extension can take the language.
	const renderers = useMemo(() => [INLINE_BLOCK_RENDERER, ...(code.renderers ?? [])], [code.renderers]);
	const reply = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const blocks = reply.current?.firstElementChild;
		if (!quotable || !blocks) return;
		placeReplyBlocks(blocks);
		if (!streaming) return;
		// Streamdown commits new blocks in its own transition. Ignore edits inside a block, like code highlighting.
		const observer = new MutationObserver((changes) => {
			if (changes.some(({ target }) => target === blocks || target.parentNode === blocks)) placeReplyBlocks(blocks);
		});
		observer.observe(blocks, { childList: true, subtree: true });
		return () => observer.disconnect();
	}, [streaming ? null : body, streaming, quotable, rendererConfig.theme, code.key]);
	return (
		<TaskRefScopeContext.Provider value={scope}>
			<ReplyFilesContext.Provider value={images}>
				<div
					className={`dev3-pr-md dev3-task-desc-md dev3-reply-md min-w-0 leading-relaxed ${compact ? `dev3-reply-compact text-xs ${COMPACT_TONE[compact]}` : "font-mono text-chat text-fg"}`}
					ref={reply}
					data-testid="harness-reply-markdown"
					{...(quotable && { [CHAT_TEXT_ATTR]: "", [REPLY_QUOTE_ATTR]: "", [REPLY_STREAMING_ATTR]: streaming ? "true" : "false", ...(entryId && { [REPLY_ENTRY_ATTR]: entryId }) })}
				>
					<MarkdownContent body={escapePathEmphasis(body)} rendererConfig={rendererConfig} taskText streaming={streaming} gatedImages codeFrames codeRenderers={renderers} codeRenderersKey={`dev3:${code.key}`} />
				</div>
			</ReplyFilesContext.Provider>
		</TaskRefScopeContext.Provider>
	);
}

/**
 * A task description as Markdown: comment-sized type, line breaks kept as typed,
 * raw HTML shown literally, and every `seq:N` / `pr:N` a reference chip scoped
 * to the task's own project.
 */
export function TaskDescriptionMarkdown({ body, projectId, taskId }: { body: string; projectId: string; taskId: string }) {
	const rendererConfig = useMarkdownRendererConfig();
	const scope = useMemo(() => ({ projectId, taskId }), [projectId, taskId]);
	return (
		<TaskRefScopeContext.Provider value={scope}>
			<div
				className="dev3-pr-md dev3-task-desc-md min-w-0 text-sm leading-relaxed text-fg-2"
				data-testid="task-description-markdown"
			>
				<MarkdownContent body={escapePathEmphasis(body)} rendererConfig={rendererConfig} taskText />
			</div>
		</TaskRefScopeContext.Provider>
	);
}
