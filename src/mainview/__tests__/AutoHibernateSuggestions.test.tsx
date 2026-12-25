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

const nextTask = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
// happy-dom defaults isPrimary to false; a real first finger or mouse is primary.
const press = (target: Element, init?: PointerEventInit) => fireEvent.pointerDown(target, { isPrimary: true, ...init });
const lift = (target: Element, init?: PointerEventInit) => fireEvent.pointerUp(target, { isPrimary: true, ...init });

it.each([
	["pointerup", () => lift(document.body)],
	["window blur", () => fireEvent.blur(window)],
	["a move with the button already up", () => fireEvent.pointerMove(document.body, { pointerType: "mouse", buttons: 0 })],
])("keeps a suggestion that arrives during a press until %s", async (_, release) => {
	vi.useFakeTimers();
	render(<AutoHibernateSuggestions />);
	press(document.body);
	push(suggestion);
	fireEvent.pointerMove(document.body, { pointerType: "mouse", buttons: 1 });
	await nextTask();
	expect(screen.queryByText("offer")).toBeNull();
	release();
	await nextTask();
	expect(screen.getByText("offer")).toBeInTheDocument();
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
