import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AutoHibernateSuggestion } from "../../shared/auto-hibernate";
import { api } from "../rpc";
import AutoHibernateSuggestions from "../components/AutoHibernateSuggestions";

vi.mock("../rpc", () => ({ api: { request: {
	getAutoHibernateSuggestion: vi.fn(async () => null),
	presentAutoHibernateSuggestion: vi.fn(async () => {}),
	respondAutoHibernateSuggestion: vi.fn(async () => {}),
} } }));
vi.mock("../components/AutoHibernateSuggestionModal", () => ({ default: ({ suggestion, onPresent }: { suggestion: AutoHibernateSuggestion; onPresent(): void }) => {
	useEffect(onPresent, []);
	return <div role="dialog">{suggestion.id}</div>;
} }));

const suggestion: AutoHibernateSuggestion = { id: "offer", tasks: [{ taskId: "task", projectId: "project", title: "Task", projectName: "Project", lastActivityAt: 1, timeoutMinutes: 1440 }], held: false, autoConfirmAt: null };
const push = (value: AutoHibernateSuggestion | null) => act(() => {
	window.dispatchEvent(new CustomEvent("rpc:autoHibernateSuggestionChanged", { detail: { suggestion: value } }));
});
beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
	vi.mocked(api.request.getAutoHibernateSuggestion).mockResolvedValue(null);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

it("replays pending suggestions and acknowledges the visible dialog", async () => {
	vi.mocked(api.request.getAutoHibernateSuggestion).mockResolvedValue(suggestion);
	render(<AutoHibernateSuggestions />);
	expect(await screen.findByRole("dialog")).toHaveTextContent("offer");
	await waitFor(() => expect(api.request.presentAutoHibernateSuggestion).toHaveBeenCalledWith({ id: "offer" }));
	push(null);
	expect(screen.queryByRole("dialog")).toBeNull();
});

it("never starts a countdown in a hidden tab, and displays it when visible", async () => {
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
	render(<AutoHibernateSuggestions />);
	push(suggestion);
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(api.request.presentAutoHibernateSuggestion).not.toHaveBeenCalled();
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
	act(() => { document.dispatchEvent(new Event("visibilitychange")); });
	expect(await screen.findByRole("dialog")).toHaveTextContent("offer");
});

it("waits behind other dialogs and holds an already-running timer when blocked", async () => {
	const { rerender } = render(<AutoHibernateSuggestions blocked />);
	push(suggestion);
	expect(api.request.presentAutoHibernateSuggestion).not.toHaveBeenCalled();
	rerender(<AutoHibernateSuggestions />);
	expect(await screen.findByRole("dialog")).toBeInTheDocument();
	push({ ...suggestion, autoConfirmAt: Date.now() + 1000 });
	rerender(<AutoHibernateSuggestions blocked />);
	await waitFor(() => expect(api.request.respondAutoHibernateSuggestion).toHaveBeenCalledWith({ id: "offer", action: "hold", taskIds: [] }));
});

// The kit's own rule for a closed panel.
const kitStyle = <style>{".popover:not([data-open]) { display: none; }"}</style>;

it("ignores a closed kit popover, and holds the countdown once it opens", async () => {
	render(<>
		{kitStyle}
		<div className="popover" role="dialog">closed panel</div>
		<div className="popover"><div role="alertdialog">nested in a closed panel</div></div>
		<AutoHibernateSuggestions />
	</>);
	push({ ...suggestion, autoConfirmAt: Date.now() + 1000 });
	expect(await screen.findByText("offer")).toBeInTheDocument();
	act(() => { screen.getByText("closed panel").setAttribute("data-open", "true"); });
	await waitFor(() => expect(api.request.respondAutoHibernateSuggestion).toHaveBeenCalledWith({ id: "offer", action: "hold", taskIds: [] }));
	expect(screen.queryByText("offer")).toBeNull();
});

it("never presents a suggestion behind an open kit popover", async () => {
	const panel = document.body.appendChild(document.createElement("div"));
	panel.className = "popover";
	panel.setAttribute("role", "dialog");
	panel.setAttribute("data-open", "");
	try {
		render(<>{kitStyle}<AutoHibernateSuggestions /></>);
		push(suggestion);
		expect(screen.queryByText("offer")).toBeNull();
		expect(api.request.presentAutoHibernateSuggestion).not.toHaveBeenCalled();
		act(() => { panel.removeAttribute("data-open"); });
		expect(await screen.findByText("offer")).toBeInTheDocument();
		expect(api.request.presentAutoHibernateSuggestion).toHaveBeenCalledWith({ id: "offer" });
		// The next one arrives behind a popover that opened while nothing was observed.
		push(null);
		act(() => { panel.setAttribute("data-open", ""); });
		push({ ...suggestion, id: "next" });
		expect(api.request.presentAutoHibernateSuggestion).not.toHaveBeenCalledWith({ id: "next" });
		act(() => { panel.removeAttribute("data-open"); });
		expect(await screen.findByText("next")).toBeInTheDocument();
	} finally {
		panel.remove();
	}
});

it("observes the page only while there is a suggestion", () => {
	const observe = vi.spyOn(MutationObserver.prototype, "observe");
	const onBody = () => observe.mock.calls.filter(([target]) => target === document.body);
	render(<AutoHibernateSuggestions />);
	expect(onBody()).toHaveLength(0);
	push(suggestion);
	push({ ...suggestion, held: true });
	expect(onBody()).toHaveLength(1);
	const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
	push(null);
	expect(disconnect).toHaveBeenCalledOnce();
});

