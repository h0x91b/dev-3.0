import { type RefObject, useEffect } from "react";

/** What a Mac keypad Enter types: U+0003 (NSEnterCharacter), where the main Return types a carriage return. */
const KEYPAD_ENTER_TEXT = "\u0003";

/**
 * macOS binds Return with any modifier to a line break, but has no binding for Shift+keypad Enter, so WKWebView types
 * its raw character instead. Swap that one keystroke for the line break Return makes: same selection, caret and undo.
 * A paste or drop has another inputType, so its text is never touched. See `mac-keypad-enter-types-etx`.
 */
function onBeforeInput(e: InputEvent): void {
	if (e.inputType !== "insertText" || e.data !== KEYPAD_ENTER_TEXT || e.isComposing) return;
	e.preventDefault();
	document.execCommand("insertLineBreak");
}

/** Native listener: React's onBeforeInput is a polyfill over keypress and textInput, without the inputType. */
export function useKeypadLineBreak(ref: RefObject<HTMLTextAreaElement | null>): void {
	useEffect(() => {
		const field = ref.current;
		if (!field) return;
		field.addEventListener("beforeinput", onBeforeInput);
		return () => field.removeEventListener("beforeinput", onBeforeInput);
	}, [ref]);
}
