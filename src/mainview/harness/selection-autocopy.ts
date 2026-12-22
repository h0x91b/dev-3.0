/**
 * Whether a finished selection of dev3 conversation text goes on the clipboard by itself, as
 * plain text. `GlobalSettings.harnessAutoCopySelection`, absent = on; App feeds it in from the
 * settings it already holds, so the chat reads it without a request per selection.
 */
let enabled = true;

export function setChatAutoCopy(next: boolean): void {
	enabled = next;
}

export function chatAutoCopyEnabled(): boolean {
	return enabled;
}
