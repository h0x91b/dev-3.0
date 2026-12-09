import { StrictMode } from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { NoteItem } from "../NoteItem";
import { I18nProvider } from "../../i18n";
import type { TaskNote } from "../../../shared/types";

function userNote(content = "", id = "n1"): TaskNote {
	return { id, content, source: "user", createdAt: "2025-06-15T10:00:00Z", updatedAt: "2025-06-15T10:00:00Z" };
}

function renderItem(note: TaskNote, opts?: { strict?: boolean }) {
	const onDelete = vi.fn();
	const onSave = vi.fn();
	const tree = (n: TaskNote) => (
		<I18nProvider>
			<NoteItem note={n} onSave={onSave} onDelete={onDelete} />
		</I18nProvider>
	);
	const wrap = (n: TaskNote) => (opts?.strict ? <StrictMode>{tree(n)}</StrictMode> : tree(n));
	const utils = render(wrap(note));
	return { ...utils, onDelete, onSave, rerenderWith: (n: TaskNote) => utils.rerender(wrap(n)) };
}

function field() {
	return screen.getByRole("textbox") as HTMLTextAreaElement;
}

/** Moves focus out of the note, the way a click elsewhere does. */
function clickAway() {
	act(() => {
		field().blur();
	});
}

describe("NoteItem — abandoned blank notes", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("deletes a fresh blank note once its editor loses focus", () => {
		const { onDelete } = renderItem(userNote(""));
		expect(document.activeElement).toBe(field());
		clickAway();
		expect(onDelete).toHaveBeenCalledTimes(1);
	});

	it("treats a whitespace-only note as blank", () => {
		const { onDelete } = renderItem(userNote(""));
		fireEvent.change(field(), { target: { value: "  \n " } });
		clickAway();
		expect(onDelete).toHaveBeenCalledTimes(1);
	});

	it("keeps a note the user typed into", () => {
		const { onDelete } = renderItem(userNote(""));
		fireEvent.change(field(), { target: { value: "remember the lock" } });
		clickAway();
		expect(onDelete).not.toHaveBeenCalled();
	});

	it("keeps the note when only the window lost focus", () => {
		const { onDelete } = renderItem(userNote(""));
		// The field stays document.activeElement while the app is in the background.
		fireEvent.blur(field());
		expect(onDelete).not.toHaveBeenCalled();
	});

	it("deletes a blank note on Escape", () => {
		const { onDelete } = renderItem(userNote(""));
		fireEvent.keyDown(field(), { key: "Escape" });
		expect(onDelete).toHaveBeenCalledTimes(1);
	});

	it("deletes a blank note whose surface closes while it is being edited", () => {
		const { onDelete, unmount } = renderItem(userNote(""));
		unmount();
		expect(onDelete).toHaveBeenCalledTimes(1);
	});

	it("leaves alone a blank note nobody was editing when it unmounts", () => {
		// Not "" so it does not autofocus: a copy shown on another surface.
		const { onDelete, unmount } = renderItem(userNote(" "));
		expect(document.activeElement).not.toBe(field());
		unmount();
		expect(onDelete).not.toHaveBeenCalled();
	});

	it("does not delete on StrictMode's simulated unmount", () => {
		const { onDelete } = renderItem(userNote(""), { strict: true });
		expect(onDelete).not.toHaveBeenCalled();
	});

	it("asks for the delete at most once", () => {
		const { onDelete, unmount } = renderItem(userNote(""));
		clickAway();
		unmount();
		expect(onDelete).toHaveBeenCalledTimes(1);
	});

	it("shows saved content in a copy of the note that is not being edited", () => {
		const { rerenderWith, onDelete } = renderItem(userNote(""));
		clickAway();
		onDelete.mockClear();
		rerenderWith(userNote("typed in the overlay"));
		expect(field().value).toBe("typed in the overlay");
		act(() => field().focus());
		clickAway();
		expect(onDelete).not.toHaveBeenCalled();
	});
});