it("falls back to client rects where checkVisibility is missing", async () => {
	const { checkVisibility } = Element.prototype;
	Reflect.deleteProperty(Element.prototype, "checkVisibility");
	const dialog = document.body.appendChild(document.createElement("div"));
	dialog.setAttribute("role", "dialog");
	// happy-dom has no layout, so the rects are stubbed.
	const rects = vi.spyOn(dialog, "getClientRects").mockReturnValue([] as unknown as DOMRectList);
	try {
		expect("checkVisibility" in dialog).toBe(false);
		render(<AutoHibernateSuggestions />);
		push(suggestion);
		expect(await screen.findByText("offer")).toBeInTheDocument();
		push(null);
		rects.mockReturnValue([new DOMRect()] as unknown as DOMRectList);
		push({ ...suggestion, id: "next" });
		expect(screen.queryByText("next")).toBeNull();
	} finally {
		Element.prototype.checkVisibility = checkVisibility;
		dialog.remove();
	}
});

it("ignores a dialog inside a display:none parent", async () => {
	render(<>
		<div style={{ display: "none" }}><div role="alertdialog">setup failed</div></div>
		<AutoHibernateSuggestions />
	</>);
	push(suggestion);
	expect(await screen.findByText("offer")).toBeInTheDocument();
});

it("appears when a tab switch hides a dialog by class and inert alone", async () => {
	const tab = document.body.appendChild(document.createElement("div"));
	tab.innerHTML = '<div role="alertdialog">setup failed</div>';
	try {
		render(<><style>{".hidden { display: none; }"}</style><AutoHibernateSuggestions /></>);
		push(suggestion);
		expect(screen.queryByText("offer")).toBeNull();
		act(() => { tab.className = "hidden"; tab.setAttribute("inert", ""); });
		expect(await screen.findByText("offer")).toBeInTheDocument();
	} finally {
		tab.remove();
	}
});

// The observer reports in a microtask; a release is handled in the next task, on fake timers.
const step = (run: () => void) => act(async () => { run(); });
const nextTask = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

it("waits for the whole click that closed a popover before appearing", async () => {
	vi.useFakeTimers();
	render(<>
		{kitStyle}
		<div className="popover" role="dialog" data-open="true">panel</div>
		<button>Tools</button>
		<textarea />
		<AutoHibernateSuggestions />
	</>);
	push(suggestion);
	screen.getByRole("button").focus();
	const panel = screen.getByText("panel");
	const composer = screen.getByRole("textbox");
	// As the kit does: it closes from a capture listener on the document.
	document.addEventListener("pointerdown", () => panel.removeAttribute("data-open"), { capture: true, once: true });
	await step(() => { fireEvent.pointerDown(composer); });
	expect(screen.queryByText("offer")).toBeNull();
	await step(() => { fireEvent.mouseDown(composer); composer.focus(); });
	await nextTask(); // the button is still held
	expect(screen.queryByText("offer")).toBeNull();
	await step(() => { fireEvent.pointerUp(composer); composer.after(document.createElement("span")); });
	expect(screen.queryByText("offer")).toBeNull();
	await step(() => { fireEvent.mouseUp(composer); fireEvent.click(composer); });
	expect(screen.queryByText("offer")).toBeNull();
	expect(api.request.presentAutoHibernateSuggestion).not.toHaveBeenCalled();
	await nextTask();
	expect(screen.getByText("offer")).toBeInTheDocument();
	expect(api.request.presentAutoHibernateSuggestion).toHaveBeenCalledWith({ id: "offer" });
});

it.each([
	["pointerup", () => fireEvent.pointerUp(document.body)],
	["pointercancel", () => fireEvent.pointerCancel(document.body)],
	["contextmenu", () => fireEvent.contextMenu(document.body)],
	["window blur", () => fireEvent.blur(window)],
])("keeps a suggestion that arrives during a press until %s", async (_, release) => {
	vi.useFakeTimers();
	render(<AutoHibernateSuggestions />);
	fireEvent.pointerDown(document.body);
	push(suggestion);
	await nextTask();
	expect(screen.queryByText("offer")).toBeNull();
	release();
	await nextTask();
	expect(screen.getByText("offer")).toBeInTheDocument();
});

it("does not wait for a right-button press", () => {
	render(<AutoHibernateSuggestions />);
	fireEvent.pointerDown(document.body, { button: 2 });
	push(suggestion);
	expect(screen.getByText("offer")).toBeInTheDocument();
});

it("keeps a visible suggestion mounted through a press on it", async () => {
	vi.useFakeTimers();
	render(<AutoHibernateSuggestions />);
	push(suggestion);
	const dialog = screen.getByText("offer");
	await step(() => { fireEvent.pointerDown(dialog); dialog.after(document.createElement("span")); });
	expect(screen.getByText("offer")).toBe(dialog);
	fireEvent.pointerUp(dialog);
	await nextTask();
	expect(screen.getByText("offer")).toBe(dialog);
	expect(api.request.presentAutoHibernateSuggestion).toHaveBeenCalledTimes(1);
});

it("does not resurrect a resolved suggestion from a stale reconnect read", async () => {
	let resolve!: (value: AutoHibernateSuggestion | null) => void;
	vi.mocked(api.request.getAutoHibernateSuggestion).mockReturnValue(new Promise(done => { resolve = done; }));
	render(<AutoHibernateSuggestions />);
	push(suggestion);
	push(null);
	await act(async () => { resolve(suggestion); });
	expect(screen.queryByRole("dialog")).toBeNull();
});


it("does not let a background client cancel another client's countdown", () => {
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
	render(<AutoHibernateSuggestions />);
	push({ ...suggestion, autoConfirmAt: Date.now() + 1000 });
	expect(api.request.respondAutoHibernateSuggestion).not.toHaveBeenCalled();
});
