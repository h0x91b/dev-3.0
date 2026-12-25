import { act, render, screen } from "@testing-library/react";
import { startAutoClock } from "../../../test-auto-clock";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
import { ConfirmHost, STACK_ADVANCE_CLICK_GUARD_MS, confirm, whenConfirmHostMounted } from "../confirm";
import { I18nProvider } from "../i18n";
import { setSensitiveProjectIds } from "../sensitive-projects";
import { setStreamerMode } from "../streamer-mode";

function renderHost() {
	return render(
		<I18nProvider>
			<ConfirmHost />
		</I18nProvider>,
	);
}

describe("confirm service", () => {
	it("shows the title and message, and resolves true on confirm", async () => {
		const user = userEvent.setup();
		renderHost();

		let result: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Delete task", message: "Are you sure?", confirmLabel: "Confirm" });
		});

		expect(await screen.findByText("Delete task")).toBeInTheDocument();
		expect(screen.getByText("Are you sure?")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Confirm" }));

		await expect(result!).resolves.toBe(true);
		// Dialog closes after a choice
		expect(screen.queryByText("Delete task")).not.toBeInTheDocument();
	});

	it("resolves false on cancel", async () => {
		const user = userEvent.setup();
		renderHost();

		let result: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Cancel task", message: "Discard?", confirmLabel: "Confirm" });
		});

		await screen.findByText("Cancel task");
		await user.click(screen.getByRole("button", { name: "Cancel" }));

		await expect(result!).resolves.toBe(false);
	});

	// Same contract as the launch dialog: an agent request holds a blocked CLI, so
	// a stray click on empty space must not answer it.
	it("ignores backdrop clicks on agent-initiated confirms", async () => {
		const user = userEvent.setup();
		renderHost();
		let result: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Agent asks", message: "M", agentInitiated: true, confirmLabel: "Confirm" });
		});

		const dialog = await screen.findByRole("dialog");
		await user.click(dialog.parentElement!);
		expect(screen.getByRole("dialog")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Cancel" }));
		await expect(result!).resolves.toBe(false);
	});

	it("focuses the cancel button for agent-initiated confirms", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Agent asks", message: "M", agentInitiated: true, confirmLabel: "Confirm", cancelLabel: "Keep session" });
		});

		const cancelBtn = await screen.findByRole("button", { name: "Keep session" });
		expect(cancelBtn).toHaveFocus();
	});

	describe("a sensitive target board in streamer mode", () => {
		afterEach(() => {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		});

		function confirmAbout(projectId: string) {
			act(() => {
				void confirm({
					title: "Agent asks",
					message: "M",
					confirmLabel: "Confirm",
					info: {
						title: "Secret task",
						body: "Secret overview",
						seqLabel: "7",
						projectName: "secret-board",
						projectId,
						priority: "P2",
						labels: [{ id: "l1", name: "Secret label", color: "#84cc16" }],
					},
				});
			});
		}

		it("blurs the card's board name, title, overview and labels", async () => {
			setStreamerMode(true);
			setSensitiveProjectIds(["p-secret"], true);
			renderHost();
			confirmAbout("p-secret");

			expect((await screen.findByText("Secret task")).className).toContain("streamer-private");
			expect(screen.getByText("secret-board").className).toContain("streamer-private");
			expect(screen.getByText("Secret overview").className).toContain("streamer-private");
			expect(screen.getByText("Secret label").closest(".streamer-private")).not.toBeNull();
			// The seq and priority say nothing about the board, so they stay readable.
			expect(screen.getByText("#7").closest(".streamer-private")).toBeNull();
		});
	});

	it("resolves false when no host is mounted", async () => {
		// No ConfirmHost rendered → fail-closed.
		await expect(confirm({ title: "T", message: "M", confirmLabel: "Confirm" })).resolves.toBe(false);
	});

	it("closes and resolves false when the abort signal fires", async () => {
		renderHost();
		const controller = new AbortController();

		let result: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Branch Merged", message: "Complete?", confirmLabel: "Confirm", signal: controller.signal });
		});

		expect(await screen.findByText("Branch Merged")).toBeInTheDocument();

		act(() => {
			controller.abort();
		});

		await expect(result!).resolves.toBe(false);
		expect(screen.queryByText("Branch Merged")).not.toBeInTheDocument();
	});

	describe("deferred block", () => {
		it("gates the confirm button until the check settles", async () => {
			renderHost();
			let release: (value: string | null) => void = () => {};
			const promise = new Promise<string | null>((resolve) => { release = resolve; });

			act(() => {
				void confirm({
					title: "Complete task?",
					message: "m",
					confirmLabel: "Confirm",
					deferred: { pending: "Checking…", promise, gateConfirm: true },
				});
			});

			await screen.findByText("Complete task?");
			expect(screen.getByTestId("confirm-accept")).toBeDisabled();
			// Cancel must stay live so a gated dialog is never a trap.
			expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();

			await act(async () => { release(null); });

			expect(screen.getByTestId("confirm-accept")).toBeEnabled();
		});

		it("ungates with the unknown text when the gate times out", async () => {
			vi.useFakeTimers();
			try {
				renderHost();
				act(() => {
					void confirm({
						title: "Complete task?",
						message: "m",
						confirmLabel: "Confirm",
						deferred: {
							pending: "Checking…",
							unknown: "Could not check the branch.",
							promise: new Promise<string | null>(() => {}),
							gateConfirm: true,
							gateTimeoutMs: 1000,
						},
					});
				});

				expect(screen.getByTestId("confirm-accept")).toBeDisabled();

				act(() => { vi.advanceTimersByTime(1000); });

				expect(screen.getByTestId("confirm-accept")).toBeEnabled();
				expect(screen.getByTestId("confirm-deferred")).toHaveTextContent("Could not check the branch.");
			} finally {
				vi.useRealTimers();
			}
		});
	});
});

