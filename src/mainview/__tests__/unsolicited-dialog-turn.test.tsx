import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";
import { resetUserInputActivity } from "../user-input-activity";
import { artifactInputSeen, artifactViewerOpened, resetArtifactActivity } from "../artifact-activity";
import { UNSOLICITED_DIALOG_IDLE_MS, resetUnsolicitedDialogTurn, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";

function Probe({ id, enabled = true }: { id: string | null; enabled?: boolean }) {
	const turn = useUnsolicitedDialogTurn(id, enabled);
	return turn ? <div role="dialog">{id}</div> : null;
}

/** A keystroke in the terminal: the xterm/ghostty textarea eats it and stops propagation. */
function typeInTerminal(key = "a") {
	const terminal = document.createElement("textarea");
	document.body.appendChild(terminal);
	terminal.addEventListener("keydown", (e) => e.stopPropagation());
	act(() => { terminal.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
	terminal.remove();
}

function click() {
	act(() => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
}

function advance(ms: number) {
	act(() => { vi.advanceTimersByTime(ms); });
}

beforeEach(() => {
	vi.useFakeTimers();
	resetUserInputActivity();
	resetArtifactActivity();
	resetUnsolicitedDialogTurn(UNSOLICITED_DIALOG_IDLE_MS);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("useUnsolicitedDialogTurn", () => {
	it("opens at once on a page the user has not touched", () => {
		render(<Probe id="a" />);
		expect(screen.getByRole("dialog")).toHaveTextContent("a");
	});

	it("waits until the user has neither typed nor clicked for 15 seconds, and every keystroke restarts the wait", () => {
		typeInTerminal();
		render(<Probe id="a" />);
		expect(screen.queryByRole("dialog")).toBeNull();

		advance(10_000);
		typeInTerminal();
		advance(14_000);
		expect(screen.queryByRole("dialog")).toBeNull();

		click();
		advance(14_900);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(200);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("does not wait on a mouse that only moves", () => {
		act(() => { window.dispatchEvent(new MouseEvent("pointermove", { screenX: 5, screenY: 5 })); });
		render(<Probe id="a" />);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("counts typing inside an artifact frame", () => {
		artifactViewerOpened();
		artifactInputSeen();
		render(<Probe id="a" />);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("never takes a dialog away from the person reading it", () => {
		render(<Probe id="a" />);
		typeInTerminal();
		click();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("shows queued dialogs one at a time, each after its own quiet window — never as a burst", () => {
		const { rerender } = render(<><Probe id="a" /><Probe id="b" /></>);
		expect(screen.getAllByRole("dialog").map((el) => el.textContent)).toEqual(["a"]);

		// Answering the first is a click; the second waits out a fresh quiet window.
		click();
		rerender(<><Probe id={null} /><Probe id="b" /></>);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getAllByRole("dialog").map((el) => el.textContent)).toEqual(["b"]);
	});

	it("takes no new turn while disabled, but keeps one it already holds", () => {
		const { rerender } = render(<Probe id="a" enabled={false} />);
		expect(screen.queryByRole("dialog")).toBeNull();
		rerender(<Probe id="a" />);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		rerender(<Probe id="a" enabled={false} />);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});
});

describe("ConfirmHost with an agent's dialog", () => {
	function renderHost() {
		return render(<I18nProvider><ConfirmHost /></I18nProvider>);
	}

	it("keeps an agent's request off screen while the user types, so Enter in the terminal cannot answer it", async () => {
		renderHost();
		typeInTerminal();
		let answer: Promise<boolean> | undefined;
		act(() => { answer = confirm({ title: "Agent asks", message: "M", confirmLabel: "Complete", agentInitiated: true }); });
		expect(screen.queryByText("Agent asks")).toBeNull();

		typeInTerminal("Tab");
		typeInTerminal("Enter");
		advance(10_000);
		expect(screen.queryByText("Agent asks")).toBeNull();

		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByText("Agent asks")).toBeInTheDocument();
		let settled = false;
		void answer!.then(() => { settled = true; });
		await act(async () => { await Promise.resolve(); });
		expect(settled).toBe(false);
	});

	it("lets a dialog the user asked for go ahead of a held agent request", () => {
		renderHost();
		click();
		act(() => {
			void confirm({ title: "Agent asks", message: "M", confirmLabel: "Complete", agentInitiated: true });
			void confirm({ title: "Delete task", message: "Sure?", confirmLabel: "Delete" });
		});
		expect(screen.getByText("Delete task")).toBeInTheDocument();
		expect(screen.queryByText("Agent asks")).toBeNull();

		act(() => { screen.getByRole("button", { name: "Delete" }).click(); });
		click();
		expect(screen.queryByText("Agent asks")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByText("Agent asks")).toBeInTheDocument();
	});
});
