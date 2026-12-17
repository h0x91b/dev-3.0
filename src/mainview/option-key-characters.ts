import { isMac } from "./utils/platform";

/**
 * The character a macOS keyboard layout produces for Option+key, or null when
 * the event is not one. See decisions/2026/12/16/option-key-characters-ghostty-web.md
 * for why ghostty-web drops these keys.
 */
export function getOptionCharacter(event: KeyboardEvent, mac: boolean = isMac()): string | null {
	if (!mac || event.type !== "keydown") return null;
	if (!event.altKey || event.ctrlKey || event.metaKey) return null;
	// Named keys ("ArrowLeft", "Backspace", "Dead", "Alt", …) are not one code point.
	if ([...event.key].length !== 1) return null;
	// Option+Space is a no-break space (U+00A0) on macOS layouts. The shell and
	// prompts want a plain space: "| grep" typed on a German layout must not
	// carry an invisible no-break space.
	if (event.code === "Space") return " ";
	return event.key;
}
