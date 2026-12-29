import { createElement, useMemo, type ReactNode } from "react";
import { CodeBlock, type CustomRenderer, type CustomRendererProps } from "streamdown";
import { HarnessIcon } from "../HarnessIcon";
import { useLocale, useT } from "../../i18n";
import { TaskRefLink } from "../../components/TaskRefText";
import { SettingsRefLink } from "../../components/SettingsRefLink";
import { cellTextAttrs } from "../../components/pr-review/table-cells";
import { refUri } from "../../../shared/task-refs";
import { MAX_BLOCK_SOURCE_CHARS, sanitizeBlock, type BlockNode } from "./sanitize";
import { INLINE_BLOCK_LANGUAGE } from "./language";
import { ExtensionCard } from "./ExtensionCard";
import { MediaGroup } from "./MediaGroup";
import { useStreamingBlock } from "./partial";
import "./inline-blocks.css";

type ListStyle = "checklist" | "steps";

function ListMark({ style, classes }: { style: ListStyle; classes?: string }) {
	const t = useT();
	const states = classes?.split(" ") ?? [];
	if (states.includes("skipped")) return null;
	const done = states.includes("done");
	const failed = states.includes("failed");
	if (style === "steps" && !done && !failed) return null;
	const active = states.includes("active");
	const icon = failed ? "triangle-alert" : done ? "badge-check" : active ? "play" : "list-todo";
	const label = failed ? "harness.toolFailed" : done ? "harnessSubagent.done" : active ? "harness.toolRunning" : "harness.toolNotRun";
	return (
		<span className="dev3-list-mark" role="img" aria-label={t(label)}>
			<HarnessIcon name={icon} className="size-full" />
		</span>
	);
}

type MediaNode = Extract<BlockNode, { kind: "media" }>;

const isMedia = (node: BlockNode | undefined): node is MediaNode => node?.kind === "media";
const isBlank = (node: BlockNode | undefined) => node?.kind === "text" && !node.text.trim();

/** The run of `<media>` elements starting at `from`, with only whitespace between them: one gallery. */
function mediaRun(nodes: BlockNode[], from: number): MediaNode[] {
	const run: MediaNode[] = [];
	for (let at = from; at < nodes.length; at++) {
		const node = nodes[at];
		if (isMedia(node)) run.push(node);
		else if (!isBlank(node)) break;
	}
	return run;
}

function inMediaRun(nodes: BlockNode[], index: number): boolean {
	let before = index - 1;
	while (isBlank(nodes[before])) before--;
	return isMedia(nodes[before]);
}

function blockText(node: BlockNode): string {
	if (node.kind === "text") return node.text;
	if (node.kind === "ref") return refUri(node.ref);
	if (node.kind === "extension") return node.path;
	if (node.kind === "settings") return `settings:${node.name}`;
	return node.kind === "element" ? `${node.children.map(blockText).join("")}${node.linkHost ? ` ${node.linkHost}` : ""}` : "";
}

function renderNodes(nodes: BlockNode[], list?: ListStyle): ReactNode[] {
	return nodes.map((node, index) => {
		if (node.kind === "text") return node.text;
		if (node.kind === "media") return inMediaRun(nodes, index) ? null : <MediaGroup key={index} items={mediaRun(nodes, index).map((item) => item.media)} />;
		if (node.kind === "ref") return <TaskRefLink key={index} taskRef={node.ref}>{refUri(node.ref)}</TaskRefLink>;
		if (node.kind === "settings") return <SettingsRefLink key={index} name={node.name} />;
		if (node.kind === "extension") return <ExtensionCard key={index} path={node.path} />;
		const { tag, attrs, children, linkHost } = node;
		const props: Record<string, unknown> = { key: index, ...attrs };
		if (tag === "a") Object.assign(props, { target: "_blank", rel: "noopener noreferrer" });
		if (tag === "td" || tag === "th") Object.assign(props, cellTextAttrs(blockText(node)));
		const listStyle = attrs.className?.split(" ").find((token) => token === "checklist" || token === "steps");
		const kids = renderNodes(children, listStyle);
		if (tag === "li" && list) kids.unshift(<ListMark key="mark" style={list} classes={attrs.className} />);
		// Where a link really goes, whenever its text does not already say so.
		if (linkHost) kids.push(<span key="host" className="dev3-block-link-host"> <HarnessIcon name="external-link" className="inline-block size-3 align-middle" /> {linkHost}</span>);
		const element = createElement(tag, props, ...kids);
		// A table wider than the reply column scrolls inside its own frame.
		return tag === "table" ? <div key={index} className="dev3-block-table">{element}</div> : element;
	});
}