// `confirm()` is fail-closed: with no host it resolves `false` and draws nothing.
// A startup caller that read that as "the user declined" would answer on the
// user's behalf for a dialog nobody saw — which is exactly what the replay of a
// pending completion request did before it learned to wait.
describe("whenConfirmHostMounted", () => {
	it("resolves false when no host ever mounts, instead of pretending one did", async () => {
		startAutoClock();
		await expect(whenConfirmHostMounted(120)).resolves.toBe(false);
	});
});

// A single-slot host let a second confirm overwrite the first: the dialog
// vanished and its promise never settled. Behind an agent-initiated request
// that stranded a blocked CLI for its full 10-minute wait, and its retry joined
// the pending request instead of pushing again — so nothing could ever redraw
// it (issue #1669).
describe("overlapping confirms", () => {
	it("queues the second request instead of replacing the first", async () => {
		const user = userEvent.setup();
		renderHost();

		let first: Promise<boolean>;
		let second: Promise<boolean>;
		act(() => {
			first = confirm({ title: "Cancel task one", message: "Throw it away?", confirmLabel: "Cancel it" });
		});
		expect(await screen.findByText("Cancel task one")).toBeInTheDocument();

		act(() => {
			second = confirm({ title: "Cancel task two", message: "Throw it away?", confirmLabel: "Cancel it" });
		});

		// The first question is still the one on screen — the second waits.
		expect(screen.getByText("Cancel task one")).toBeInTheDocument();
		expect(screen.queryByText("Cancel task two")).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Cancel it" }));
		await expect(first!).resolves.toBe(true);

		// Answering the first promotes the second rather than losing it.
		expect(await screen.findByText("Cancel task two")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Cancel it" }));
		await expect(second!).resolves.toBe(true);
		expect(screen.queryByText("Cancel task two")).not.toBeInTheDocument();
	});

	it("resolves a queued request whose caller aborted, without ever drawing it", async () => {
		const user = userEvent.setup();
		renderHost();

		const controller = new AbortController();
		let first: Promise<boolean>;
		let queued: Promise<boolean>;
		act(() => {
			first = confirm({ title: "Still asking", message: "?", confirmLabel: "Yes" });
		});
		expect(await screen.findByText("Still asking")).toBeInTheDocument();
		act(() => {
			queued = confirm({ title: "Answered elsewhere", message: "?", confirmLabel: "Yes", signal: controller.signal });
		});

		await act(async () => {
			controller.abort();
		});
		await expect(queued!).resolves.toBe(false);

		await user.click(screen.getByRole("button", { name: "Yes" }));
		await expect(first!).resolves.toBe(true);
		// The aborted entry never reached the screen.
		expect(screen.queryByText("Answered elsewhere")).not.toBeInTheDocument();
	});
});

describe("confirm service — keyboardChoice", () => {
	async function ask(keyboardChoice: boolean) {
		renderHost();
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Close pane 2?", message: "M", confirmLabel: "Close pane", danger: true, keyboardChoice });
		});
		await screen.findByText("Close pane 2?");
		return () => result;
	}

	function press(key: string) {
		act(() => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
		});
	}

	it.each([["Enter", true], ["Escape", false]])("%s answers %s", async (key, expected) => {
		const result = await ask(true);
		press(key);
		await expect(result()).resolves.toBe(expected);
	});

	// Typing must never answer a dialog: the tmux-style y/n mnemonics are gone.
	it.each(["y", " "])("%j answers nothing", async (key) => {
		await ask(true);
		press(key);
		expect(screen.getByText("Close pane 2?")).toBeInTheDocument();
	});
});

