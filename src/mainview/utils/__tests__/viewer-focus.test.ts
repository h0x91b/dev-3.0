import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { restoreFocusAfterViewer } from "../viewer-focus";
import { subscribeTaskTerminalFocus } from "../../terminal-focus-request";

const onTask = () => ({ screen: "task" as const, projectId: "p1", taskId: "t1" });

function mountModal(viewer?: string): void {
	const modal = document.createElement("div");
	modal.setAttribute("aria-modal", "true");
	if (viewer) modal.setAttribute("data-viewer", viewer);
	document.body.appendChild(modal);
}

describe("restoreFocusAfterViewer", () => {
	beforeEach(() => {
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		document.body.innerHTML = "";
	});

	it("asks the task terminal for focus when its workspace is on screen", () => {
		const onRequest = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus("t1", onRequest);
		restoreFocusAfterViewer(onTask, "t1", "image");
		unsubscribe();
		expect(onRequest).toHaveBeenCalledTimes(1);
		expect(onRequest).toHaveBeenCalledWith({ currentPane: true });
	});

	it("requests nothing while a non-viewer aria-modal is mounted", () => {
		mountModal();
		const onRequest = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus("t1", onRequest);
		restoreFocusAfterViewer(onTask, "t1", "image");
		unsubscribe();
		expect(onRequest).not.toHaveBeenCalled();
	});
});
