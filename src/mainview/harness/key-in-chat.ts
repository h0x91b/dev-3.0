/** Whether a key belongs to this chat: focus is in it, or rests on the page after a click in it. */
export function isKeyInChat(e: KeyboardEvent, view: HTMLElement | null, clickedInside: boolean): boolean {
	const target = e.target as Node | null;
	const onPage = (target === document.body || target === document.documentElement) && clickedInside;
	return !e.defaultPrevented && !!view?.isConnected && (view.contains(target) || onPage);
}