function BlockFallback({ code, reason }: { code: string; reason: "too-large" | "empty" }) {
	const t = useT();
	return (
		<div className="my-3 min-w-0" data-testid="harness-ui-block-fallback" data-reason={reason}>
			<p className="mb-1 text-xs text-fg-muted">{t(reason === "too-large" ? "harness.uiBlockTooLarge" : "harness.uiBlockEmpty")}</p>
			<CodeBlock code={code} language="html" lineNumbers={false} />
		</div>
	);
}

/**
 * A local guess at how much of the block has arrived: no per-block token count exists, so ~4 characters a token.
 * Markup tokenizes denser than prose, so this is a rough growth signal, not a real count.
 */
export function estimateBlockTokens(code: string): number {
	return Math.ceil(code.trimEnd().length / 4);
}

/**
 * The placeholder of a fence still arriving. Only the static text is the live region; the counter is
 * aria-hidden so a screen reader hears "Drawing block…" once, not every streamed chunk.
 */
function PendingBlock({ code }: { code: string }) {
	const t = useT();
	const [locale] = useLocale();
	const tokens = estimateBlockTokens(code);
	// Past the cap nothing more is drawn early and the finished block will be source: say so, once, not as a glitch.
	const tooLarge = code.length > MAX_BLOCK_SOURCE_CHARS;
	return (
		<div className="dev3-ui dev3-block-pending" data-testid="harness-ui-block-pending" data-too-large={tooLarge || undefined}>
			<span role="status">{t(tooLarge ? "harness.uiBlockPendingTooLarge" : "harness.uiBlockPending")}</span>
			{tokens > 0 && (
				<span className="dev3-block-pending-count" aria-hidden="true" data-testid="harness-ui-block-progress" data-tokens={tokens}>
					{t.plural("harness.uiBlockTokens", tokens, { count: tokens.toLocaleString(locale) })}
				</span>
			)}
		</div>
	);
}

/**
 * One ```dev3 fence in a harness reply. While it streams, its closed top-level elements are drawn (sanitized, like
 * the finished block) above a placeholder with a live size estimate; once the fence closes, the whole block. The
 * block keeps its place in the tree from one to the other, so finishing never remounts what is already drawn.
 */
export function InlineUiBlock({ code, isIncomplete }: Pick<CustomRendererProps, "code" | "isIncomplete">) {
	const t = useT();
	const finished = useMemo(() => (isIncomplete ? null : sanitizeBlock(code)), [code, isIncomplete]);
	const partial = useStreamingBlock(isIncomplete ? code : null);
	if (finished && !finished.ok) return <BlockFallback code={code} reason={finished.reason} />;
	const block = finished ?? partial;
	return (
		<>
			{block?.ok && (
				<div
					className="dev3-ui dev3-block"
					role="group"
					aria-roledescription={t("harness.uiBlockRole")}
					aria-busy={finished ? undefined : true}
					data-testid="harness-ui-block"
					data-streaming={finished ? undefined : "1"}
					data-dev3-stripped={block.stripped || undefined}
				>
					{renderNodes(block.nodes)}
				</div>
			)}
			{!finished && <PendingBlock code={code} />}
		</>
	);
}

export const INLINE_BLOCK_RENDERER: CustomRenderer = {
	language: INLINE_BLOCK_LANGUAGE,
	component: ({ code, isIncomplete }: CustomRendererProps) => <InlineUiBlock code={code} isIncomplete={isIncomplete} />,
};
