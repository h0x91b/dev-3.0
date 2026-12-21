/**
 * Files dropped outside the conversation while a dev3 chat is on screen: the task header, the sidebars, the
 * dock. They go to the chat's composer, which attaches them or says why not, instead of vanishing or letting
 * the browser open the file. A drop on an overlay is only stopped: the chat behind it is not what was aimed at.
 * A drop on the side panels' drawer, which covers part of the chat, is not attached either: the composer says
 * where to drop instead.
 */
import { filesOf, hasFiles } from "./composer-images";

/** Where a stray drop landed: on the chat screen itself, or on the drawer that covers part of it. */
export type StrayDropPlace = "screen" | "drawer";
type Sink = (files: File[], place: StrayDropPlace) => void;

interface FileDrag {
	type: string;
	target: EventTarget | null;
	dataTransfer: DataTransfer | null;
	defaultPrevented: boolean;
	preventDefault(): void;
}

const sinks: Sink[] = [];

/**
 * Dialogs, their backdrops, lightboxes and menus. Not every backdrop carries a dialog role, but every such
 * overlay is fixed-positioned, while the chat screen's header, sidebars and dock are laid out in the page.
 */
function onOverlay(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;
	if (target.closest('[role="dialog"], [role="alertdialog"], [aria-modal]')) return true;
	for (let node: Element | null = target; node && node !== document.body; node = node.parentElement) {
		if (getComputedStyle(node).position === "fixed") return true;
	}
	return false;
}

/** Stops a file drag from opening the file and hands its drop to the chat on screen, if there is one. */
export function catchStrayFileDrag(e: FileDrag): void {
	if (!hasFiles(e.dataTransfer)) return;
	e.preventDefault();
	const sink = onOverlay(e.target) ? undefined : sinks[sinks.length - 1];
	const place: StrayDropPlace = e.target instanceof Element && e.target.closest("[data-drawer]") ? "drawer" : "screen";
	if (e.type === "drop") sink?.(filesOf(e.dataTransfer?.files), place);
	else if (e.dataTransfer) e.dataTransfer.dropEffect = sink && place === "screen" ? "copy" : "none";
}

// Bubble phase: a target that takes files itself (a composer, a terminal, a dialog's own drop zone) prevents first.
const onWindow = (e: DragEvent) => {
	if (!e.defaultPrevented) catchStrayFileDrag(e);
};

/** The chat on screen takes stray drops until the returned function is called; the last one registered wins. */
export function registerStrayDrop(sink: Sink): () => void {
	if (sinks.length === 0) {
		window.addEventListener("dragover", onWindow);
		window.addEventListener("drop", onWindow);
	}
	sinks.push(sink);
	return () => {
		const at = sinks.lastIndexOf(sink);
		if (at >= 0) sinks.splice(at, 1);
		if (sinks.length > 0) return;
		window.removeEventListener("dragover", onWindow);
		window.removeEventListener("drop", onWindow);
	};
}
