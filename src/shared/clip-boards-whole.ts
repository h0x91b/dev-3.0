const BOARD_OPEN_TAG = "\n<dev3-board ";
const BOARD_CLOSE_TAG = "\n</dev3-board>";

/**
 * A prompt clipped for a push, whole `<dev3-board>` blocks kept: a board cut in half
 * loses its closing tag and shows as raw XML. A board is bounded by its own row cap,
 * so only the text around boards counts against `max`.
 */
export function clipBoardsWhole(text: string, max: number): string {
	if (text.length <= max) return text;
	const padded = `\n${text}`;
	const boards: [number, number][] = [];
	for (let start = padded.indexOf(BOARD_OPEN_TAG); start >= 0; start = padded.indexOf(BOARD_OPEN_TAG, start + 1)) {
		const close = padded.indexOf(BOARD_CLOSE_TAG, start);
		if (close < 0) break;
		const end = close + BOARD_CLOSE_TAG.length;
		if (end < padded.length && padded[end] !== "\n") continue;
		boards.push([start, end]);
		start = end - 1;
	}
	if (boards.length === 0) return text.length > max ? `${text.slice(0, max - 1)}…` : text;
	let out = "";
	let budget = max + 1; // the leading pad
	let cursor = 0;
	for (const [start, end] of [...boards, [padded.length, padded.length] as [number, number]]) {
		const plain = padded.slice(cursor, start);
		if (budget > 0) {
			if (plain.length <= budget) {
				out += plain;
				budget -= plain.length;
			} else {
				out += `${plain.slice(0, budget - 1)}…`;
				budget = 0;
			}
		}
		out += padded.slice(start, end);
		cursor = end;
	}
	return out.slice(1);
}
