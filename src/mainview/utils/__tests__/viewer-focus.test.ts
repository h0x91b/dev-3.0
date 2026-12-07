import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { restoreFocusAfterViewer } from "../viewer-focus";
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

	it.each([
		['role="dialog"', { role: "dialog" }],
		['aria-modal="true"', { "aria-modal": "true" }],
	])("leaves focus alone when it is inside an open dialog (%s)", (_label, attrs) => {
		const dialog = document.createElement("div");
		for (const [name, value] of Object.entries(attrs)) dialog.setAttribute(name, value);
		const chip = document.createElement("button");
		dialog.appendChild(chip);
		document.body.appendChild(dialog);
		chip.focus();
		const onRequest = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus("t1", onRequest);
		const fallback = vi.fn();
		restoreFocusAfterViewer(() => ({ screen: "task", projectId: "p1", taskId: "t1" }), "t1", fallback);
		restoreFocusAfterViewer(() => ({ screen: "dashboard" }), "t1", fallback);
		unsubscribe();
		expect(onRequest).not.toHaveBeenCalled();
		expect(fallback).not.toHaveBeenCalled();
	});

	it("still requests terminal focus when focus sits on a plain page element", () => {
		const card = document.createElement("button");
		document.body.appendChild(card);
		card.focus();
		const onRequest = vi.fn();
		const unsubscribe = subscribeTaskTerminalFocus("t1", onRequest);
		restoreFocusAfterViewer(() => ({ screen: "task", projectId: "p1", taskId: "t1" }), "t1");
		unsubscribe();
		expect(onRequest).toHaveBeenCalledWith({ currentPane: true });
	});
});
