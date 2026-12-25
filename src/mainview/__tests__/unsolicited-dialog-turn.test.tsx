import { act, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";
import { resetUserInputActivity } from "../user-input-activity";
import AgentRequestDialogScope from "../components/AgentRequestDialogScope";
import { UNSOLICITED_DIALOG_QUIET_MS, useDialogKeyboardGuard } from "../utils/dialog-keyboard-guard";
import { resetArtifactActivity } from "../artifact-activity";
import { LAUNCH_DIALOG_MAX_WAIT_MS, UNSOLICITED_DIALOG_IDLE_MS, agentRequestsHeldForInput, queuedAgentRequests, resetUnsolicitedDialogTurn, useHoldUnsolicitedDialogs, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";

function Probe({ id, enabled = true, waitForQuiet = true, boundedWait = false }: { id: string | null; enabled?: boolean; waitForQuiet?: boolean; boundedWait?: boolean }) {
	const turn = useUnsolicitedDialogTurn(id, enabled, false, { waitForQuiet, boundedWait });
	return turn ? <div role="dialog">{id}</div> : null;
}

/** A full-screen viewer as the lightbox and the modal artifact viewer hold the turn. */
function Viewer({ open = true }: { open?: boolean }) {
	useHoldUnsolicitedDialogs(open);
	return open ? <div data-testid="viewer" /> : null;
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

/** A press on `el` as a person makes it: pointerdown first, then the click that answers. */
function press(el: HTMLElement) {
	act(() => {
		el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
		el.click();
	});
}

/** The launch/secret queue as `App.tsx` drives it: the head takes a turn, answering drops it. */
function AgentRequestQueue({ ids }: { ids: string[] }) {
	const [queue, setQueue] = useState(ids);
	const head = queue[0] ?? null;
	const turn = useUnsolicitedDialogTurn(head);
	return turn && head ? <AgentRequestDialog key={head} id={head} onAnswer={() => setQueue((current) => current.slice(1))} /> : null;
}

function AgentRequestDialog({ id, onAnswer }: { id: string; onAnswer: () => void }) {
	const ref = useRef<HTMLDivElement>(null);
	useDialogKeyboardGuard(ref, { quietMs: UNSOLICITED_DIALOG_QUIET_MS });
	return (
		<AgentRequestDialogScope>
			<div ref={ref} role="dialog">{id}<button type="button" onClick={onAnswer}>Approve</button></div>
			{createPortal(<button type="button">Pick agent</button>, document.body)}
		</AgentRequestDialogScope>
	);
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

	it("never takes a dialog away from the person reading it", () => {
		render(<Probe id="a" />);
		typeInTerminal();
		click();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("shows queued dialogs one at a time, each after its own quiet window — never as a burst", () => {
		const { rerender } = render(<><Probe id="a" /><Probe id="b" /></>);
		expect(screen.getAllByRole("dialog").map((el) => el.textContent)).toEqual(["a"]);

		// A click elsewhere is work; the second waits out a fresh quiet window.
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

describe("answering agent requests", () => {
	function dialogText() {
		return screen.queryByRole("dialog")?.firstChild?.textContent ?? null;
	}

	function key(el: HTMLElement, k: string, repeat = false) {
		act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, repeat })); });
	}

	it("does not count a hurried Enter the guard swallows on a freshly shown request as typing", () => {
		render(<AgentRequestQueue ids={["launch-1", "launch-2", "launch-3"]} />);
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		press(screen.getByRole("button", { name: "Approve" }));
		expect(dialogText()).toBe("launch-2");
		const approve = screen.getByRole("button", { name: "Approve" });
		approve.focus();
		key(approve, "Enter");
		key(approve, "Enter", true);
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		press(screen.getByRole("button", { name: "Approve" }));
		expect(dialogText()).toBe("launch-3");
	});

	it("still holds the next request when the user typed elsewhere before answering", () => {
		render(<AgentRequestQueue ids={["launch-1", "launch-2"]} />);
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		typeInTerminal();
		press(screen.getByRole("button", { name: "Approve" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(dialogText()).toBe("launch-2");
	});

	it("counts keys typed blind at a dialog as typing elsewhere: the guard swallows them, the next request waits", () => {
		render(<AgentRequestQueue ids={["launch-1", "launch-2"]} />);
		const approve = screen.getByRole("button", { name: "Approve" });
		approve.focus();
		// Within the guard's quiet window: these keys were meant for the terminal behind it.
		act(() => { approve.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true })); });
		act(() => { approve.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true })); });
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		press(approve);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(dialogText()).toBe("launch-2");
	});

	it("holds a request that arrives after the queue emptied while the user types in a task", () => {
		const { rerender } = render(<><AgentRequestQueue ids={["launch-1"]} /><Probe id={null} /></>);
		press(screen.getByRole("button", { name: "Approve" }));
		typeInTerminal();
		rerender(<><AgentRequestQueue ids={["launch-1"]} /><Probe id="launch-2" /></>);
		expect(screen.queryByText("launch-2")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByText("launch-2")).toBeInTheDocument();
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

	function ask(title: string) {
		let answer!: Promise<boolean>;
		act(() => { answer = confirm({ title, message: "M", confirmLabel: "Complete", agentInitiated: true }); });
		return answer;
	}

	it("does not count a held Enter on an armed agent ask as typing: the launch behind it still shows at once", async () => {
		const { rerender } = renderHost();
		const answer = ask("Complete #1");
		rerender(<I18nProvider><ConfirmHost /><Probe id="launch" /></I18nProvider>);
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		const complete = screen.getByRole("button", { name: "Complete" });
		complete.focus();
		act(() => { complete.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, repeat: true })); });
		press(screen.getByRole("button", { name: "Complete" }));
		await act(async () => { await answer; });
		expect(screen.getByText("launch")).toBeInTheDocument();
	});

	it("holds the launch behind an agent's ask when the user typed in a terminal while it was up", async () => {
		const { rerender } = renderHost();
		const answer = ask("Complete #1");
		rerender(<I18nProvider><ConfirmHost /><Probe id="launch" /></I18nProvider>);
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		typeInTerminal();
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		press(screen.getByRole("button", { name: "Complete" }));
		await act(async () => { await answer; });
		expect(screen.queryByText("launch")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByText("launch")).toBeInTheDocument();
	});
});

