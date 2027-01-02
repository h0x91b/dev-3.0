import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { useDialogKeyboardGuard } from "../../utils/dialog-keyboard-guard";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { useComposerEntryFocus } from "../composer-entry-focus";

function Request({ approve }: { approve: () => void }) {
	const ref = useFocusTrap<HTMLDivElement>();
	useDialogKeyboardGuard(ref);
	return <div ref={ref} role="dialog" tabIndex={-1}><button autoFocus onClick={approve}>Approve</button></div>;
}

function Chat({ request = 0, approve = () => {} }) {
	const input = useRef<HTMLTextAreaElement>(null);
	const [draft, setDraft] = useState("draft");
	const [open, setOpen] = useState(false);
	useComposerEntryFocus("chat", input, true);
	return <>
		<textarea ref={input} value={draft} onChange={(event) => setDraft(event.target.value)} />
		<input type="search" />
		{open ? <div role="dialog"><button autoFocus onClick={() => setOpen(false)}>Close</button></div>
			: <button onClick={() => setOpen(true)}>Open</button>}
		{request > 0 && <Request key={request} approve={approve} />}
	</>;
}

it("returns to the selected draft when the opener disappeared", async () => {
	const user = userEvent.setup();
	render(<Chat />);
	const box = screen.getByRole<HTMLTextAreaElement>("textbox");
	box.focus();
	box.setSelectionRange(1, 4, "backward");
	await user.click(screen.getByText("Open"));
	await user.click(screen.getByText("Close"));
	await waitFor(() => expect(box).toHaveFocus());
	expect([box.selectionStart, box.selectionEnd, box.selectionDirection]).toEqual([1, 4, "backward"]);
});

it("keeps typing through an opening request without Enter approving or sending", async () => {
	const user = userEvent.setup();
	const approve = vi.fn();
	const view = render(<Chat />);
	const box = screen.getByRole<HTMLTextAreaElement>("textbox");
	box.focus();
	box.setSelectionRange(1, 4);
	view.rerender(<Chat request={1} approve={approve} />);
	view.rerender(<Chat request={2} approve={approve} />);
	await user.keyboard("x {Enter}");
	expect(approve).not.toHaveBeenCalled();
	expect(screen.getByText("Approve")).toHaveFocus();
	view.rerender(<Chat />);
	await waitFor(() => expect(box).toHaveFocus());
	expect(box.value).toBe("dx t");
	expect(box.selectionStart).toBe(3);
});

it("does not take the keyboard from search when another window resolves the request", async () => {
	const view = render(<Chat />);
	screen.getByRole("textbox").focus();
	view.rerender(<Chat request={1} />);
	const search = screen.getByRole("searchbox");
	search.focus();
	view.rerender(<Chat />);
	await userEvent.setup().keyboard("abc");
	expect(search).toHaveValue("abc");
});
