import { act, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";
import { resetUserInputActivity, userInput } from "../user-input-activity";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import AgentRequestDialogScope from "../components/AgentRequestDialogScope";
import { UNSOLICITED_DIALOG_QUIET_MS, useDialogKeyboardGuard } from "../utils/dialog-keyboard-guard";
import { artifactInputSeen, artifactViewerOpened, resetArtifactActivity } from "../artifact-activity";
import { LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS, LAUNCH_DIALOG_MAX_WAIT_MS, LAUNCH_DIALOG_SHORT_PAUSE_MS, UNSOLICITED_DIALOG_IDLE_MS, agentRequestsHeldForInput, queuedAgentRequests, resetUnsolicitedDialogTurn, unsolicitedDialogOnScreen, useHoldUnsolicitedDialogs, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";

function Probe({ id, enabled = true, waitForQuiet = true, boundedWait = false, boundFrom }: { id: string | null; enabled?: boolean; waitForQuiet?: boolean; boundedWait?: boolean; boundFrom?: number }) {
	const turn = useUnsolicitedDialogTurn(id, enabled, false, { waitForQuiet, boundedWait, boundFrom });
	return turn ? <div role="dialog">{id}</div> : null;
}

/** A stack of agent requests the user answers in place: it holds the queue behind it. */
function StackProbe({ id }: { id: string }) {
	const turn = useUnsolicitedDialogTurn(id, true, true);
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

	it("brings up five queued launch requests back to back as the user answers them", () => {
		typeInTerminal();
		render(<AgentRequestQueue ids={["launch-1", "launch-2", "launch-3", "launch-4", "launch-5"]} />);
		expect(dialogText()).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);

		for (const id of ["launch-1", "launch-2", "launch-3", "launch-4", "launch-5"]) {
			expect(dialogText()).toBe(id);
			advance(UNSOLICITED_DIALOG_QUIET_MS);
			press(screen.getByRole("button", { name: "Approve" }));
		}
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("answers by Enter count as answering too, not as typing", () => {
		render(<AgentRequestQueue ids={["launch-1", "launch-2"]} />);
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		const approve = screen.getByRole("button", { name: "Approve" });
		approve.focus();
		act(() => { approve.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
		act(() => { approve.click(); });
		expect(dialogText()).toBe("launch-2");
	});

	it("counts a pick in a picker the dialog portals out to body as answering too", () => {
		render(<AgentRequestQueue ids={["launch-1", "launch-2"]} />);
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		press(screen.getByRole("button", { name: "Pick agent" }));
		press(screen.getByRole("button", { name: "Approve" }));
		expect(dialogText()).toBe("launch-2");
	});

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

	it("keeps Escape that closes a picker portalled out of the dialog off the work clock", () => {
		function Picker() {
			const ref = useRef<HTMLDivElement>(null);
			useOverlayLayer(ref, { onDismiss: () => {} });
			return createPortal(<div ref={ref}><button type="button">opt</button></div>, document.body);
		}
		function Dialog() {
			// A window-level Escape handler that stops the key before React's root sees it.
			useEscapeKey(() => {});
			return <AgentRequestDialogScope><div role="dialog">x</div><Picker /></AgentRequestDialogScope>;
		}
		render(<Dialog />);
		const option = screen.getByRole("button", { name: "opt" });
		option.focus();
		key(option, "Escape");
		key(option, "ArrowDown");
		expect(userInput.lastWorkInputAt).toBe(0);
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
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		press(screen.getByRole("button", { name: /Task one/ }));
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
		queuedAgentRequests.requests = ["launch-1"];
		act(() => { screen.getByRole("dialog").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
		expect(agentRequestsHeldForInput()).toEqual(["launch-1"]);
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});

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

	it("shows a launch request queued behind an agent's ask as soon as the user answers it", async () => {
		const { rerender } = renderHost();
		const answer = ask("Complete #1");
		rerender(<I18nProvider><ConfirmHost /><Probe id="launch" /></I18nProvider>);
		expect(screen.queryByText("launch")).toBeNull();
		advance(UNSOLICITED_DIALOG_QUIET_MS);
		press(screen.getByRole("button", { name: "Complete" }));
		await act(async () => { await answer; });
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

	it("does not poll while held: the viewer closing is what lets the dialog ask again", () => {
		render(<><Viewer /><Probe id="complete" /></>);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("sends released dialogs through the ordinary quiet window when the user was just active", () => {
		const { rerender } = render(<><Viewer /><Probe id="complete" /></>);
		click();
		rerender(<><Viewer open={false} /><Probe id="complete" /></>);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("holds even a dialog that skips the quiet window (the merged-branch list)", () => {
		const { rerender } = render(<><Viewer /><Probe id="merge-batch" waitForQuiet={false} /></>);
		expect(screen.queryByRole("dialog")).toBeNull();
		rerender(<><Viewer open={false} /><Probe id="merge-batch" waitForQuiet={false} /></>);
		expect(screen.getByRole("dialog")).toHaveTextContent("merge-batch");
	});

	it("waits for the last of two viewers to close", () => {
		const { rerender } = render(<><Viewer /><Viewer /><Probe id="complete" /></>);
		rerender(<><Viewer /><Viewer open={false} /><Probe id="complete" /></>);
		expect(screen.queryByRole("dialog")).toBeNull();
		rerender(<><Viewer open={false} /><Viewer open={false} /><Probe id="complete" /></>);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("never takes away a dialog that was already on screen when the viewer opened", () => {
		const { rerender } = render(<><Viewer open={false} /><Probe id="complete" /></>);
		expect(unsolicitedDialogOnScreen()).toBe(true);
		rerender(<><Viewer /><Probe id="complete" /></>);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("opens queued dialogs one at a time after the viewer closes", () => {
		const { rerender } = render(<><Viewer /><Probe id="a" /><Probe id="b" /></>);
		rerender(<><Viewer open={false} /><Probe id="a" /><Probe id="b" /></>);
		expect(screen.getAllByRole("dialog").map((el) => el.textContent)).toEqual(["a"]);
	});

	it("keeps queued launch requests from approving themselves unseen, though the user is idle", () => {
		queuedAgentRequests.requests = ["launch-1"];
		queuedAgentRequests.batchRows = ["batch-launch-2"];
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

	it("reproduces the stall without the bound: a user active every 5 s never gets the dialog", () => {
		typeInTerminal();
		render(<Probe id="secret" />);
		keepWorking(5_000, 120_000);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("still opens at once on a page nobody touched", () => {
		render(<Probe id="launch" boundedWait />);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps the full quiet window for its first 15 s, then opens at the user's first short pause", () => {
		typeInTerminal();
		queuedAgentRequests.requests = ["launch"];
		render(<Probe id="launch" boundedWait />);
		// Pauses of 1.5 s: never 15 s of quiet, never the 2 s pause either.
		keepWorking(1_500, 15_000);
		typeInTerminal();
		expect(screen.queryByRole("dialog")).toBeNull();
		// Still held for the user's sake: the host must not approve it unseen.
		expect(agentRequestsHeldForInput()).toEqual(["launch"]);

		advance(LAUNCH_DIALOG_SHORT_PAUSE_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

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
		queuedAgentRequests.requests = ["launch", "launch-2"];
		render(<Probe id={null} />);
		render(<Probe id="launch" boundedWait enabled={false} />);
		keepWorking(1_000, LAUNCH_DIALOG_MAX_WAIT_MS - 1_000);
		expect(agentRequestsHeldForInput()).toEqual(["launch", "launch-2"]);
		advance(1_000);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});

	it("does not shorten anything under a full-screen viewer: the dialog would draw below it", () => {
		queuedAgentRequests.requests = ["launch"];
		const { rerender } = render(<><Viewer /><Probe id="launch" boundedWait /></>);
		advance(LAUNCH_DIALOG_MAX_WAIT_MS * 2);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(agentRequestsHeldForInput()).toEqual(["launch"]);
		rerender(<><Viewer open={false} /><Probe id="launch" boundedWait /></>);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("treats a held key as no pause at all, so it opens under the key only at 45 s", () => {
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); });
		render(<Probe id="launch" boundedWait />);
		advance(LAUNCH_DIALOG_MAX_WAIT_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("restarts the wait for a request that comes back later", () => {
		typeInTerminal();
		const { rerender } = render(<Probe id="launch" boundedWait />);
		keepWorking(1_000, 30_000);
		rerender(<Probe id={null} boundedWait />);
		rerender(<Probe id="launch" boundedWait />);
		keepWorking(1_000, 20_000);
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});

/**
 * Dictation pastes its text a few seconds after Option is let go, so a launch dialog
 * that opened on the 2 s step (or at the 45 s cap) right after the release swallowed the text.
 */
describe("a launch request after a held key is released", () => {
	const OPTION = { key: "Alt", code: "AltLeft", altKey: true, bubbles: true };

	function holdOption() {
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", OPTION)); });
	}

	function releaseOption() {
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keyup", { ...OPTION, altKey: false })); });
	}

	it("waits the full 15 s from the release, not the 2 s step, after Option was held for 30 s", () => {
		holdOption();
		render(<Probe id="launch" boundedWait />);
		advance(30_000);
		releaseOption();
		advance(UNSOLICITED_DIALOG_IDLE_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(100 + 100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("is held back past the 45 s cap while the window after a release at 44 s runs", () => {
		holdOption();
		render(<Probe id="launch" boundedWait />);
		advance(LAUNCH_DIALOG_MAX_WAIT_MS - 1_000);
		releaseOption();
		advance(1_000 + 5_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS - 1_000 - 5_000 - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(200);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("reports the queued launch as held for input during that window, and stops after it", () => {
		queuedAgentRequests.requests = ["launch"];
		holdOption();
		render(<Probe id="launch" boundedWait />);
		advance(30_000);
		releaseOption();
		advance(UNSOLICITED_DIALOG_IDLE_MS - 1_000);
		expect(agentRequestsHeldForInput()).toEqual(["launch"]);
		advance(1_000);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});

	it("leaves an unbounded dialog on its own 15 s window from the release", () => {
		holdOption();
		render(<Probe id="secret" />);
		advance(20_000);
		releaseOption();
		advance(UNSOLICITED_DIALOG_IDLE_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(200);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("is back to the 2 s step once the window after the release has passed", () => {
		holdOption();
		render(<Probe id="launch" boundedWait />);
		advance(4_000);
		releaseOption();
		// Clicking every second keeps the 15 s window from ever completing; the release window ends at 19 s.
		for (let elapsed = 0; elapsed < 22_000; elapsed += 1_000) { click(); advance(1_000); }
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(LAUNCH_DIALOG_SHORT_PAUSE_MS);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("is not held off by continuous typing: every keyup is a tap, so the 45 s cap still opens it", () => {
		const typeLetter = () => {
			act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); });
			advance(100);
			act(() => { document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "a", code: "KeyA", bubbles: true })); });
			advance(100);
		};
		typeLetter();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < LAUNCH_DIALOG_MAX_WAIT_MS - 400; elapsed += 200) typeLetter();
		expect(screen.queryByRole("dialog")).toBeNull();
		for (let elapsed = 0; elapsed < 1_000; elapsed += 200) typeLetter();
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	/** A launch that waited 20 s while the user kept clicking, then a key held for `heldMs` and released. */
	function clickThenHoldKey(heldMs: number) {
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 20_000; elapsed += 1_000) { advance(1_000); click(); }
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); });
		advance(heldMs);
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "a", code: "KeyA", bubbles: true })); });
	}

	it("gives no 15 s window after another key held 5 s, only the 2 s step", () => {
		clickThenHoldKey(5_000);
		advance(LAUNCH_DIALOG_SHORT_PAUSE_MS + 100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("gives a non-Option key held 4 s just before the cap no 15 s window, so the cap opens it", () => {
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 39_000; elapsed += 1_000) { advance(1_000); click(); }
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true })); });
		advance(4_000);
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "a", code: "KeyA", bubbles: true })); });
		advance(1_500);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(600);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps the 2 s step after Option held only 2.9 s", () => {
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 20_000; elapsed += 1_000) { advance(1_000); click(); }
		holdOption();
		advance(2_900);
		releaseOption();
		advance(LAUNCH_DIALOG_SHORT_PAUSE_MS + 100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps the 2 s step after a key held only 0.5 s", () => {
		clickThenHoldKey(500);
		advance(LAUNCH_DIALOG_SHORT_PAUSE_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(200);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("is kept off past the 45 s cap while Option is held, and opens 15 s after its release", () => {
		holdOption();
		queuedAgentRequests.requests = ["launch"];
		render(<Probe id="launch" boundedWait />);
		advance(70_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(agentRequestsHeldForInput()).toEqual(["launch"]);
		releaseOption();
		advance(UNSOLICITED_DIALOG_IDLE_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(300);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps a launch off past the cap while the right Option key is held too", () => {
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltRight", altKey: true, bubbles: true })); });
		render(<Probe id="launch" boundedWait />);
		advance(LAUNCH_DIALOG_MAX_WAIT_MS + 5_000);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("gives up on a stuck Option at the launch's absolute bound", () => {
		holdOption();
		render(<Probe id="launch" boundedWait />);
		advance(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(1_000 + 600);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps a launch closed through a 5 minute Option hold and opens it 15 s after the release", () => {
		holdOption();
		render(<Probe id="launch" boundedWait />);
		advance(3 * 60_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(2 * 60_000 - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(1_000);
		releaseOption();
		advance(UNSOLICITED_DIALOG_IDLE_MS - 500);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(1_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	/** Calls `onStep` with the elapsed ms, then advances the page `stepMs` (100 by default), until the dialog shows or `limitMs` passes; returns the elapsed ms. */
	function runUntilShown(onStep: (elapsed: number) => void, limitMs: number, stepMs = 100): number {
		let elapsed = 0;
		while (elapsed < limitMs && !screen.queryByRole("dialog")) {
			onStep(elapsed);
			advance(stepMs);
			elapsed += stepMs;
		}
		return elapsed;
	}

	/** Busy with clicks until 44 s, then an Option hold of `holdMs` at the start of every `periodMs`. */
	function optionCycle(periodMs: number, holdMs: number): (elapsed: number) => void {
		return (elapsed) => {
			if (elapsed < 44_000 && elapsed % 1_000 === 0) click();
			if (elapsed % periodMs === 0) holdOption();
			if (elapsed % periodMs === holdMs) releaseOption();
		};
	}

	it("is not held off past the cap by Option holds of 1.2 s repeated every 10 s", () => {
		click();
		render(<Probe id="launch" boundedWait />);
		const elapsed = runUntilShown(optionCycle(10_000, 1_200), 10 * 60_000);
		expect(elapsed).toBeGreaterThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS - 500);
		expect(elapsed).toBeLessThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS + LAUNCH_DIALOG_SHORT_PAUSE_MS);
	});

	it("is not held off past the cap by Option holds of 2.9 s repeated every 10 s", () => {
		click();
		render(<Probe id="launch" boundedWait />);
		const elapsed = runUntilShown(optionCycle(10_000, 2_900), 10 * 60_000);
		expect(elapsed).toBeGreaterThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS - 500);
		expect(elapsed).toBeLessThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS + LAUNCH_DIALOG_SHORT_PAUSE_MS);
	});

	it("stays closed through a 5 s dictation and a 20 s one 1 s later around the cap, and opens 15 s after the second release", () => {
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 38_000; elapsed += 1_000) { advance(1_000); click(); }
		holdOption();
		advance(5_000);
		releaseOption();
		advance(1_000);
		holdOption();
		advance(20_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		releaseOption();
		advance(UNSOLICITED_DIALOG_IDLE_MS - 500);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(1_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("opens at the 9 minute bound under chunked dictation of 3.5 s holds with 10 s gaps", () => {
		click();
		render(<Probe id="launch" boundedWait />);
		const elapsed = runUntilShown((at) => {
			if (at % 13_500 === 0) holdOption();
			if (at % 13_500 === 3_500) releaseOption();
		}, 15 * 60_000, 500);
		expect(elapsed).toBeGreaterThanOrEqual(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 500);
		expect(elapsed).toBeLessThanOrEqual(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS + 500);
	});

	it("counts the absolute bound from the request's arrival, not from when its dialog started waiting", () => {
		holdOption();
		render(<Probe id="launch" boundedWait boundFrom={Date.now() - (LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 5_000)} />);
		advance(4_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(1_500);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps naming a launch whose dialog cannot open past its 9 minute bound while Option is held", () => {
		queuedAgentRequests.requests = ["launch"];
		holdOption();
		render(<Probe id="launch" boundedWait enabled={false} />);
		advance(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 1_000);
		expect(agentRequestsHeldForInput()).toEqual(["launch"]);
		advance(1_100);
		expect(agentRequestsHeldForInput()).toEqual(["launch"]);
		advance(30_000);
		expect(agentRequestsHeldForInput()).toEqual(["launch"]);
	});

	it("keeps launches queued behind a secret held past 9 and 9.5 minutes under a stuck Option", () => {
		queuedAgentRequests.requests = ["secret", "launch"];
		queuedAgentRequests.batchRows = ["batch-launch"];
		holdOption();
		render(<Probe id="secret" />);
		advance(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 1_000);
		expect(agentRequestsHeldForInput()).toEqual(["secret", "launch", "batch-launch"]);
		advance(1_100);
		expect(agentRequestsHeldForInput()).toEqual(["secret", "launch", "batch-launch"]);
		advance(30_000);
		expect(agentRequestsHeldForInput()).toEqual(["secret", "launch", "batch-launch"]);
	});

	it("keeps a launch and a batch row queued behind a secret held past 9 and 9.5 minutes under typing every 5 s", () => {
		queuedAgentRequests.requests = ["secret", "launch"];
		queuedAgentRequests.batchRows = ["batch-launch"];
		typeInTerminal();
		render(<Probe id="secret" />);
		const keepTyping = (ms: number) => { for (let elapsed = 0; elapsed < ms; elapsed += 5_000) { typeInTerminal(); advance(5_000); } };
		keepTyping(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 5_000);
		expect(agentRequestsHeldForInput()).toEqual(["secret", "launch", "batch-launch"]);
		keepTyping(10_000);
		expect(agentRequestsHeldForInput()).toEqual(["secret", "launch", "batch-launch"]);
		keepTyping(30_000);
		expect(agentRequestsHeldForInput()).toEqual(["secret", "launch", "batch-launch"]);
	});

	it("keeps every queued launch held after an older launch's 9 minute bound while the user keeps dictating, and lets go once the user is quiet", () => {
		const startedAt = Date.now();
		queuedAgentRequests.requests = ["a", "b"];
		render(<Probe id="a" boundedWait enabled={false} boundFrom={startedAt} />);
		const dictateUntil = (elapsed: number) => {
			while (Date.now() - startedAt < elapsed) {
				holdOption();
				advance(5_000);
				releaseOption();
				advance(2_000);
			}
		};
		dictateUntil(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 1_000);
		expect(agentRequestsHeldForInput()).toEqual(["a", "b"]);
		dictateUntil(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS + 5_000);
		expect(agentRequestsHeldForInput()).toEqual(["a", "b"]);
		dictateUntil(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS + 60_000);
		expect(agentRequestsHeldForInput()).toEqual(["a", "b"]);
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});

	it("keeps naming a launch queued behind a stack the user answers, past its 9 minute bound, while the user keeps clicking in it", () => {
		queuedAgentRequests.requests = ["launch"];
		render(<StackProbe id="stack" />);
		for (let elapsed = 0; elapsed < LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS + 60_000; elapsed += 5_000) {
			click();
			advance(5_000);
			expect(agentRequestsHeldForInput()).toEqual(["launch"]);
		}
	});

	it("keeps naming a launch past its 9 minute bound under a full-screen viewer, which still hides its dialog", () => {
		queuedAgentRequests.requests = ["launch"];
		render(<><Viewer /><Probe id="launch" boundedWait /></>);
		advance(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS + 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(agentRequestsHeldForInput()).toEqual(["launch"]);
	});

	it("is not held off past the cap by short Option taps repeated every 1.5 s", () => {
		click();
		render(<Probe id="launch" boundedWait />);
		let elapsed = 0;
		while (elapsed < 10 * 60_000 && !screen.queryByRole("dialog")) {
			holdOption();
			advance(300);
			releaseOption();
			advance(1_200);
			elapsed += 1_500;
		}
		expect(elapsed).toBeGreaterThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS - 1_500);
		expect(elapsed).toBeLessThan(50_000);
	});

	it("does not change a launch that no key was held for: the 2 s step and the 45 s cap stay", () => {
		typeInTerminal();
		render(<Probe id="launch" boundedWait />);
		advance(UNSOLICITED_DIALOG_IDLE_MS + 1_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});
});
