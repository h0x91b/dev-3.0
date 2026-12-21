function introduces(block: Element) {
	return block.matches("p") && /[:：]\s*$/.test(block.textContent ?? "");
}

/**
 * Pair only explicit introductions with their list or code. Keep Streamdown's elements in place so
 * selection, keyboard navigation and narrow screens keep the original reading order.
 */
export function placeReplyBlocks(root: Element) {
	// Streaming wraps each block (even blank lines) in a display:contents div. Its children are the grid items.
	const blocks = Array.from(root.children).flatMap((block) =>
		block.matches("div[dir]:not([class])") ? Array.from(block.children) : [block]) as HTMLElement[];
	const cells = new Map<number, [string, number]>();
	let row = 1;
	for (let i = 0; i < blocks.length; row++) {
		const [first, second, third, fourth] = blocks.slice(i, i + 4);
		if (first.matches("p") && second?.matches("p") && third && introduces(third) && fourth?.matches("ul, ol")) {
			cells.set(i, ["main", row]);
			cells.set(i + 1, ["main", row + 1]);
			cells.set(i + 2, ["list-heading", row]);
			cells.set(i + 3, ["list", row + 1]);
			row++;
			i += 4;
		} else if (introduces(first) && second?.matches(".dev3-reply-code:not(.dev3-chart)")) {
			const note = third?.matches("p") && !introduces(third);
			cells.set(i, ["code-heading", row]);
			cells.set(i + 1, [note ? "code-with-note" : "code", row]);
			if (note) cells.set(i + 2, ["note", ++row]);
			i += note ? 3 : 2;
		} else {
			i++;
		}
	}
	blocks.forEach((block, i) => {
		const cell = cells.get(i);
		// A fence beside the opening paragraph shares the row's existing timeline marker.
		block.toggleAttribute("data-reply-first", cell?.[1] === 1 && block.classList.contains("dev3-reply-code"));
		if (cell) {
			const [role, line] = cell;
			if (block.dataset.replyCell !== role) block.dataset.replyCell = role;
			if (block.style.getPropertyValue("--reply-row") !== String(line)) block.style.setProperty("--reply-row", String(line));
		} else if (block.dataset.replyCell) {
			delete block.dataset.replyCell;
			block.style.removeProperty("--reply-row");
		}
	});
}
