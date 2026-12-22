import { type RefObject, useEffect } from "react";
import { isTouchPrimary } from "../utils/platform";

/** Where an editor was left: its text, selection and scroll. */
export interface PasteEditState {
	text: string;
	start: number;
	end: number;
	scrollTop: number;
}

interface PastedTextAreaProps {
	area: RefObject<HTMLTextAreaElement | null>;
	composing: RefObject<boolean>;
	label: string;
	/** The paste itself, or the unsaved edit an editor reopens with (`resume`). */
	text: string;
	resume: PasteEditState | null;
	readOnly: boolean;
	onInput: () => void;
}

/**
 * A pasted text, whole and plain: editable in a draft, read-only once sent. A field either way, so the caret, the
 * selection and Select all stay inside it, and nothing the paste holds is ever parsed as markup. Uncontrolled: the
 * browser keeps undo, and a megabyte is not rendered again per key. No ligatures: the text shows as it is, and WebKit
 * types into a large one six times faster.
 */
export function PastedTextArea({ area, composing, label, text, resume, readOnly, onInput }: PastedTextAreaProps) {
	useEffect(() => {
		const field = area.current;
		if (!field) return;
		field.setSelectionRange(resume?.start ?? 0, resume?.end ?? 0);
		// On touch, focus would raise the keyboard over half of what the user came to read.
		if (!readOnly && !isTouchPrimary()) field.focus({ preventScroll: true });
		field.scrollTop = resume?.scrollTop ?? 0;
	}, []);
	return (
		<textarea
			ref={area}
			defaultValue={resume?.text ?? text}
			readOnly={readOnly}
			aria-label={label}
			onInput={onInput}
			onCompositionStart={() => {
				composing.current = true;
			}}
			onCompositionEnd={() => {
				composing.current = false;
			}}
			spellCheck={false}
			autoCorrect="off"
			autoCapitalize="off"
			autoComplete="off"
			dir="auto"
			className="!max-h-none min-h-0 w-full flex-1 !resize-none overflow-auto overscroll-contain !rounded-none !border-0 !bg-base px-4 py-3 font-mono text-sm-plus leading-relaxed text-fg !shadow-none !outline-none [font-variant-ligatures:none] [tab-size:4] focus-visible:!shadow-[inset_0_0_0_2px_rgb(var(--accent))] sm:px-6"
			data-testid="harness-attachment-preview-text"
		/>
	);
}
