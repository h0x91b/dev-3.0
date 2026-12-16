import { isMac } from "./utils/platform";

/**
 * The character a macOS keyboard layout produces for Option+key (for example
 * Option+Hyphen = "—" on the Birman layout), or null when the event is not one.
 *
 * ghostty-web treats every altKey keydown as a non-printable chord and only
 * hands the character to its WASM KeyEncoder when `event.key` is ASCII. A
 * non-ASCII layout character (U+2014, U+00E5, …) therefore reaches the encoder
 * without `utf8`, encodes to zero bytes — and the event is already prevented —
 * so the terminal types nothing. The layout-derived `event.key` is the
 * character to send; nothing is hardcoded per layout.
 *
 * Only Option alone (plus Shift, which changes the produced character) is a
 * layout character: Ctrl/Cmd combos stay shortcuts, and named keys (arrows,
 * Enter, Backspace, dead keys reporting "Dead") still go to ghostty's encoder.
 */
export function getOptionCharacter(event: KeyboardEvent, mac: boolean = isMac()): string | null {
	if (!mac || event.type !== "keydown") return null;
	if (!event.altKey || event.ctrlKey || event.metaKey) return null;
	// Named keys ("ArrowLeft", "Backspace", "Dead", "Alt", …) are not one code point.
	if ([...event.key].length !== 1) return null;
	return event.key;
}
