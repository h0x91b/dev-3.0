import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";
import { resetUserInputActivity } from "../user-input-activity";
import { artifactInputSeen, artifactViewerOpened, resetArtifactActivity } from "../artifact-activity";
import { UNSOLICITED_DIALOG_IDLE_MS, agentRequestsHeldForInput, queuedAgentRequests, resetUnsolicitedDialogTurn, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";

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

describe("useUnsolicitedDialogTurn when an id comes back", () => {
	it("asks for the turn again instead of reusing the earlier grant", () => {
		const { rerender } = render(<Probe id="a" />);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		rerender(<Probe id={null} />);
		typeInTerminal();
		rerender(<Probe id="a" />);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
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

	it("holds a whole stack of agent requests while the user types, then shows it as one dialog", () => {
		renderHost();
		typeInTerminal();
		act(() => {
			void confirm({ title: "Complete #1", message: "M", confirmLabel: "Complete", agentInitiated: true });
			void confirm({ title: "Complete #2", message: "M", confirmLabel: "Complete", agentInitiated: true });
		});
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getAllByRole("dialog")).toHaveLength(1);
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("1 of 2");
	});

	it("brings up the next request of a stack at once: the user answering is not typing elsewhere", async () => {
		renderHost();
		let first!: Promise<boolean>;
		act(() => {
			first = confirm({ title: "Complete #1", message: "M", confirmLabel: "Complete", agentInitiated: true });
			void confirm({ title: "Complete #2", message: "M", confirmLabel: "Complete", agentInitiated: true });
		});
		click();
		act(() => { screen.getByRole("button", { name: "Complete" }).click(); });
		await act(async () => { await first; });
		expect(screen.getByText("Complete #2")).toBeInTheDocument();
	});

	it("hides the rest of the stack when the user opens a request's task, until they are quiet again", () => {
		renderHost();
		const opened = vi.fn();
		act(() => {
			void confirm({ title: "Complete #1", message: "M", confirmLabel: "Complete", agentInitiated: true, info: { title: "Task one", onClick: opened } });
			void confirm({ title: "Complete #2", message: "M", confirmLabel: "Complete", agentInitiated: true });
		});
		click();
		act(() => { screen.getByRole("button", { name: /Task one/ }).click(); });
		expect(opened).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("dialog")).toBeNull();

		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByText("Complete #2")).toBeInTheDocument();
	});

	function ask(title: string) {
		let answer!: Promise<boolean>;
		act(() => { answer = confirm({ title, message: "M", confirmLabel: "Complete", agentInitiated: true }); });
		return answer;
	}

	it("makes a later stack wait for the quiet window again", async () => {
		renderHost();
		const first = ask("Complete #1");
		act(() => { screen.getByRole("button", { name: "Complete" }).click(); });
		await act(async () => { await first; });
		typeInTerminal();
		ask("Complete #2");
		expect(screen.queryByText("Complete #2")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByText("Complete #2")).toBeInTheDocument();
	});

	it("gives a later stack no turn while another unsolicited dialog holds it", async () => {
		const { rerender } = render(<I18nProvider><ConfirmHost /></I18nProvider>);
		const first = ask("Complete #1");
		act(() => { screen.getByRole("button", { name: "Complete" }).click(); });
		await act(async () => { await first; });
		rerender(<I18nProvider><ConfirmHost /><Probe id="launch" /></I18nProvider>);
		expect(screen.getByText("launch")).toBeInTheDocument();
		ask("Complete #2");
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.queryByText("Complete #2")).toBeNull();
		rerender(<I18nProvider><ConfirmHost /><Probe id={null} /></I18nProvider>);
		expect(screen.getByText("Complete #2")).toBeInTheDocument();
	});

	it("holds launch requests queued behind a stack while the user is answering it, not once they walk away", () => {
		renderHost();
		ask("Complete #1");
		ask("Complete #2");
		queuedAgentRequests.ids = ["launch-1"];
		click();
		expect(agentRequestsHeldForInput()).toEqual(["launch-1"]);
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});
});
