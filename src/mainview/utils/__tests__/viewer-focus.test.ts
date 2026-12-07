import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isModalOpen, restoreFocusAfterViewer } from "../viewer-focus";
import { subscribeTaskTerminalFocus } from "../../terminal-focus-request";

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
		const fallback = vi.fn();
		restoreFocusAfterViewer(() => ({ screen: "task", projectId: "p1", taskId: "t1" }), "t1", fallback);
		unsubscribe();
		expect(onRequest).toHaveBeenCalledTimes(1);
		expect(onRequest).toHaveBeenCalledWith({ currentPane: true });
		expect(fallback).not.toHaveBeenCalled();
	});

	it("requests nothing and skips the fallback while a non-viewer aria-modal is mounted", () => {
		const modal = document.createElement("div");
		modal.setAttribute("aria-modal", "true");
		document.body.appendChild(modal);
		const onRequest = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus("t1", onRequest);
		const fallback = vi.fn();
		restoreFocusAfterViewer(() => ({ screen: "task", projectId: "p1", taskId: "t1" }), "t1", fallback);
		restoreFocusAfterViewer(() => ({ screen: "dashboard" }), "t1", fallback);
		unsubscribe();
		expect(onRequest).not.toHaveBeenCalled();
		expect(fallback).not.toHaveBeenCalled();
	});

	it("still requests focus while only the closing viewer's own aria-modal is mounted", () => {
		const viewer = document.createElement("div");
		viewer.setAttribute("aria-modal", "true");
		viewer.setAttribute("data-viewer", "");
		document.body.appendChild(viewer);
		const onRequest = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus("t1", onRequest);
		restoreFocusAfterViewer(() => ({ screen: "task", projectId: "p1", taskId: "t1" }), "t1");
		unsubscribe();
		expect(onRequest).toHaveBeenCalledWith({ currentPane: true });
	});

	it("runs the fallback and requests nothing on another route", () => {
		const onRequest = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus("t1", onRequest);
		const fallback = vi.fn();
		restoreFocusAfterViewer(() => ({ screen: "task", projectId: "p1", taskId: "t2" }), "t1", fallback);
		restoreFocusAfterViewer(() => ({ screen: "dashboard" }), "t1", fallback);
		unsubscribe();
		expect(onRequest).not.toHaveBeenCalled();
		expect(fallback).toHaveBeenCalledTimes(2);
	});
});

describe("isModalOpen", () => {
	afterEach(() => { document.body.innerHTML = ""; });

	it("is true only while an aria-modal element other than a viewer is mounted", () => {
		expect(isModalOpen()).toBe(false);
		const modal = document.createElement("div");
		modal.setAttribute("aria-modal", "true");
		document.body.appendChild(modal);
		expect(isModalOpen()).toBe(true);
		modal.remove();
		expect(isModalOpen()).toBe(false);
	});

	it("ignores a viewer's own modal root", () => {
		const viewer = document.createElement("div");
		viewer.setAttribute("aria-modal", "true");
		viewer.setAttribute("data-viewer", "");
		document.body.appendChild(viewer);
		expect(isModalOpen()).toBe(false);
	});
});
