import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENTRY_GESTURE_MS, ENTRY_TTL_MS, _noteGestureForTests, _resetComposerEntryForTests, requestComposerEntry, useComposerEntryFocus } from "../composer-entry-focus";

const touch = vi.hoisted(() => ({ primary: false }));
vi.mock("../../utils/platform", async (importOriginal) => ({ ...(await importOriginal<object>()), isTouchPrimary: () => touch.primary }));

function Chat({ id = "t1", ready, disabled = false, question = false, shown }: { id?: string; ready: boolean; disabled?: boolean; question?: boolean; shown?: boolean }) {
	const input = useRef<HTMLTextAreaElement>(null);
	useComposerEntryFocus(id, input, ready, shown);
	return (
		<div data-task-workspace="t1">
			<p data-testid="transcript">An earlier reply</p>
			{question && <div data-decision-panel="question:1"><div tabIndex={-1}>Which database?</div></div>}
			<textarea aria-label="Message" defaultValue="half-written draft" ref={input} disabled={disabled} />
		</div>
	);
}

const box = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;

function Page({ chat }: { chat: React.ReactNode }) {
	return (
		<>
			<button type="button">Sidebar task</button>
			<input aria-label="Search tasks" />
			<div role="tablist"><button type="button" role="tab" aria-selected>Chat 2</button></div>
			{chat}
		</>
	);
}

/** The chat opened in the same moment as the user's click or key, as a board, sidebar or tab click does. */
function enter(chat: React.ReactNode) {
	_noteGestureForTests();
	return render(<Page chat={chat} />);
}