describe("while a full-screen viewer is open", () => {
	it("keeps a dialog off screen on an untouched page, and opens it once the viewer closes", () => {
		const { rerender } = render(<><Viewer /><Probe id="complete" /></>);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS * 10);
		expect(screen.queryByRole("dialog")).toBeNull();

		rerender(<><Viewer open={false} /><Probe id="complete" /></>);
		expect(screen.getByRole("dialog")).toHaveTextContent("complete");
	});

	it("holds even a dialog that skips the quiet window (the merged-branch list)", () => {
		const { rerender } = render(<><Viewer /><Probe id="merge-batch" waitForQuiet={false} /></>);
		expect(screen.queryByRole("dialog")).toBeNull();
		rerender(<><Viewer open={false} /><Probe id="merge-batch" waitForQuiet={false} /></>);
		expect(screen.getByRole("dialog")).toHaveTextContent("merge-batch");
	});

	it("keeps queued launch requests from approving themselves unseen, though the user is idle", () => {
		queuedAgentRequests.ids = ["launch-1"];
		queuedAgentRequests.batchIds = ["batch-launch-2"];
		const { rerender } = render(<Viewer />);
		advance(UNSOLICITED_DIALOG_IDLE_MS * 10);
		expect(agentRequestsHeldForInput()).toEqual(["launch-1", "batch-launch-2"]);
		rerender(<Viewer open={false} />);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});
});

/**
 * 2026-12-20: a coordinator's `dev3 task move --status in-progress` blocked for 1m58s while the
 * user worked in its harness conversation — composing, expanding tool calls — and never paused
 * for 15 s, so the launch dialog stayed queued and its host held the auto-approval the whole time.
 */
describe("a launch request while the user keeps working in the app", () => {
	/** Composer keystrokes and clicks on folds, one every `everyMs`, for `forMs`. */
	function keepWorking(everyMs: number, forMs: number) {
		for (let t = 0; t < forMs; t += everyMs) {
			typeInTerminal();
			advance(everyMs);
		}
	}

	it("opens at 45 s even if the user never pauses for 2 s", () => {
		typeInTerminal();
		render(<Probe id="launch" boundedWait />);
		keepWorking(1_000, LAUNCH_DIALOG_MAX_WAIT_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		keepWorking(1_000, 1_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("stops holding the auto-approval once the bound lets the dialog through", () => {
		typeInTerminal();
		queuedAgentRequests.ids = ["launch", "launch-2"];
		render(<Probe id={null} />);
		render(<Probe id="launch" boundedWait enabled={false} />);
		keepWorking(1_000, LAUNCH_DIALOG_MAX_WAIT_MS - 1_000);
		expect(agentRequestsHeldForInput()).toEqual(["launch", "launch-2"]);
		advance(1_000);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});

	it("treats a held key as no pause at all, so it opens under the key only at 45 s", () => {
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true, bubbles: true })); });
		render(<Probe id="launch" boundedWait />);
		advance(LAUNCH_DIALOG_MAX_WAIT_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});
});
