import { getShiftKeySequence } from "./shift-key-sequences";
import { getWordDeleteSequence } from "./word-delete-keys";
import { getOptionCharacter } from "./option-key-characters";

/**
 * The sequence to send instead of ghostty-web's own encoding, or null to let it encode.
 * Word delete is tmux-only: a native Windows PTY (ConPTY) already reads ^H as Ctrl+Backspace.
 * An Option+key layout character is sent as-is before the Shift/Ctrl overrides run.
 */
export function getTerminalKeyOverride(event: KeyboardEvent, tmuxStream: boolean, mac?: boolean): string | null {
	return getOptionCharacter(event, mac) ?? getShiftKeySequence(event) ?? (tmuxStream ? getWordDeleteSequence(event, mac) : null);
}
