export interface OverlayOptions {
	gap?: number;
	matchWidth?: boolean;
}

export interface PopoverHandle {
	open(): void;
	close(): void;
	toggle(): void;
	readonly isOpen: boolean;
}

export interface OverlayKit {
	openOverlay(panel: HTMLElement, anchor: HTMLElement, options?: OverlayOptions): void;
	closeOverlay(panel: HTMLElement): void;
	/** Re-places open overlays on the next frame, after something moved their anchors. */
	scheduleReposition(): void;
	/** Closes every open popover menu, without moving focus. */
	closeAllPopovers(): void;
	bindPopover(trigger: HTMLElement, panel: HTMLElement, signal?: AbortSignal): void;
	initializePopovers(root: ParentNode): void;
	popoverHandle(panel: HTMLElement | null, anchor?: HTMLElement): PopoverHandle;
}

export function createOverlayKit(win: Window & typeof globalThis): OverlayKit;
