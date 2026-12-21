import { type ReactNode, useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { matchesShortcut, shortcutById, shortcutKeysFor } from "../keymap";

const ICON = "'JetBrainsMono Nerd Font Mono'";

interface ReviewComposerProps {
	/** Where the comment lands, already worded for the surface: `src/a.ts · New line 4`, `Overview › Agent success`. */
	anchorLabel: string;
	onCancel: () => void;
	onSubmit: (body: string) => void;
	onSubmitAndSend: (body: string) => void;
	/** The text as typed, reported on mount and on every change, for a host that reacts to an empty draft. */
	onTextChange?: (text: string) => void;
	/** Overrides for a surface whose anchor is not a line: the heading and the textarea's hint. */
	title?: string;
	placeholder?: string;
	/** What the comment is about, shown between the heading and the textarea (a quoted selection). */
	context?: ReactNode;
	/** Text to start from, for a host that restores a draft; read on mount only. */
	initialValue?: string;
}

/**
 * The one composer every review surface opens. Three actions, budgeted: Cancel,
 * `Send now` (the one-shot lane — parked in the review AND shipped to the agent
 * in one click) and `Add comment` (parked for the batch).
 */
export function ReviewComposer({ anchorLabel, onCancel, onSubmit, onSubmitAndSend, onTextChange, title, placeholder, context, initialValue = "" }: ReviewComposerProps) {
	const t = useT();
	const [value, setValue] = useState(initialValue);
	// A second click before React re-renders still sees the old text: the first submit spends it.
	const spent = useRef(false);
	const trimmedValue = value.trim();
	const sendKeys = shortcutKeysFor(shortcutById("review-comment-send")!);
	useEffect(() => { onTextChange?.(value); }, [value, onTextChange]);

	const sendNow = () => {
		if (!trimmedValue || spent.current) return;
		spent.current = true;
		onSubmitAndSend(trimmedValue);
		setValue("");
	};

	return (
		<form
			className="dev3-inline-comment dev3-inline-comment--composer border-t border-edge bg-base/90 px-4 py-3 space-y-3"
			onSubmit={(event) => {
				event.preventDefault();
				if (!trimmedValue || spent.current) return;
				spent.current = true;
				onSubmit(trimmedValue);
				setValue("");
			}}
		>
			<div className="space-y-1">
				<div className="dev3-inline-comment__title text-xs font-semibold text-fg">
					{title ?? t("infoPanel.diffCommentAdd")}
				</div>
				{anchorLabel && <div className="dev3-inline-comment__meta text-micro text-fg-3">{anchorLabel}</div>}
			</div>
			{context}
			<textarea
				value={value}
				onChange={(event) => {
					spent.current = false;
					setValue(event.target.value);
				}}
				onKeyDown={(event) => {
					if (!matchesShortcut(event.nativeEvent, "review-comment-send")) return;
					event.preventDefault();
					sendNow();
				}}
				placeholder={placeholder ?? t("infoPanel.diffCommentPlaceholder")}
				aria-label={placeholder ?? t("infoPanel.diffCommentPlaceholder")}
				rows={3}
				autoFocus
				className="dev3-inline-comment__textarea w-full resize-y rounded-lg border border-edge bg-raised px-3 py-2 text-sm text-fg outline-none transition-colors placeholder:text-fg-muted focus:border-edge-active focus:bg-elevated"
			/>
			<div className="dev3-inline-comment__actions flex items-center justify-end gap-2">
				<button
					type="button"
					onClick={onCancel}
					className="dev3-inline-comment__button dev3-inline-comment__button--secondary inline-flex h-8 items-center justify-center rounded-md border border-edge bg-base px-3 text-xs font-semibold text-fg-2 transition-colors hover:bg-elevated-hover"
				>
					{t("infoPanel.diffCommentCancel")}
				</button>
				<button
					type="button"
					onClick={sendNow}
					disabled={!trimmedValue}
					data-testid="inline-comment-composer-send"
					title={t("infoPanel.diffCommentSubmitSendTooltip", { keys: sendKeys })}
					className="dev3-inline-comment__button dev3-inline-comment__button--secondary inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-edge bg-base px-3 text-xs font-semibold text-fg-2 transition-colors hover:bg-elevated-hover disabled:cursor-not-allowed disabled:text-fg-muted"
				>
					<span aria-hidden="true" className="text-sm-plus leading-none" style={{ fontFamily: ICON }}>{""}</span>
					<span>{t("infoPanel.diffCommentSubmitSend")}</span>
				</button>
				<button
					type="submit"
					disabled={!trimmedValue}
					className="dev3-inline-comment__button dev3-inline-comment__button--primary inline-flex h-8 items-center justify-center rounded-md border border-accent bg-accent-fill px-3 text-xs font-semibold text-white transition-colors hover:bg-accent-fill-hover disabled:cursor-not-allowed disabled:border-edge disabled:bg-base disabled:text-fg-muted"
				>
					{t("infoPanel.diffCommentSubmit")}
				</button>
			</div>
		</form>
	);
}
