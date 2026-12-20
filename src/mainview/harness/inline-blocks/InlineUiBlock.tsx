import { createElement, useMemo, type ReactNode } from "react";
import { CodeBlock, type CustomRenderer, type CustomRendererProps } from "streamdown";
import { useT } from "../../i18n";
import { TaskRefLink } from "../../components/TaskRefText";
import { refUri } from "../../../shared/task-refs";
import { sanitizeBlock, type BlockNode } from "./sanitize";
import { INLINE_BLOCK_LANGUAGE } from "./language";
import "./inline-blocks.css";

function renderNodes(nodes: BlockNode[]): ReactNode[] {
	return nodes.map((node, index) => {
		if (node.kind === "text") return node.text;
		if (node.kind === "ref") return <TaskRefLink key={index} taskRef={node.ref}>{refUri(node.ref)}</TaskRefLink>;
		const { tag, attrs, children, linkHost } = node;
		const props: Record<string, unknown> = { key: index, ...attrs };
		if (tag === "a") Object.assign(props, { target: "_blank", rel: "noopener noreferrer" });
		const kids = renderNodes(children);
		// Where a link really goes, whenever its text does not already say so.
		if (linkHost) kids.push(<span key="host" className="dev3-block-link-host"> <span aria-hidden="true">↗</span> {linkHost}</span>);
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

/** One ```dev3 fence in a harness reply: a placeholder while it streams, then the sanitized block, drawn once. */
export function InlineUiBlock({ code, isIncomplete }: Pick<CustomRendererProps, "code" | "isIncomplete">) {
	const t = useT();
	const block = useMemo(() => (isIncomplete ? null : sanitizeBlock(code)), [code, isIncomplete]);
	if (!block) {
		return (
			<div className="dev3-ui dev3-block-pending" role="status" data-testid="harness-ui-block-pending">
				{t("harness.uiBlockPending")}
			</div>
		);
	}
	if (!block.ok) return <BlockFallback code={code} reason={block.reason} />;
	return (
		<div
			className="dev3-ui dev3-block"
			role="group"
			aria-roledescription={t("harness.uiBlockRole")}
			data-testid="harness-ui-block"
			data-dev3-stripped={block.stripped || undefined}
		>
			{renderNodes(block.nodes)}
		</div>
	);
}

export const INLINE_BLOCK_RENDERER: CustomRenderer = {
	language: INLINE_BLOCK_LANGUAGE,
	component: ({ code, isIncomplete }: CustomRendererProps) => <InlineUiBlock code={code} isIncomplete={isIncomplete} />,
};