beforeEach(() => {
	_resetComposerEntryForTests();
	touch.primary = false;
	document.getSelection()?.removeAllRanges();
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("composer focus on entering a dev3 chat", () => {
	it("focuses the composer once the conversation is ready, keeping the draft and its caret", () => {
		const view = enter(<Chat ready={false} />);
		expect(document.activeElement).toBe(document.body);
		box().setSelectionRange(5, 10);
		view.rerender(<Page chat={<Chat ready />} />);
		expect(box()).toHaveFocus();
		expect(box().value).toBe("half-written draft");
		expect([box().selectionStart, box().selectionEnd]).toEqual([5, 10]);
	});

	it("puts the caret after a draft read back into a fresh box, so typing continues it", () => {
		enter(<Chat ready />);
		expect(box()).toHaveFocus();
		expect([box().selectionStart, box().selectionEnd]).toEqual([18, 18]);
	});

	it("takes the keyboard from the sidebar row that opened the task, since that row has no typing of its own", () => {
		const view = render(<Page chat={null} />);
		screen.getByRole("button", { name: "Sidebar task" }).focus();
		_noteGestureForTests();
		view.rerender(<Page chat={<Chat ready />} />);
		expect(box()).toHaveFocus();
	});

	it("opens a chat from a key pressed in another task's chat, as the task switcher does", () => {
		const other = document.body.appendChild(document.createElement("div"));
		other.setAttribute("data-task-workspace", "t0");
		_noteGestureForTests(performance.now(), other.appendChild(document.createElement("textarea")));
		render(<Page chat={<Chat ready />} />);
		expect(box()).toHaveFocus();
		other.remove();
	});

	it("is no entry when the last press was inside this same task's chat, even if the chat remounts at once", () => {
		const view = render(<Page chat={<Chat ready={false} />} />);
		_noteGestureForTests(performance.now(), screen.getByTestId("transcript"));
		view.unmount();
		render(<Page chat={<Chat ready />} />);
		expect(document.activeElement).toBe(document.body);
	});

	it("never moves focus for a chat that appears without the user opening it", () => {
		_noteGestureForTests(performance.now() - ENTRY_GESTURE_MS - 50);
		render(<Page chat={<Chat ready />} />);
		expect(document.activeElement).toBe(document.body);
	});

	it("focuses once per entry: a reload of the conversation, a stream or a later render never takes it back", () => {
		const view = enter(<Chat ready />);
		expect(box()).toHaveFocus();
		fireEvent.pointerDown(screen.getByTestId("transcript"));
		box().blur();
		for (const ready of [false, true, true]) view.rerender(<Page chat={<Chat ready={ready} />} />);
		expect(document.activeElement).toBe(document.body);
	});

	it("gives the entry up when the user clicks anywhere before the conversation is ready", () => {
		const view = enter(<Chat ready={false} />);
		fireEvent.pointerDown(screen.getByTestId("transcript"));
		view.rerender(<Page chat={<Chat ready />} />);
		expect(document.activeElement).toBe(document.body);
	});

	it("gives the entry up when focus moves to another control before the conversation is ready", () => {
		const view = enter(<Chat ready={false} />);
		const other = screen.getByRole("button", { name: "Sidebar task" });
		other.focus();
		other.blur();
		view.rerender(<Page chat={<Chat ready />} />);
		expect(document.activeElement).toBe(document.body);
	});

	it("leaves keyboard focus on a chat tab chosen with the arrow keys", () => {
		const view = render(<Page chat={null} />);
		screen.getByRole("tab").focus();
		_noteGestureForTests();
		view.rerender(<Page chat={<Chat ready />} />);
		expect(screen.getByRole("tab")).toHaveFocus();
	});

	it("leaves the keyboard in a search field the user is typing in", () => {
		const view = render(<Page chat={null} />);
		screen.getByRole("textbox", { name: "Search tasks" }).focus();
		_noteGestureForTests();
		view.rerender(<Page chat={<Chat ready />} />);
		expect(screen.getByRole("textbox", { name: "Search tasks" })).toHaveFocus();
	});

	it("does not focus behind an open dialog or menu, and not after it closes either", () => {
		const view = enter(<Chat ready={false} />);
		const dialog = document.createElement("div");
		dialog.setAttribute("aria-modal", "true");
		document.body.append(dialog);
		view.rerender(<Page chat={<Chat ready />} />);
		expect(box()).not.toHaveFocus();
		dialog.remove();
		view.rerender(<Page chat={<Chat ready />} />);
		expect(box()).not.toHaveFocus();

		cleanup();
		const menu = document.createElement("div");
		menu.setAttribute("role", "menu");
		document.body.append(menu);
		enter(<Chat id="t2" ready />);
		expect(box()).not.toHaveFocus();
		menu.remove();
	});

	it("counts a chat kept mounted out of sight as entered when it is shown again, under the same rules", () => {
		const page = (shown: boolean) => <Page chat={<Chat ready shown={shown} />} />;
		_noteGestureForTests();
		const view = render(page(false));
		expect(document.activeElement).toBe(document.body);
		_noteGestureForTests();
		view.rerender(page(true));
		expect(box()).toHaveFocus();
		box().blur();
		view.rerender(page(true));
		expect(document.activeElement).toBe(document.body);

		view.rerender(page(false));
		const dialog = document.createElement("div");
		dialog.setAttribute("aria-modal", "true");
		document.body.append(dialog);
		_noteGestureForTests();
		view.rerender(page(true));
		expect(document.activeElement).toBe(document.body);
		dialog.remove();

		view.rerender(page(false));
		_noteGestureForTests(performance.now() - ENTRY_GESTURE_MS - 50);
		view.rerender(page(true));
		expect(document.activeElement).toBe(document.body);
	});

	it("leaves a waiting question to the user instead of typing beside it", () => {
		enter(<Chat ready question />);
		expect(document.activeElement).toBe(document.body);
	});

	it("never focuses on a touch-first device, where it would pop the on-screen keyboard", () => {
		touch.primary = true;
		enter(<Chat ready />);
		expect(document.activeElement).toBe(document.body);
	});

	it("keeps a text selection the user is making elsewhere", () => {
		const view = enter(<Chat ready={false} />);
		const range = document.createRange();
		range.selectNodeContents(screen.getByTestId("transcript"));
		document.getSelection()?.addRange(range);
		view.rerender(<Page chat={<Chat ready />} />);
		expect(box()).not.toHaveFocus();
	});

	it("waits for a disabled box, then drops the entry after its time is up", () => {
		vi.useFakeTimers();
		const view = enter(<Chat ready disabled />);
		expect(box()).not.toHaveFocus();
		view.rerender(<Page chat={<Chat ready disabled={false} />} />);
		act(() => vi.advanceTimersByTime(200));
		expect(box()).toHaveFocus();

		cleanup();
		const late = enter(<Chat id="t2" ready disabled />);
		act(() => vi.advanceTimersByTime(ENTRY_TTL_MS + 200));
		late.rerender(<Page chat={<Chat id="t2" ready disabled={false} />} />);
		act(() => vi.advanceTimersByTime(200));
		expect(box()).not.toHaveFocus();
	});

	it("focuses a launched chat that appears after the click window, once, when its launch asked for it", () => {
		_noteGestureForTests(performance.now() - ENTRY_GESTURE_MS - 50);
		requestComposerEntry("t1::chat-a");
		const view = render(<Page chat={<Chat id="t1::chat-a" ready />} />);
		expect(box()).toHaveFocus();
		view.unmount();
		render(<Page chat={<Chat id="t1::chat-a" ready />} />);
		expect(document.activeElement).toBe(document.body);
	});

	it("counts only the user's own input as opening a chat, never a script's synthetic event", () => {
		_noteGestureForTests(performance.now() - ENTRY_GESTURE_MS - 50);
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
		render(<Page chat={<Chat ready />} />);
		expect(document.activeElement).toBe(document.body);
	});
});