describe("a stack of agent requests", () => {
	const ask = (title: string, extra: Partial<Parameters<typeof confirm>[0]> = {}) =>
		confirm({ title, message: "M", confirmLabel: "Complete", cancelLabel: "Keep open", agentInitiated: true, ...extra });

	beforeEach(() => {
		// Only the clock is fake, and it starts now: input seen by earlier tests stays in the past.
		const start = Date.now();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(start);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	function later(ms = STACK_ADVANCE_CLICK_GUARD_MS) {
		vi.setSystemTime(Date.now() + ms);
	}

	function press(name: string) {
		act(() => { screen.getByRole("button", { name }).click(); });
	}

	function armKeyboard() {
		act(() => { screen.getByRole("dialog").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
	}

	it("shows every waiting request in one dialog, and answering one brings up the next in place", async () => {
		renderHost();
		const answers: Promise<boolean>[] = [];
		act(() => { answers.push(ask("Complete #1"), ask("Complete #2"), ask("Complete #3")); });

		const dialog = screen.getByRole("dialog");
		expect(screen.getByText("Complete #1")).toBeInTheDocument();
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("1 of 3");

		press("Keep open");
		await expect(answers[0]).resolves.toBe(false);
		// Same dialog element: the stack never closed between two requests.
		expect(screen.getByRole("dialog")).toBe(dialog);
		expect(screen.getByText("Complete #2")).toBeInTheDocument();
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("1 of 2");
		expect(screen.getByRole("button", { name: "Keep open" })).toHaveFocus();

		later();
		press("Complete");
		await expect(answers[1]).resolves.toBe(true);
		// One request left: no pager.
		expect(screen.getByText("Complete #3")).toBeInTheDocument();
		expect(screen.queryByTestId("confirm-stack-pager")).toBeNull();
		later();
		press("Keep open");
		await expect(answers[2]).resolves.toBe(false);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("ignores the second click of a double-click on the request that replaced the answered one", async () => {
		renderHost();
		let first!: Promise<boolean>;
		let second!: Promise<boolean>;
		act(() => { first = ask("Complete #1"); second = ask("Complete #2"); });

		press("Complete");
		await expect(first).resolves.toBe(true);
		press("Complete");
		expect(screen.getByText("Complete #2")).toBeInTheDocument();

		later();
		press("Complete");
		await expect(second).resolves.toBe(true);
	});

	it("pages with the arrow buttons and keys, and answers only the request on screen", async () => {
		renderHost();
		const answers: Promise<boolean>[] = [];
		act(() => { answers.push(ask("Complete #1"), ask("Complete #2"), ask("Complete #3")); });
		let settled = 0;
		for (const answer of answers) void answer.then(() => { settled++; });

		expect(screen.getByRole("button", { name: "Previous request" })).toBeDisabled();
		press("Next request");
		expect(screen.getByText("Complete #2")).toBeInTheDocument();
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("2 of 3");

		armKeyboard();
		act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
		expect(screen.getByText("Complete #3")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Next request" })).toBeDisabled();
		act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
		expect(screen.getByText("Complete #3")).toBeInTheDocument();
		act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
		expect(screen.getByText("Complete #2")).toBeInTheDocument();

		later();
		press("Complete");
		await expect(answers[1]).resolves.toBe(true);
		await act(async () => { await Promise.resolve(); });
		expect(settled).toBe(1);
		// The answered request's place goes to the one after it.
		expect(screen.getByText("Complete #3")).toBeInTheDocument();
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("2 of 2");
	});

	it("keeps the request the user is reading on screen when an earlier one is resolved elsewhere", async () => {
		renderHost();
		const first = new AbortController();
		const answers: Promise<boolean>[] = [];
		act(() => {
			answers.push(ask("Complete #1", { signal: first.signal }));
			for (const n of [2, 3, 4, 5]) answers.push(ask(`Complete #${n}`));
		});
		press("Next request");
		press("Next request");
		expect(screen.getByText("Complete #3")).toBeInTheDocument();
		later();
		press("Complete");
		await expect(answers[2]).resolves.toBe(true);
		expect(screen.getByText("Complete #4")).toBeInTheDocument();

		await act(async () => { first.abort(); });
		await expect(answers[0]).resolves.toBe(false);
		expect(screen.getByText("Complete #4")).toBeInTheDocument();
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("2 of 3");
		later();
		press("Complete");
		await expect(answers[3]).resolves.toBe(true);
	});

	it("drops a second Escape on the request that replaced the declined one", async () => {
		renderHost();
		let first!: Promise<boolean>;
		let second!: Promise<boolean>;
		act(() => { first = ask("Complete #1"); second = ask("Complete #2"); });
		armKeyboard();
		const escape = () => act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })); });
		escape();
		await expect(first).resolves.toBe(false);
		escape();
		expect(screen.getByText("Complete #2")).toBeInTheDocument();
		let settled = false;
		void second.then(() => { settled = true; });
		await act(async () => { await Promise.resolve(); });
		expect(settled).toBe(false);
	});
});
