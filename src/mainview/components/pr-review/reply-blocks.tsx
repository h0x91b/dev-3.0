import { HarnessIcon } from "../../harness/HarnessIcon";
import { cloneElement, isValidElement, useEffect, useRef, useState, type ComponentProps, type ReactElement, type ReactNode, type RefObject } from "react";
import type { Components } from "streamdown";
import { useT } from "../../i18n";
import { copyTextToClipboard } from "../../utils/clipboard";
import { cellTextAttrs, isShortCell } from "./table-cells";

const COPIED_MS = 1500;

/** Short fence tags agents write, spelled out the way the header names them. */
const LANGUAGE_NAMES: Record<string, string> = {
	ts: "typescript",
	js: "javascript",
	py: "python",
	rb: "ruby",
	rs: "rust",
	kt: "kotlin",
	sh: "shell",
	zsh: "shell",
	yml: "yaml",
	md: "markdown",
};

export function codeLanguageName(language: string): string {
	const tag = language.trim().toLowerCase();
	return LANGUAGE_NAMES[tag] ?? tag;
}

interface HastNode {
	type?: string;
	tagName?: string;
	value?: string;
	properties?: { className?: unknown };
	children?: HastNode[];
	position?: { start: { line: number }; end: { line: number } };
}

function hastText(node: HastNode | undefined): string {
	if (!node) return "";
	if (node.type === "text") return node.value ?? "";
	return (node.children ?? []).map(hastText).join("");
}

/**
 * The source and fence language of a `<pre><code class="language-x">` node. While a streamed fence is still
 * on its opening line the tag is half-typed (`t`, `ty`…), so the language stays empty until that line ends.
 */
export function fenceOf(pre: HastNode | undefined): { code: string; language: string } {
	const code = pre?.children?.find((child) => child.tagName === "code");
	const classes = code?.properties?.className;
	const list = Array.isArray(classes) ? classes.map(String) : typeof classes === "string" ? classes.split(/\s+/) : [];
	const onOpeningLine = pre?.position !== undefined && pre.position.end.line === pre.position.start.line;
	const language = onOpeningLine ? "" : list.find((name) => name.startsWith("language-"))?.slice("language-".length) ?? "";
	return { code: hastText(code).replace(/\n$/, ""), language };
}

export function ReplyCodeCopy({ code, language }: { code: string; language: string }) {
	const t = useT();
	const [copied, setCopied] = useState<boolean | null>(null);
	useEffect(() => {
		if (copied === null) return;
		const timer = setTimeout(() => setCopied(null), COPIED_MS);
		return () => clearTimeout(timer);
	}, [copied]);
	const labels = [t("harness.copyCode"), t("harness.copied"), t("harness.copyFailedShort")];
	const shown = copied === null ? 0 : copied ? 1 : 2;
	// All three labels share one cell, so the button never changes width; the name stays put and the status line speaks.
	return (
		<>
		<button
			type="button"
			className="dev3-reply-code-copy"
			aria-label={language ? t("harness.copyCodeNamed", { language }) : t("harness.copyCodeAria")}
			data-state={copied === null ? undefined : copied ? "copied" : "failed"}
			onClick={() => void copyTextToClipboard(code).then(setCopied)}
			data-testid="harness-reply-code-copy"
		>
			<span className="dev3-reply-code-icon" aria-hidden="true">
				<HarnessIcon name="clipboard" data-icon="copy" />
				<HarnessIcon name="check-check" data-icon="copied" />
			</span>
			<span className="dev3-reply-code-label" aria-hidden="true">
				{labels.map((text, index) => <span key={index} data-on={index === shown || undefined}>{text}</span>)}
			</span>
		</button>
		<span className="sr-only" role="status">{copied === null ? "" : copied ? t("harness.copied") : t("harness.copyFailed")}</span>
		</>
	);
}

/** One fenced block of an agent's reply: a header naming the language, with Copy, over Streamdown's own body. */
export function ReplyCodeFrame({ code, language, children }: { code: string; language: string; children: ReactNode }) {
	const t = useT();
	const name = codeLanguageName(language);
	return (
		<div className="dev3-reply-code" data-testid="harness-reply-code" data-language={name || undefined}>
			<div className="dev3-ui dev3-reply-code-head" data-quote-skip="">
				<span className="dev3-reply-code-lang" translate={name ? "no" : undefined}>{name || t("harness.codeNoLanguage")}</span>
				<ReplyCodeCopy code={code} language={name} />
			</div>
			{children}
		</div>
	);
}

