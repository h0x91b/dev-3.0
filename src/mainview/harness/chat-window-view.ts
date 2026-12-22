import type { InView } from "./chat-window";

const idsOf = (element: Element): string[] => (element.getAttribute("data-entry-id") ?? "").split(" ").filter(Boolean);

/** The rows of the stored message `id`: the one showing it, or the question card holding it as its answer. */
export function rowsOf(stream: Element, id: string): HTMLElement[] {
	return [...stream.querySelectorAll<HTMLElement>(`[data-entry-id~="${CSS.escape(id)}"]`)];
}

/** Each call of a row's merged step, with the message it is in; empty when an extension's card draws several elements. */
export function callsOf(row: Element): { id: string; element: Element }[] {
	return [...row.querySelectorAll("[data-call-entries]")].flatMap((body) => {
		const ids = (body.getAttribute("data-call-entries") ?? "").split(" ");
		return ids.length === body.children.length ? ids.map((id, index) => ({ id, element: body.children[index] })) : [];
	});
}

/**
 * The messages on screen. A folded step stands for all of its messages, so either end of it may go while one stays;
 * an open one keeps the calls that are in view. Null when nothing is laid out.
 */
export function messagesInView(scroller: HTMLElement, stream: Element): InView | null {
	const view = scroller.getBoundingClientRect();
	if (view.height === 0) return null;
	const rows = [...stream.querySelectorAll<HTMLElement>("[data-entry-id]")];
	if (rows.length === 0) return null;
	const seen = (rect: DOMRect) => rect.height > 0 && rect.bottom > view.top && rect.top < view.bottom;
	const shown = rows.filter((row) => seen(row.getBoundingClientRect()));
	if (shown.length === 0) {
		// Only the running turn, or a page's edge, is on screen.
		const above = rows[rows.length - 1].getBoundingClientRect().top < view.top;
		const id = above ? idsOf(rows[rows.length - 1]).pop() : idsOf(rows[0])[0];
		return id ? { first: id, last: id } : null;
	}
	const inRow = (row: HTMLElement): InView => {
		const ids = idsOf(row);
		if (ids.length === 1) return { first: ids[0], last: ids[0] };
		const calls = callsOf(row).filter((call) => call.id && seen(call.element.getBoundingClientRect()));
		const step = [...row.querySelectorAll("[data-call-entries]")].pop()?.parentElement;
		// A question's card shows its answer, a message of its own: neither goes without the other.
		if (!step) return { first: ids[0], last: ids[ids.length - 1] };
		const { top } = step.getBoundingClientRect();
		const headShown = top - row.getBoundingClientRect().top > 8 && top > view.top;
		return { first: headShown ? ids[0] : (calls[0]?.id ?? ids[ids.length - 1]), last: calls[calls.length - 1]?.id ?? ids[0] };
	};
	return { first: inRow(shown[0]).first, last: inRow(shown[shown.length - 1]).last };
}
