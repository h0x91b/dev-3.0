import { act, render, screen, waitFor, within } from "@testing-library/react";
import { startAutoClock } from "../../../test-auto-clock";
import { taskLinkSlot, taskTitleSlot } from "../components/TaskSeqLink";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
import { ConfirmHost, STACK_ADVANCE_CLICK_GUARD_MS, confirm, placeBesideAnchor, whenConfirmHostMounted } from "../confirm";
import { I18nProvider } from "../i18n";
import { hasEscapeClaims } from "../escape-claims";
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
	it("marks a personal title and message for streamer mode", async () => {
		renderHost();
		act(() => { void confirm({ title: "Delete sql?", message: "Gone for good.", confirmLabel: "Delete", personal: true }); });
		expect(await screen.findByText("Delete sql?")).toHaveClass("streamer-private");
		expect(screen.getByText("Gone for good.")).toHaveClass("streamer-private");
	});

	it("renders nothing until a confirm is requested", () => {
		renderHost();
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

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

	it("claims Escape while the dialog is open, so a fullscreen browser hands Esc to it", async () => {
		const user = userEvent.setup();
		renderHost();
		expect(hasEscapeClaims()).toBe(false);
		let result: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Delete task", message: "Sure?", confirmLabel: "Confirm" });
		});
		await screen.findByText("Delete task");
		expect(hasEscapeClaims()).toBe(true);
		await user.click(screen.getByRole("button", { name: "Confirm" }));
		await result!;
		expect(hasEscapeClaims()).toBe(false);
	});

	it("shows an agent's reason, attributed to the asking task, as plain text", async () => {
		renderHost();
		act(() => {
			void confirm({
				title: "Complete task?", message: "M", confirmLabel: "Complete", agentInitiated: true,
				reason: { text: "<img src=x onerror=alert(1)> PR merged", from: { seq: 7, title: "Coordinator" } },
			});
		});
		const note = await screen.findByTestId("approval-reason");
		expect(note).toHaveTextContent("Reason from task #7 — Coordinator");
		expect(note).toHaveTextContent("<img src=x onerror=alert(1)> PR merged");
		expect(note.querySelector("img")).toBeNull();
	});

	it("shows no reason block without a reason", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Complete task?", message: "M", confirmLabel: "Complete", agentInitiated: true });
		});
		await screen.findByText("Complete task?");
		expect(screen.queryByTestId("approval-reason")).not.toBeInTheDocument();
	});

	it("runs onShown when a dialog reaches the screen, not while it waits in the queue", async () => {
		const user = userEvent.setup();
		renderHost();
		const events: string[] = [];
		const track = (name: string) => () => {
			events.push(`${name} shown`);
			return () => events.push(`${name} gone`);
		};
		act(() => {
			void confirm({ title: "First", message: "m", confirmLabel: "OK", onShown: track("first") });
			void confirm({ title: "Second", message: "m", confirmLabel: "OK", onShown: track("second") });
		});
		expect(await screen.findByText("First")).toBeInTheDocument();
		expect(events).toEqual(["first shown"]);
		await user.click(screen.getByRole("button", { name: "OK" }));
		expect(await screen.findByText("Second")).toBeInTheDocument();
		expect(events).toEqual(["first shown", "first gone", "second shown"]);
	});

	it("runs onCancelClick for the cancel button, not for Esc", async () => {
		const user = userEvent.setup();
		renderHost();
		const onCancelClick = vi.fn();
		let result!: Promise<boolean>;
		act(() => { result = confirm({ title: "Ask", message: "m", confirmLabel: "OK", cancelLabel: "Keep", onCancelClick }); });
		await screen.findByText("Ask");
		await user.keyboard("{Escape}");
		await expect(result).resolves.toBe(false);
		expect(onCancelClick).not.toHaveBeenCalled();
		act(() => { result = confirm({ title: "Ask", message: "m", confirmLabel: "OK", cancelLabel: "Keep", onCancelClick }); });
		await user.click(await screen.findByRole("button", { name: "Keep" }));
		await expect(result).resolves.toBe(false);
		expect(onCancelClick).toHaveBeenCalledTimes(1);
	});

	it("does not run onCancelClick when Enter activates the focused cancel button", async () => {
		const user = userEvent.setup();
		renderHost();
		const onCancelClick = vi.fn();
		let result!: Promise<boolean>;
		act(() => { result = confirm({ title: "Ask", message: "m", confirmLabel: "OK", cancelLabel: "Keep", focusCancel: true, onCancelClick }); });
		await waitFor(() => expect(screen.getByRole("button", { name: "Keep" })).toHaveFocus());
		await user.keyboard("{Enter}");
		await expect(result).resolves.toBe(false);
		expect(onCancelClick).not.toHaveBeenCalled();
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

	it("uses custom labels when provided", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "T", message: "M", confirmLabel: "Yes", cancelLabel: "No" });
		});

		expect(await screen.findByRole("button", { name: "Yes" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "No" })).toBeInTheDocument();
	});

	it("renders and resolves a neutral alternative action", async () => {
		const user = userEvent.setup();
		renderHost();
		let result: Promise<boolean | string>;
		act(() => {
			result = confirm({
				title: "Branch Merged",
				message: "Choose what to do",
				confirmLabel: "Complete task",
				cancelLabel: "Not now",
				alternativeAction: { label: "Keep open", value: "keep" },
			});
		});

		expect(await screen.findByRole("button", { name: "Keep open" })).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Keep open" }));
		await expect(result!).resolves.toBe("keep");
	});

	it("renders outcome cards and ignores backdrop clicks when dismissal is disabled", async () => {
		const user = userEvent.setup();
		renderHost();
		let result: Promise<boolean | string>;
		act(() => {
			result = confirm({
				title: "The branch is in the base branch",
				message: "The merge is complete. Is the task complete too?",
				confirmLabel: "Complete task",
				cancelLabel: "Not now",
				alternativeAction: { label: "I’ll complete it myself", value: "manual" },
				outcomeCards: {
					kicker: "Branch merged",
					statusLabel: "Merged",
					statusValue: "feat/manual-completion",
					confirmDescription: "Move the task to Completed now.",
					cancelDescription: "Keep it open and ask again after the next merge.",
					alternativeDescription: "Keep it open and stop asking after merges.",
				},
				dismissOnBackdrop: false,
			});
		});

		expect(await screen.findByText("Branch merged")).toBeInTheDocument();
		expect(screen.getByText("Merged")).toBeInTheDocument();
		expect(screen.getByText("feat/manual-completion")).toBeInTheDocument();
		expect(screen.getByText("Move the task to Completed now.")).toBeInTheDocument();
		expect(screen.getByText("Keep it open and ask again after the next merge.")).toBeInTheDocument();
		expect(screen.getByText("Keep it open and stop asking after merges.")).toBeInTheDocument();

		const dialog = screen.getByRole("dialog");
		await user.click(dialog.parentElement!);
		expect(screen.getByRole("dialog")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Not now" }));
		await expect(result!).resolves.toBe(false);
	});

	it("shows the AI agent badge for agent-initiated confirms", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Agent asks", message: "M", agentInitiated: true, confirmLabel: "Confirm" });
		});

		expect(await screen.findByText("AI agent request")).toBeInTheDocument();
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

	it("still dismisses an ordinary confirm on a backdrop click", async () => {
		const user = userEvent.setup();
		renderHost();
		let result: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Plain ask", message: "M", confirmLabel: "Confirm" });
		});

		const dialog = await screen.findByRole("dialog");
		await user.click(dialog.parentElement!);

		await expect(result!).resolves.toBe(false);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("does not show the AI agent badge for regular confirms", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Plain", message: "M", confirmLabel: "Confirm" });
		});

		await screen.findByText("Plain");
		expect(screen.queryByText("AI agent request")).not.toBeInTheDocument();
	});

	it("focuses the cancel button for agent-initiated confirms", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Agent asks", message: "M", agentInitiated: true, confirmLabel: "Confirm", cancelLabel: "Keep session" });
		});

		const cancelBtn = await screen.findByRole("button", { name: "Keep session" });
		expect(cancelBtn).toHaveFocus();
	});

	it("focuses the cancel button when the caller makes it the safe default", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Restart?", message: "M", confirmLabel: "Restart now", cancelLabel: "Restart later", danger: true, focusCancel: true });
		});

		expect(await screen.findByRole("button", { name: "Restart later" })).toHaveFocus();
	});

	// A red confirm button inside otherwise-accent chrome reads as the ordinary
	// agent prompt. The danger tone has to reach the dialog's own frame, its
	// badge and the subject card, or the "don't destroy this by accident" signal
	// is only on the button the user is already reaching for.
	it("paints the whole dialog danger for tone: danger", async () => {
		renderHost();
		act(() => {
			void confirm({
				title: "Agent asks to cancel",
				message: "M",
				confirmLabel: "Cancel task",
				agentInitiated: true,
				danger: true,
				tone: "danger",
				info: { title: "Junk task" },
			});
		});

		const dialog = await screen.findByRole("dialog");
		expect(dialog.className).toContain("border-danger");
		expect(dialog.className).not.toContain("border-accent/40");
		expect(screen.getByRole("heading", { name: "Agent asks to cancel" }).className).toContain("text-danger");
		expect(screen.getByText("AI agent request").className).toContain("text-danger");
		expect(screen.getByText("Junk task").className).toContain("text-danger");
		expect(screen.getByTestId("confirm-accept").className).toContain("bg-danger");
	});

	it("keeps the accent chrome for an agent confirm with no danger tone", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Agent asks", message: "M", confirmLabel: "Confirm", agentInitiated: true });
		});

		const dialog = await screen.findByRole("dialog");
		expect(dialog.className).toContain("border-accent/40");
		expect(dialog.className).not.toContain("border-danger");
	});

	it("renders the info subject card with title and body", async () => {
		renderHost();
		act(() => {
			void confirm({
				title: "Agent asks",
				message: "M",
				confirmLabel: "Confirm",
				info: { title: "My important task", body: "Implementing the thing; almost done." },
			});
		});

		expect(await screen.findByText("My important task")).toBeInTheDocument();
		expect(screen.getByText("Implementing the thing; almost done.")).toBeInTheDocument();
	});

	it("opens an actionable info subject as a cancelled prompt", async () => {
		const user = userEvent.setup();
		const onOpen = vi.fn();
		renderHost();
		let result: Promise<boolean>;
		act(() => {
			result = confirm({
				title: "Branch merged",
				message: "Choose what to do",
				confirmLabel: "Confirm",
				info: { title: "Subtask to inspect", onClick: onOpen },
			});
		});

		await user.click(await screen.findByRole("button", { name: "Open task: Subtask to inspect" }));

		await expect(result!).resolves.toBe(false);
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(screen.queryByText("Branch merged")).not.toBeInTheDocument();
	});

	it("runs the subject's open action before closing, so a caller can withdraw its ask first", async () => {
		const user = userEvent.setup();
		const controller = new AbortController();
		const order: string[] = [];
		renderHost();
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({
				title: "Agent requests completion",
				message: "M",
				confirmLabel: "Complete task",
				agentInitiated: true,
				signal: controller.signal,
				info: { title: "Task to inspect", openHint: "Open the task without answering", onClick: () => { order.push("open"); controller.abort(); } },
			});
		});

		const title = await screen.findByRole("button", { name: "Open task: Task to inspect" });
		expect(title).toHaveAttribute("title", "Open the task without answering");
		await user.click(title);

		await expect(result.then((value) => { order.push("closed"); return value; })).resolves.toBe(false);
		expect(order).toEqual(["open", "closed"]);
		expect(controller.signal.aborted).toBe(true);
		expect(screen.queryByText("Agent requests completion")).not.toBeInTheDocument();
	});

	it("still closes when the subject's open action throws", async () => {
		const user = userEvent.setup();
		const onError = (e: ErrorEvent) => e.preventDefault();
		window.addEventListener("error", onError);
		renderHost();
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({
				title: "Asks",
				message: "M",
				confirmLabel: "Confirm",
				info: { title: "Broken link", onClick: () => { throw new Error("navigation failed"); } },
			});
		});
		await user.click(await screen.findByRole("button", { name: "Open task: Broken link" })).catch(() => {});
		await expect(result).resolves.toBe(false);
		window.removeEventListener("error", onError);
	});

	it("turns the task numbers in the title and message into links that leave the dialog open", async () => {
		const user = userEvent.setup();
		const openAsker = vi.fn();
		renderHost();
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({
				title: `Task #${taskLinkSlot("from", "1")} asks to complete task #${taskLinkSlot("target", "43")} on auto-merchant`,
				message: `The request comes from task #${taskLinkSlot("from", "1")} "Coordinate".`,
				confirmLabel: "Complete task",
				taskLinks: { from: { seq: 1, projectId: "p1", onOpen: openAsker, hint: "Opens behind" }, target: null },
			});
		});

		const heading = await screen.findByRole("heading");
		expect(heading).toHaveTextContent("Task #1 asks to complete task #43 on auto-merchant");
		// A slot with no link still reads as its number.
		expect(within(heading).queryByRole("button", { name: "Open task #43" })).not.toBeInTheDocument();
		const links = screen.getAllByRole("button", { name: "Open task #1" });
		expect(links).toHaveLength(2);
		expect(links[0]).toHaveAttribute("title", "Opens behind");
		await user.click(links[1]!);

		expect(openAsker).toHaveBeenCalledTimes(1);
		const settled = await Promise.race([result.then(() => "settled"), new Promise((r) => setTimeout(() => r("pending"), 20))]);
		expect(settled).toBe("pending");
		expect(heading).toBeInTheDocument();
	});

	it("opens the subject task from its #seq the same way as from its title", async () => {
		const user = userEvent.setup();
		const controller = new AbortController();
		const onClick = vi.fn(() => controller.abort());
		renderHost();
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({
				title: "Agent requests completion",
				message: "M",
				confirmLabel: "Complete task",
				signal: controller.signal,
				info: { title: "Task to inspect", seqLabel: "43", projectId: "p1", taskId: "t43", openHint: "Open without answering", onClick },
			});
		});

		const seq = await screen.findByRole("button", { name: "Open task #43" });
		expect(seq).toHaveTextContent("#43");
		expect(seq).toHaveAttribute("title", "Open without answering");
		await user.click(seq);

		expect(onClick).toHaveBeenCalledTimes(1);
		await expect(result).resolves.toBe(false);
	});

	it("renders the info card without a body when body is omitted", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Agent asks", message: "M", confirmLabel: "Confirm", info: { title: "Title only" } });
		});

		expect(await screen.findByText("Title only")).toBeInTheDocument();
	});

	it("renders the task identity row: seq, project, priority and labels", async () => {
		renderHost();
		act(() => {
			void confirm({
				title: "Agent asks",
				message: "M",
				confirmLabel: "Confirm",
				info: {
					title: "My important task",
					body: "Almost done.",
					seqLabel: "1159",
					projectName: "dev-3.0",
					priority: "P1",
					labels: [
						{ id: "l1", name: "Feature", color: "#84cc16" },
						{ id: "l2", name: "Polish", color: "#64748b" },
					],
				},
			});
		});

		expect(await screen.findByText("#1159")).toBeInTheDocument();
		expect(screen.getByText("dev-3.0")).toBeInTheDocument();
		expect(screen.getByText("P1")).toBeInTheDocument();
		expect(screen.getByText("Feature")).toBeInTheDocument();
		expect(screen.getByText("Polish")).toBeInTheDocument();
	});

	it("omits the identity row when only a title is given", async () => {
		renderHost();
		act(() => {
			void confirm({ title: "Agent asks", message: "M", confirmLabel: "Confirm", info: { title: "Just a title" } });
		});

		await screen.findByText("Just a title");
		// No seq badge means no leading-# metadata line rendered.
		expect(screen.queryByText(/^#/)).not.toBeInTheDocument();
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

		it("leaves the card readable for a board that is not sensitive", async () => {
			setStreamerMode(true);
			setSensitiveProjectIds(["p-secret"], true);
			renderHost();
			confirmAbout("p-open");
			expect((await screen.findByText("Secret task")).className).not.toContain("streamer-private");
			expect(screen.getByText("secret-board").className).not.toContain("streamer-private");
		});

		it("follows a streamer-mode toggle while the dialog is open", async () => {
			setSensitiveProjectIds(["p-secret"], true);
			renderHost();
			confirmAbout("p-secret");
			const title = await screen.findByText("Secret task");
			expect(title.className).not.toContain("streamer-private");
			act(() => setStreamerMode(true));
			expect(screen.getByText("Secret task").className).toContain("streamer-private");
			act(() => setStreamerMode(false));
			expect(screen.getByText("Secret task").className).not.toContain("streamer-private");
		});

		it("blurs the agent's reason note", async () => {
			setStreamerMode(true);
			setSensitiveProjectIds(["p-secret"], true);
			renderHost();
			act(() => {
				void confirm({
					title: "Agent asks", message: "M", confirmLabel: "Confirm",
					info: { title: "Secret task", projectId: "p-secret" },
					reason: { text: "Secret reason" },
				});
			});
			expect((await screen.findByText("Secret reason")).className).toContain("streamer-private");
		});

		it("blurs the merge dialog's branch name", async () => {
			setStreamerMode(true);
			setSensitiveProjectIds(["p-secret"], true);
			renderHost();
			act(() => {
				void confirm({
					title: "Merged", message: "M", confirmLabel: "Complete",
					info: { title: "Secret task", projectId: "p-secret" },
					outcomeCards: {
						kicker: "K", statusLabel: "Branch", statusValue: "fix/secret-branch",
						confirmDescription: "C", cancelDescription: "N", alternativeDescription: "A",
					},
				});
			});
			expect((await screen.findByText("fix/secret-branch")).className).toContain("streamer-private");
		});

		it("leaves the reason note and branch name readable for a board that is not sensitive", async () => {
			setStreamerMode(true);
			setSensitiveProjectIds(["p-secret"], true);
			renderHost();
			act(() => {
				void confirm({
					title: "Merged", message: "M", confirmLabel: "Complete",
					info: { title: "Open task", projectId: "p-open" },
					reason: { text: "Open reason" },
					outcomeCards: {
						kicker: "K", statusLabel: "Branch", statusValue: "fix/open-branch",
						confirmDescription: "C", cancelDescription: "N", alternativeDescription: "A",
					},
				});
			});
			expect((await screen.findByText("Open reason")).className).not.toContain("streamer-private");
			expect(screen.getByText("fix/open-branch").className).not.toContain("streamer-private");
		});

		it("does not blur anything while streamer mode is off", async () => {
			setSensitiveProjectIds(["p-secret"], true);
			renderHost();
			confirmAbout("p-secret");
			expect((await screen.findByText("Secret task")).className).not.toContain("streamer-private");
			expect(screen.getByText("Secret overview").className).not.toContain("streamer-private");
		});
	});

	it("traps focus inside the dialog (Tab does not escape)", async () => {
		const user = userEvent.setup();
		const outside = document.createElement("button");
		outside.textContent = "outside";
		document.body.appendChild(outside);

		renderHost();
		act(() => {
			void confirm({ title: "Trap me", message: "M", confirmLabel: "Confirm" });
		});

		const dialog = await screen.findByRole("dialog");
		expect(dialog.contains(document.activeElement)).toBe(true);

		for (let i = 0; i < 6; i++) {
			await user.tab();
			expect(dialog.contains(document.activeElement)).toBe(true);
			expect(document.activeElement).not.toBe(outside);
		}

		document.body.removeChild(outside);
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
		it("renders the dialog immediately with a pending line, then swaps in the result", async () => {
			renderHost();
			let release: (value: string | null) => void = () => {};
			const promise = new Promise<string | null>((resolve) => { release = resolve; });

			act(() => {
				void confirm({
					title: "Complete task?",
					message: "The worktree will be deleted.",
					confirmLabel: "Confirm",
					deferred: { pending: "Checking…", promise },
				});
			});

			// On screen before the check settles — that is the whole point.
			expect(await screen.findByText("Complete task?")).toBeInTheDocument();
			expect(screen.getByTestId("confirm-deferred")).toHaveTextContent("Checking…");

			await act(async () => { release("• 3 unpushed commits"); });

			expect(screen.getByTestId("confirm-deferred")).toHaveTextContent("3 unpushed commits");
		});

		it("drops the block entirely when the check resolves with null", async () => {
			renderHost();
			act(() => {
				void confirm({ title: "T", message: "m", confirmLabel: "Confirm", deferred: { pending: "Checking…", promise: Promise.resolve(null) } });
			});

			await screen.findByText("T");
			await act(async () => { await Promise.resolve(); });

			expect(screen.queryByTestId("confirm-deferred")).not.toBeInTheDocument();
		});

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

		it("ungates when the check rejects", async () => {
			renderHost();
			act(() => {
				void confirm({
					title: "Complete task?",
					message: "m",
					confirmLabel: "Confirm",
					deferred: {
						pending: "Checking…",
						unknown: "Could not check the branch.",
						promise: Promise.reject(new Error("git exploded")),
						gateConfirm: true,
					},
				});
			});

			await screen.findByText("Complete task?");
			await act(async () => { await Promise.resolve(); });

			expect(screen.getByTestId("confirm-accept")).toBeEnabled();
		});
	});

	it("closes immediately when the signal is already aborted", async () => {
		renderHost();
		const controller = new AbortController();
		controller.abort();

		let result: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Already resolved", message: "x", confirmLabel: "Confirm", signal: controller.signal });
		});

		await expect(result!).resolves.toBe(false);
		expect(screen.queryByText("Already resolved")).not.toBeInTheDocument();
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

	it("resolves true once the host is on screen", async () => {
		renderHost();
		await expect(whenConfirmHostMounted(1000)).resolves.toBe(true);
	});

	it("resolves true for a host that mounts a moment later", async () => {
		const waiting = whenConfirmHostMounted(2000);
		await act(async () => {
			await new Promise((r) => setTimeout(r, 80));
			renderHost();
		});
		await expect(waiting).resolves.toBe(true);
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
	it.each(["y", "Y", "n", "N", " "])("%j answers nothing", async (key) => {
		await ask(true);
		press(key);
		expect(screen.getByText("Close pane 2?")).toBeInTheDocument();
	});

	it("shows which key answers on each button", async () => {
		await ask(true);
		expect(screen.getByRole("button", { name: /Close pane/ })).toHaveTextContent("↵");
		expect(screen.getByRole("button", { name: /Cancel/ })).toHaveTextContent("Esc");
	});

	it("ignores other keys", async () => {
		await ask(true);
		press("x");
		expect(screen.getByText("Close pane 2?")).toBeInTheDocument();
	});

	// The browser turns Enter on a focused button into that button's click; the
	// dialog must not answer `true` over the top of it.
	it("leaves Enter to a button the user tabbed onto", async () => {
		const result = await ask(true);
		const cancel = screen.getByRole("button", { name: /Cancel/ });
		act(() => { cancel.focus(); });
		press("Enter");
		expect(screen.getByText("Close pane 2?")).toBeInTheDocument();
		await act(async () => { cancel.click(); });
		await expect(result()).resolves.toBe(false);
	});

	it("leaves Enter to a focused task-title link, which is a button too", async () => {
		renderHost();
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({ title: "Close pane 2?", confirmLabel: "Close pane", danger: true, keyboardChoice: true, message: `Pane of "${taskTitleSlot("s", "Old importer")}"`, taskLinks: { s: { seq: 5, projectId: "p1", onOpen: () => {} } } });
		});
		act(() => { screen.getByRole("button", { name: "Open task Old importer" }).focus(); });
		press("Enter");
		const settled = await Promise.race([result.then(() => "settled"), new Promise((r) => setTimeout(() => r("pending"), 20))]);
		expect(settled).toBe("pending");
	});

	it("answers nothing on Y while a button holds focus", async () => {
		await ask(true);
		act(() => { screen.getByRole("button", { name: /Cancel/ }).focus(); });
		press("y");
		expect(screen.getByText("Close pane 2?")).toBeInTheDocument();
	});

	it("leaves an ordinary dialog to its buttons", async () => {
		await ask(false);
		press("Enter");
		press("y");
		expect(screen.getByText("Close pane 2?")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Close pane" })).not.toHaveTextContent("↵");
	});
});

describe("confirm anchored to the clicked control", () => {
	it("opens as a popover with no dimmed backdrop and keeps the subject card", async () => {
		const anchor = document.createElement("button");
		document.body.appendChild(anchor);
		renderHost();
		let result: Promise<boolean>;
		act(() => {
			result = confirm({
				title: "Complete task?",
				message: "The worktree and branch will be deleted.",
				confirmLabel: "Complete task",
				anchor,
				info: { title: "Fix the thing", body: "Overview line", seqLabel: "68", projectName: "dev-3.0" },
			});
		});
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveAttribute("data-anchored", "true");
		expect(dialog.parentElement?.className).not.toContain("bg-black");
		expect(screen.getByText("Overview line")).toBeInTheDocument();
		expect(document.activeElement).toHaveTextContent("Cancel");
		await userEvent.setup().click(dialog.parentElement!);
		await expect(result!).resolves.toBe(false);
		anchor.remove();
	});

	it("hands focus back to the clicked control once it is enabled again", async () => {
		const anchor = document.createElement("button");
		anchor.disabled = true;
		document.body.appendChild(anchor);
		renderHost();
		let result: Promise<boolean>;
		act(() => { result = confirm({ title: "Complete task?", message: "m", confirmLabel: "Go", anchor }); });
		await screen.findByRole("dialog");
		// The app re-enables the control once the declined ask settles.
		void result!.then(() => { anchor.disabled = false; });
		await userEvent.setup().click(screen.getByRole("button", { name: "Cancel" }));
		await expect(result!).resolves.toBe(false);
		await act(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
		expect(document.activeElement).toBe(anchor);
		anchor.remove();
	});

	it("is a centred modal when the anchor has left the page", async () => {
		renderHost();
		act(() => { void confirm({ title: "Complete task?", message: "m", confirmLabel: "Go", anchor: document.createElement("button") }); });
		expect(await screen.findByRole("dialog")).not.toHaveAttribute("data-anchored");
	});

	const viewport = { width: window.innerWidth, height: window.innerHeight };
	function setViewport(width: number, height: number) {
		Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
		Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
	}
	afterEach(() => setViewport(viewport.width, viewport.height));

	it("re-places itself when the window resizes", async () => {
		setViewport(1000, 800);
		const anchor = document.createElement("button");
		anchor.getBoundingClientRect = () => ({ left: 100, top: 770, right: 120, bottom: 790, width: 20, height: 20 }) as DOMRect;
		document.body.appendChild(anchor);
		renderHost();
		act(() => { void confirm({ title: "Complete task?", message: "m", confirmLabel: "Go", anchor }); });
		const dialog = await screen.findByRole("dialog");
		expect(dialog.style.top).toBe("764px");
		act(() => {
			setViewport(1000, 1000);
			window.dispatchEvent(new Event("resize"));
		});
		expect(dialog.style.top).toBe("796px");
		anchor.remove();
	});

	it("sits below the anchor, else above, else beside it, and stays on screen", () => {
		const panel = { width: 300, height: 200 } as DOMRect;
		setViewport(1000, 800);
		const at = (left: number, top: number) => ({ left, top, right: left + 20, bottom: top + 20, height: 20 }) as DOMRect;
		expect(placeBesideAnchor(at(100, 100), panel)).toEqual({ top: 126, left: 100 });
		expect(placeBesideAnchor(at(100, 700), panel)).toEqual({ top: 494, left: 100 });
		expect(placeBesideAnchor(at(900, 100), panel).left).toBe(692);
		const short = { width: 300, height: 700 } as DOMRect;
		expect(placeBesideAnchor(at(100, 380), short)).toEqual({ top: 40, left: 126 });
		expect(placeBesideAnchor(at(900, 380), short).left).toBe(594);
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

	it("drops a click on the next request's parking task link that lands right after the swap", async () => {
		renderHost();
		const park = vi.fn();
		let first!: Promise<boolean>;
		act(() => {
			first = ask("Complete #1");
			void ask(`Task #${taskLinkSlot("from", "4")} asks`, { taskLinks: { from: { seq: 4, projectId: "p1", onOpen: park } } });
		});

		press("Complete");
		await expect(first).resolves.toBe(true);
		press("Open task #4");
		expect(park).not.toHaveBeenCalled();

		later();
		press("Open task #4");
		expect(park).toHaveBeenCalledTimes(1);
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

	it("drops a request answered elsewhere from the count, and moves on when it was the one on screen", async () => {
		renderHost();
		const shown = new AbortController();
		const waiting = new AbortController();
		let a!: Promise<boolean>;
		let b!: Promise<boolean>;
		act(() => {
			a = ask("Complete #1", { signal: shown.signal });
			b = ask("Complete #2", { signal: waiting.signal });
			void ask("Complete #3");
		});

		await act(async () => { waiting.abort(); });
		await expect(b).resolves.toBe(false);
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("1 of 2");

		await act(async () => { shown.abort(); });
		await expect(a).resolves.toBe(false);
		expect(screen.getByText("Complete #3")).toBeInTheDocument();
		expect(screen.queryByTestId("confirm-stack-pager")).toBeNull();
	});

	it("keeps a dialog the user asked for out of the stack: it waits for the stack to end", async () => {
		renderHost();
		let own!: Promise<boolean>;
		act(() => { void ask("Complete #1"); void ask("Complete #2"); });
		act(() => { own = confirm({ title: "Delete task", message: "Sure?", confirmLabel: "Delete" }); });
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("1 of 2");
		expect(screen.queryByText("Delete task")).toBeNull();

		press("Keep open");
		later();
		press("Keep open");
		expect(screen.getByText("Delete task")).toBeInTheDocument();
		press("Delete");
		await expect(own).resolves.toBe(true);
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

	it("takes ←/→ ahead of a viewer behind the dialog that listens in the capture phase", () => {
		const viewer = vi.fn((e: KeyboardEvent) => e.stopPropagation());
		window.addEventListener("keydown", viewer, true);
		try {
			renderHost();
			act(() => { void ask("Complete #1"); void ask("Complete #2"); });
			armKeyboard();
			act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", code: "ArrowRight", bubbles: true })); });
			expect(screen.getByText("Complete #2")).toBeInTheDocument();
			expect(viewer).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("keydown", viewer, true);
		}
	});

	it("never narrows the panel under the request being read when a wider one leaves the stack", async () => {
		renderHost();
		const merge = new AbortController();
		let first!: Promise<boolean>;
		act(() => {
			first = ask("Complete #1");
			void ask("Merged", { signal: merge.signal, outcomeCards: { kicker: "k", statusLabel: "s", statusValue: "v", confirmDescription: "c", cancelDescription: "x", alternativeDescription: "a" }, alternativeAction: { label: "Manual", value: "manual" } });
		});
		press("Next request");
		press("Previous request");
		expect(screen.getByRole("dialog").className).toContain("w-[34rem]");
		await act(async () => { merge.abort(); });
		expect(screen.getByText("Complete #1")).toBeInTheDocument();
		expect(screen.getByRole("dialog").className).toContain("w-[34rem]");
		later();
		press("Complete");
		await expect(first).resolves.toBe(true);
	});

	it("keeps the panel's width while a request is read: it widens only for the request it shows", () => {
		renderHost();
		act(() => { void ask("Complete #1"); });
		act(() => {
			void ask("Merged", { outcomeCards: { kicker: "k", statusLabel: "s", statusValue: "v", confirmDescription: "c", cancelDescription: "x", alternativeDescription: "a" }, alternativeAction: { label: "Manual", value: "manual" } });
		});
		expect(screen.getByRole("dialog").className).toContain("w-[26.25rem]");
		press("Next request");
		expect(screen.getByRole("dialog").className).toContain("w-[34rem]");
		press("Previous request");
		expect(screen.getByText("Complete #1")).toBeInTheDocument();
		expect(screen.getByRole("dialog").className).toContain("w-[34rem]");
	});

});