/**
 * The `pre` component for an agent's reply. Streamdown's own `pre` only marks its child as a block, so this
 * does the same inside the frame. A fence an extension renders (`rendered`) is left to it, frameless.
 */
export function replyCodePre(rendered: ReadonlySet<string>): NonNullable<Components["pre"]> {
	return function ReplyPre({ node, children }) {
		const block = isValidElement(children) ? cloneElement(children as ReactElement<Record<string, unknown>>, { "data-block": "true" }) : children;
		const fence = fenceOf(node as HastNode | undefined);
		if (rendered.has(fence.language)) return <>{block}</>;
		return <ReplyCodeFrame code={fence.code} language={fence.language}>{block}</ReplyCodeFrame>;
	};
}

/** A table cell of an agent's reply, marked by what its text needs. */
export function ReplyCell({ node, className: _className, children, ...props }: ComponentProps<"td"> & { node?: unknown }) {
	return <td {...props} data-streamdown="table-cell" {...cellTextAttrs(hastText(node as HastNode | undefined))}>{children}</td>;
}

export function ReplyHeaderCell({ node, className: _className, children, ...props }: ComponentProps<"th"> & { node?: unknown }) {
	return <th {...props} data-streamdown="table-header-cell" {...cellTextAttrs(hastText(node as HastNode | undefined))}>{children}</th>;
}

/** Which sides of a sideways scroller hide content, measured physically so RTL fades the right edge. */
function useHiddenSides(ref: RefObject<HTMLDivElement | null>): { left: boolean; right: boolean } {
	const [sides, setSides] = useState({ left: false, right: false });
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const measure = () => {
			const max = el.scrollWidth - el.clientWidth;
			const fromLeft = getComputedStyle(el).direction === "rtl" ? max + el.scrollLeft : el.scrollLeft;
			const next = { left: max > 1 && fromLeft > 1, right: max > 1 && fromLeft < max - 1 };
			setSides((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
		};
		measure();
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		observer?.observe(el);
		if (el.firstElementChild) observer?.observe(el.firstElementChild);
		el.addEventListener("scroll", measure, { passive: true });
		return () => {
			observer?.disconnect();
			el.removeEventListener("scroll", measure);
		};
	}, [ref]);
	return sides;
}

/** How many columns hold prose rather than short values: a lone prose column may shrink further before the table scrolls. */
export function proseColumns(table: HastNode | undefined): number {
	const prose = new Set<number>();
	const visit = (node: HastNode) => {
		if (node.tagName === "tr") {
			node.children?.filter((cell) => cell.tagName === "td").forEach((cell, index) => {
				if (!isShortCell(hastText(cell))) prose.add(index);
			});
			return;
		}
		node.children?.forEach(visit);
	};
	if (table) visit(table);
	return prose.size;
}

/**
 * A table of an agent's reply. When it is wider than the reply it scrolls inside its frame: the hidden side
 * fades out, and the scroller joins the tab order so a keyboard can scroll it (WebKit does not on its own).
 */
export function ReplyTable({ node, children, ...props }: ComponentProps<"table"> & { node?: unknown }) {
	const t = useT();
	const ref = useRef<HTMLDivElement>(null);
	const hidden = useHiddenSides(ref);
	const scrolls = hidden.left || hidden.right;
	return (
		<div className="dev3-reply-table" data-streamdown="table-wrapper">
			<div
				ref={ref}
				className="dev3-reply-table-scroll"
				data-hidden-left={hidden.left || undefined}
				data-hidden-right={hidden.right || undefined}
				tabIndex={scrolls ? 0 : undefined}
				role={scrolls ? "region" : undefined}
				aria-label={scrolls ? t("harness.wideTable") : undefined}
				data-testid="harness-reply-table"
			>
				<table {...props} data-streamdown="table" data-prose-columns={proseColumns(node as HastNode | undefined)}>{children}</table>
			</div>
		</div>
	);
}
