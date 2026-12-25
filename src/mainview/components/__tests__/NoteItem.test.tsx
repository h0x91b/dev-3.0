import { StrictMode } from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { NoteItem } from "../NoteItem";
import { I18nProvider } from "../../i18n";
import type { TaskNote } from "../../../shared/types";

const paste = vi.hoisted(() => ({ inFlight: false }));
vi.mock("../../hooks/useClipboardPaste", () => ({
	useClipboardPaste: () => ({ handlePaste: () => {}, isPasting: paste.inFlight, pasteKind: "image" }),
}));

const upload = vi.hoisted(() => ({ resolve: null as ((path: string) => void) | null }));
vi.mock("../../utils/uploadDroppedFile", () => ({
	uploadDroppedFile: () => new Promise<string>((resolve) => { upload.resolve = resolve; }),
}));

function userNote(content = "", id = "n1"): TaskNote {
	return { id, content, source: "user", createdAt: "2025-06-15T10:00:00Z", updatedAt: "2025-06-15T10:00:00Z" };
}

function renderItem(note: TaskNote, opts?: { strict?: boolean; autoFocus?: boolean; projectId?: string }) {
	const onDelete = vi.fn();
	const onSave = vi.fn();
	const autoFocus = opts?.autoFocus ?? true;
	const tree = (n: TaskNote) => (
		<I18nProvider>
			<NoteItem note={n} onSave={onSave} onDelete={onDelete} autoFocus={autoFocus} projectId={opts?.projectId} />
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
	beforeEach(() => {
		paste.inFlight = false;
		upload.resolve = null;
	});
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("deletes a fresh blank note once its editor loses focus", () => {
		const { onDelete } = renderItem(userNote(""));
		expect(document.activeElement).toBe(field());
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

	it("sends one delete when the × is clicked on a blank note it just blurred", () => {
		const { onDelete } = renderItem(userNote(""));
		// Pressing the × blurs the field first, which already discards the note.
		clickAway();
		fireEvent.click(screen.getByTitle("Delete note"));
		expect(onDelete).toHaveBeenCalledTimes(1);
	});

	it("keeps a blank note while a pasted image is still uploading", () => {
		paste.inFlight = true;
		const { onDelete, unmount } = renderItem(userNote(""));
		clickAway();
		unmount();
		expect(onDelete).not.toHaveBeenCalled();
	});

	it("keeps a blank note while its dropped file is uploading, then shows the file", async () => {
		const { onDelete } = renderItem(userNote(""), { projectId: "p1" });
		const file = new File(["x"], "shot.png", { type: "image/png" });
		fireEvent.drop(field().parentElement!, { dataTransfer: { files: [file] } });
		clickAway();
		expect(onDelete).not.toHaveBeenCalled();
		await act(async () => upload.resolve?.("uploads/shot.png"));
		expect(field().value).toContain("uploads/shot.png");
		clickAway();
		expect(onDelete).not.toHaveBeenCalled();
	});

	it("keeps what is being typed when an older save comes back", () => {
		const { rerenderWith } = renderItem(userNote(""));
		fireEvent.change(field(), { target: { value: "abc" } });
		rerenderWith(userNote("ab"));
		expect(field().value).toBe("abc");
	});

	it("saves typed text at once when the field loses focus", () => {
		const { onSave } = renderItem(userNote(""));
		fireEvent.change(field(), { target: { value: "hello" } });
		clickAway();
		expect(onSave).toHaveBeenCalledWith("hello");
	});
});

