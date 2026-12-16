import { Fragment, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useT } from "../i18n";
import { openTaskBySeq, type TaskSeqTarget } from "../task-ref-open";
import { REF_CHIP_CLASS, TaskRefScopeContext } from "./TaskRefText";
import { TaskRefHoverCard } from "./TaskRefPreviewCard";

export interface TaskSeqLinkSpec extends TaskSeqTarget {
	/** What the text shows; defaults to `#seq`. A variant reads `#7-2`. */
	label?: string;
	/**
	 * Replaces the default open. A dialog that must not be answered passes one
	 * that parks its question first (`moveOffersToTask`), then navigates.
	 */
	onOpen?: () => void;
	/** Tooltip: what opening does to the surrounding question, when it matters. */
	hint?: string;
	/** Hover preview of the task. Off inside modals, where its Escape and portal fight the dialog. */
	preview?: boolean;
	/** `title`: the label is the task's title, shown as inline text that underlines on hover, not a mono chip. */
	appearance?: "chip" | "title";
}

const TITLE_LINK_CLASS = "cursor-pointer select-text rounded-sm underline decoration-dotted underline-offset-2 transition-colors duration-150 hover:text-accent hover:decoration-solid focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent";

/**
 * A task number the app itself prints (`#43`, `task #1`) as the same chip a
 * `<seq:N>` gets in agent text: it opens that task, on whichever board holds it.
 */
export function TaskSeqLink({ seq, projectId, taskId, label, onOpen, hint, preview = false, appearance = "chip" }: TaskSeqLinkSpec) {
	const t = useT();
	const text = label ?? `#${seq}`;
	const open = (event: MouseEvent | KeyboardEvent) => {
		// These sit inside clickable rows, cards and dialog titles; the link wins the click.
		event.preventDefault();
		event.stopPropagation();
		if (onOpen) onOpen();
		else void openTaskBySeq({ seq, projectId, taskId }, { t });
	};
	const shared = {
		"aria-label": t("taskRef.openTask", { ref: text }),
		...(hint ? { title: hint, "aria-description": hint } : {}),
		"data-task-seq-link": seq,
	};
	// A title runs inside a sentence and must wrap with it, which a <button> never does in Chromium.
	const link = appearance === "title" ? (
		<span
			role="button"
			tabIndex={0}
			onClick={open}
			onKeyDown={(event) => {
				// A dialog's keyboard guard cancels keys a button must not take; a span has no native press to cancel.
				if (event.defaultPrevented) return;
				if (event.key === "Enter" || event.key === " ") open(event);
			}}
			className={TITLE_LINK_CLASS}
			data-task-title-link=""
			{...shared}
		>
			{text}
		</span>
	) : (
		<button type="button" onClick={open} className={REF_CHIP_CLASS} {...shared}>
			{text}
		</button>
	);
	if (!preview) return link;
	return (
		<TaskRefScopeContext.Provider value={{ projectId }}>
			<TaskRefHoverCard refUri={`seq:${seq}`} contextProjectId={projectId}>{link}</TaskRefHoverCard>
		</TaskRefScopeContext.Provider>
	);
}

// Free text (a task title, a board name) is interpolated next to the slots, so a per-session
// nonce keeps a title that happens to contain the delimiters from forging a link.
const SLOT_NONCE = Math.random().toString(36).slice(2, 10);
const SLOT_OPEN = `\uE000${SLOT_NONCE}`;
const SLOT_CLOSE = "\uE001";
const TITLE_MARK = "=";
const SLOT_PATTERN = new RegExp(`(#?)\uE000${SLOT_NONCE}(${TITLE_MARK}?)(\\w+):([^\uE001]*)\uE001`, "g");

/**
 * A placeholder to interpolate into translated copy in place of a seq label (`"7-2"`).
 * The copy keeps its own `#` (`"Task #{seq} asks…"`); `renderTaskLinks` folds it into the link.
 */
export function taskLinkSlot(name: string, seqLabel: string): string {
	return `${SLOT_OPEN}${name}:${seqLabel}${SLOT_CLOSE}`;
}

/**
 * A placeholder for a task's title, opening through the same slot spec as the `taskLinkSlot`
 * of that name: copy like `Asked by task #{seq} — {title}` gets both halves as one link target.
 */
export function taskTitleSlot(name: string, title: string): string {
	return `${SLOT_OPEN}${TITLE_MARK}${name}:${title.replace(/[\uE000\uE001]/g, "")}${SLOT_CLOSE}`;
}

export type TaskLinkSlots = Record<string, TaskSeqLinkSpec | null | undefined>;

/**
 * Translated text with its `taskLinkSlot` placeholders turned into task links. A slot
 * with no spec stays its plain label, so copy never shows a placeholder.
 */
export function renderTaskLinks(text: string, slots: TaskLinkSlots | undefined): ReactNode {
	if (!text.includes(SLOT_OPEN)) return text;
	const parts: ReactNode[] = [];
	let cursor = 0;
	for (const match of text.matchAll(SLOT_PATTERN)) {
		const start = match.index ?? 0;
		const [whole, hash, titleMark, name, value] = match;
		if (start > cursor) parts.push(<Fragment key={`t${cursor}`}>{text.slice(cursor, start)}</Fragment>);
		const spec = slots?.[name];
		if (titleMark) {
			if (hash) parts.push(<Fragment key={`h${start}`}>{hash}</Fragment>);
			parts.push(spec ? <TaskSeqLink key={`l${start}`} {...spec} label={value} appearance="title" /> : <Fragment key={`l${start}`}>{value}</Fragment>);
		} else {
			const label = `${hash}${value}`;
			parts.push(spec ? <TaskSeqLink key={`l${start}`} {...spec} label={spec.label ?? label} /> : <Fragment key={`l${start}`}>{label}</Fragment>);
		}
		cursor = start + whole.length;
	}
	if (cursor < text.length) parts.push(<Fragment key={`t${cursor}`}>{text.slice(cursor)}</Fragment>);
	return parts;
}

/** The same text as a plain string, every slot back to its label: what a reader sees, without the links. */
export function plainTaskLinks(text: string): string {
	return text.replace(SLOT_PATTERN, (_whole, hash: string, _titleMark: string, _name: string, value: string) => `${hash}${value}`);
}
