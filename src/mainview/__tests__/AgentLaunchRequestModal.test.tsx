import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import type { AgentLaunchRequest, CodingAgent, GlobalSettings } from "../../shared/types";
import { I18nProvider } from "../i18n";
import { setSensitiveProjectIds } from "../sensitive-projects";
import { setStreamerMode } from "../streamer-mode";

// Only the fields the modal's default-resolution reads; the picker is stubbed.
const AGENTS = [
	{
		id: "builtin-claude",
		name: "Claude",
		command: "claude",
		defaultConfigId: "claude-auto",
		configurations: [
			{ id: "claude-auto", name: "Opus · auto", model: "claude-opus-4-8", permissionMode: "auto" },
			{ id: "claude-plan", name: "Opus · plan", model: "claude-opus-4-8", permissionMode: "plan" },
		],
	},
] as unknown as CodingAgent[];

const SETTINGS = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-auto", favorites: [] } as unknown as GlobalSettings;

vi.mock("../rpc", () => ({
	api: {
		request: {
			getAgents: vi.fn(() => Promise.resolve(AGENTS)),
			getUnsavedWork: vi.fn(() => Promise.resolve({})),
			getGlobalSettings: vi.fn(() => Promise.resolve(SETTINGS)),
			checkAgentAvailability: vi.fn(() => Promise.resolve([
				{ agentId: "builtin-claude", installed: true },
			])),
			updateGlobalSettings: vi.fn(() => Promise.resolve(SETTINGS)),
			// Reached by the picker's account pill; a missing method throws
			// synchronously inside its effect and tears the whole tree down.
			listAgentAccounts: vi.fn(() => Promise.resolve({ agents: [] })),
			getAgentRateLimits: vi.fn(() => Promise.resolve(null)),
			updateAgentLaunchChoice: vi.fn(() => Promise.resolve(undefined)),
			// The dialog reports itself on screen so the bun side restarts the
			// countdown; it answers with the deadline the timer will really use.
			markAgentRequestShown: vi.fn(() => Promise.resolve({ autoApproveAt: null })),
			// Cancels the bun-side timer once the user takes the dialog over.
			holdAgentLaunchAutoApprove: vi.fn(() => Promise.resolve(undefined)),
			// Reached by MemoryPressureBanner, which scales its forecast with the
			// variant count; null = no pressure, so the banner renders nothing.
			getSystemMemory: vi.fn(() => Promise.resolve(null)),
			setTaskPriority: vi.fn(() => Promise.resolve([])),
			resolveTaskPrRef: vi.fn(() => Promise.resolve({ kind: "task", taskId: "task-1", projectId: "proj-1", projectName: "dev-3.0", seq: 7, title: "Fix the parser", status: "todo" })),
		},
	},
}));

// The Provider→Model→Mode cascade is a shared launch-surface component with its
// own coverage; stub it so these tests assert the dialog's contract (who asked,
// which task, what the answer carries) instead of re-testing the picker.
let pickerHooks: {
	onChange?: (next: { agentId: string | null; configId: string | null }) => void;
	onAccountChange?: (accountId: string | null | undefined) => void;
	onThinkingLevelChange?: (level: string | null | undefined) => void;
	taskThinkingLevel?: string | null;
} = {};
vi.mock("../components/AgentConfigPicker", () => ({
	default: (props: {
		onChange?: (next: { agentId: string | null; configId: string | null }) => void;
		onAccountChange?: (accountId: string | null | undefined) => void;
		onThinkingLevelChange?: (level: string | null | undefined) => void;
		taskThinkingLevel?: string | null;
	}) => {
		pickerHooks = { onChange: props.onChange, onAccountChange: props.onAccountChange, onThinkingLevelChange: props.onThinkingLevelChange, taskThinkingLevel: props.taskThinkingLevel };
		return <div data-testid="agent-config-picker" />;
	},
}));

// The account pill has its own suite; this stub shows the value and offers one pick.
const dev3Blocked = vi.hoisted(() => ({ value: false, rows: [] as unknown[] }));
vi.mock("../harness/use-dev3-launch", () => ({
	useDev3LaunchBlocked: (rows: unknown[]) => {
		dev3Blocked.rows = rows;
		return dev3Blocked.value;
	},
}));
vi.mock("../components/AgentAccountIndicator", () => ({
	default: ({ value, onSelect, allowAuto }: { value?: string | null; onSelect?: (id: string | null) => void; allowAuto?: boolean }) => (
		<button type="button" data-testid="account-pill" data-allow-auto={String(allowAuto)} onClick={() => onSelect?.("acct-2")}>
			{value === undefined ? "default" : value === null ? "system" : value}
		</button>
	),
}));

import AgentLaunchRequestModal from "../components/AgentLaunchRequestModal";
import { api } from "../rpc";

import { setDialogKeyboardGuardClock } from "../utils/dialog-keyboard-guard";

/** The asker line; its `#3` is a link, so the text spans elements. */
const askedByTask3 = (_: string, el: Element | null) => el?.tagName === "P" && /Asked by task #3/.test(el.textContent ?? "");

function makeRequest(overrides?: Partial<AgentLaunchRequest>): AgentLaunchRequest {
	return {
		requestId: "req-1",
		taskId: "task-1",
		projectId: "proj-1",
		taskTitle: "Fix the parser",
		targetStatus: "in-progress",
		scratch: false,
		requesterSeq: 3,
		requesterTitle: "Asking task",
		defaultPriority: "P2",
		canAddVariants: true,
		autoApproveAt: null,
		subject: {
			seqLabel: "7",
			projectName: "dev-3.0",
			priority: "P2",
			labels: [],
			overview: "Parser drops trailing commas",
		},
		...overrides,
	};
}

function renderModal(request = makeRequest(), shownDeadline: number | null = request.autoApproveAt ?? null) {
	// What the host answers when the dialog says it is on screen: by default the deadline it was pushed with.
	vi.mocked(api.request.markAgentRequestShown).mockResolvedValue({ autoApproveAt: shownDeadline });
	const onRespond = vi.fn();
	const { unmount } = render(
		<I18nProvider>
			<AgentLaunchRequestModal request={request} onRespond={onRespond} />
		</I18nProvider>,
	);
	return { onRespond, unmount };
}

describe("AgentLaunchRequestModal", () => {
	beforeEach(() => vi.clearAllMocks());

	const claudeResume = (extra: Partial<NonNullable<AgentLaunchRequest["resume"]>> = {}) => makeRequest({
		canAddVariants: false,
		resume: { panes: [{ agentId: "builtin-claude", configId: "claude-plan", sessionId: "s1", agentCmd: "claude", accountId: "acct-1" }], ...extra },
	});

	it("preselects the account the asking agent requested and answers with it", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(claudeResume({ accountId: null }));
		expect(await screen.findByTestId("account-pill")).toHaveTextContent("system");
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, { variants: [], resumeAccountId: null });
	});

	it("lets a resume through when the agent list never loads, keeping the saved account and saying why", async () => {
		// A remote socket that drops mid-request rejects both reads; the dialog must not wait forever.
		vi.mocked(api.request.getAgents).mockRejectedValueOnce(new Error("RPC connection closed (code 1006)"));
		vi.mocked(api.request.getGlobalSettings).mockRejectedValueOnce(new Error("RPC connection closed (code 1006)"));
		const user = userEvent.setup();
		const { onRespond } = renderModal(claudeResume());
		const accept = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		expect(await screen.findByTestId("agent-launch-load-failed")).toHaveTextContent("Couldn’t load the account list");
		expect(screen.queryByTestId("account-pill")).not.toBeInTheDocument();
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, undefined);
	});

	it("shows a hibernate request with what survives, no agent choice, and its own countdown", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({
			canAddVariants: false,
			autoApproveAt: Date.now() + 5 * 60_000,
			sessionAction: { kind: "hibernate", paneCount: 2 },
		}));
		expect(await screen.findByRole("heading", { name: "Agent wants to hibernate this task" })).toBeInTheDocument();
		const body = screen.getByTestId("agent-launch-session-action");
		expect(body).toHaveTextContent("the terminal scrollback is not");
		expect(body).toHaveTextContent("This task is running 2 agents");
		expect(screen.getByTestId("agent-launch-countdown")).toHaveTextContent(/Hibernates on its own in (5:00|4:59)/);
		expect(screen.queryByTestId("agent-config-picker")).not.toBeInTheDocument();
		expect(screen.queryByTestId("agent-launch-add-variant")).not.toBeInTheDocument();
		const accept = screen.getByTestId("agent-launch-accept");
		expect(accept).toHaveTextContent("Hibernate");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, undefined);
	});

	it("names the asking task and the task to be launched", async () => {
		renderModal();

		expect(await screen.findByText(askedByTask3)).toBeInTheDocument();
		expect(screen.getByText("Fix the parser")).toBeInTheDocument();
		expect(screen.getByText("Parser drops trailing commas")).toBeInTheDocument();
		// Identity row: which board this task lives on.
		expect(screen.getByText("#7")).toBeInTheDocument();
		expect(screen.getByText("dev-3.0")).toBeInTheDocument();
	});

	it("autofocuses Decline so muscle memory cannot rubber-stamp the launch", async () => {
		renderModal();
		await waitFor(() => expect(screen.getByRole("button", { name: "Decline" })).toHaveFocus());
	});

	it("answers with the picked agent and config on Launch", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		const launch = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, {
			variants: [{ agentId: "builtin-claude", configId: "claude-auto" }],
			priority: "P2",
		});
	});

	it("starts on the requester's suggested agent/config instead of the global default (issue #1911)", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ suggested: { agentId: "builtin-claude", configId: "claude-plan" } }));

		const launch = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, {
			variants: [{ agentId: "builtin-claude", configId: "claude-plan" }],
			priority: "P2",
		});
	});

	it("sends no Claude login with an agent AWS pays for, where the picker cannot show it", async () => {
		vi.mocked(api.request.getAgents).mockResolvedValueOnce([{ ...AGENTS[0], id: "bedrock", baseCommand: "claude", llmProvider: "bedrock" }] as never);
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ coordinator: true, suggested: { agentId: "bedrock", configId: "claude-plan|geo=eu", accountId: "acct-1" } }));
		await user.click(await screen.findByTestId("agent-launch-add-variant"));
		await user.click(screen.getByTestId("agent-launch-accept"));

		const row = { agentId: "bedrock", configId: "claude-plan|geo=eu" };
		expect(onRespond).toHaveBeenCalledWith(true, { variants: [row, row], priority: "P2" });
	});

	it("answers with a refusal on Decline, carrying no launch choice", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		await user.click(await screen.findByRole("button", { name: "Decline" }));

		expect(onRespond).toHaveBeenCalledWith(false);
	});

	// A blocked CLI is waiting on this answer, and the dialog can arrive while the
	// user is clicking somewhere else entirely. Dismissing it as a decline threw
	// away launches the user never even read.
	it("stays open on a click outside, leaving the request unanswered", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		const backdrop = (await screen.findByRole("dialog")).parentElement!;
		await user.click(backdrop);

		expect(screen.getByRole("dialog")).toBeInTheDocument();
		expect(onRespond).not.toHaveBeenCalled();
	});
});

describe("AgentLaunchRequestModal — auto-approve countdown", () => {
	// These assert on call counts, and the module-level mocks are shared.
	beforeEach(() => vi.clearAllMocks());

	it("keeps counting down while nobody touches the dialog", async () => {
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		// Mount, autofocus and the picker's own effects are not user activity.
		await screen.findByTestId("agent-launch-countdown");
		await waitFor(() => expect(screen.getByTestId("agent-launch-accept")).toBeEnabled());
		expect(api.request.holdAgentLaunchAutoApprove).not.toHaveBeenCalled();
	});

	it("stops the countdown for good on the first click inside the dialog", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		await user.click(await screen.findByText("Fix the parser"));

		// The timer that launches lives in bun — hiding the countdown is not enough.
		expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" });
		expect(screen.queryByTestId("agent-launch-countdown")).toBeNull();
		expect(await screen.findByTestId("agent-launch-held")).toHaveTextContent("Waiting for your answer");
		expect(onRespond).not.toHaveBeenCalled();
	});

	// seq 2165: the request lands while the user types elsewhere. Their next keys
	// must neither decline nor launch, yet still hold the countdown.
	it("keys typed right after it appears answer nothing but hold the countdown", async () => {
		setDialogKeyboardGuardClock(() => 1_000);
		try {
			const user = userEvent.setup();
			const { onRespond } = renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));
			await waitFor(() => expect(screen.getByRole("button", { name: "Decline" })).toHaveFocus());
			await user.keyboard(" {Enter}{Escape}{Tab}{Enter}");
			expect(onRespond).not.toHaveBeenCalled();
			expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" });
		} finally {
			setDialogKeyboardGuardClock(null);
		}
	});

	it("does not let a late deadline from markAgentRequestShown revive a held countdown", async () => {
		// The re-arm answer can land after the user has already taken over: the
		// dialog reports itself on screen on mount, and the reply is a round trip.
		let land!: (value: { autoApproveAt: number | null }) => void;
		vi.mocked(api.request.markAgentRequestShown).mockReturnValueOnce(
			new Promise((resolve) => { land = resolve; }),
		);
		const user = userEvent.setup();
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));

		await user.click(await screen.findByText("Fix the parser"));
		land({ autoApproveAt: Date.now() + 5 * 60_000 });

		await screen.findByTestId("agent-launch-held");
		expect(screen.queryByTestId("agent-launch-countdown")).toBeNull();
	});

	it("shows no countdown when the host stopped it while the dialog was away, and says it waits for an answer", async () => {
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }), null);

		expect(await screen.findByTestId("agent-launch-held")).toHaveTextContent("Waiting for your answer");
		expect(screen.queryByTestId("agent-launch-countdown")).toBeNull();
	});

	it("counts down again when a CLI comes back, and reports a touch made while the countdown was stopped", async () => {
		const user = userEvent.setup();
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));
		await screen.findByTestId("agent-launch-countdown");
		const change = (autoApproveAt: number | null) => act(() => {
			window.dispatchEvent(new CustomEvent("rpc:agentLaunchCountdownChanged", { detail: { requestId: "req-1", autoApproveAt } }));
		});

		change(null);
		expect(screen.queryByTestId("agent-launch-countdown")).toBeNull();
		change(Date.now() + 60_000);
		expect(screen.getByTestId("agent-launch-countdown")).toBeInTheDocument();
		change(null);
		await user.click(screen.getByText("Fix the parser"));
		// Without this report the next retry would start a countdown under the user's hands.
		expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" });
	});

	it("stops its countdown when another window takes the request over", async () => {
		renderModal(makeRequest({ autoApproveAt: Date.now() + 5 * 60_000 }));
		await screen.findByTestId("agent-launch-countdown");

		window.dispatchEvent(new CustomEvent("rpc:agentLaunchAutoApproveHeld", { detail: { requestId: "req-1" } }));

		await waitFor(() => expect(screen.queryByTestId("agent-launch-countdown")).toBeNull());
		expect(screen.getByTestId("agent-launch-held")).toBeInTheDocument();
	});
});

describe("AgentLaunchRequestModal — variants", () => {
	it("approves ONE task when the user never touches the variant control", async () => {
		// The whole point of the default: someone who just wants to say yes must
		// not end up with three worktrees.
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		const launch = await screen.findByTestId("agent-launch-accept");
		await waitFor(() => expect(launch).toBeEnabled());
		expect(launch).toHaveTextContent("Launch");
		expect(screen.queryByLabelText("Variant 1")).toBeNull();
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({
			variants: [{ agentId: "builtin-claude", configId: "claude-auto" }],
		}));
	});

	it("hands back one variant per row the user added, and says so on the button", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();

		const add = await screen.findByTestId("agent-launch-add-variant");
		await user.click(add);
		await user.click(add);

		// Numbered rows only appear once there is more than one to tell apart.
		expect(await screen.findByLabelText("Variant 1")).toBeInTheDocument();
		expect(screen.getByLabelText("Variant 3")).toBeInTheDocument();

		const launch = screen.getByTestId("agent-launch-accept");
		expect(launch).toHaveTextContent("Launch 3 variants");
		await user.click(launch);

		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({
			variants: [
				{ agentId: "builtin-claude", configId: "claude-auto" },
				{ agentId: "builtin-claude", configId: "claude-auto" },
				{ agentId: "builtin-claude", configId: "claude-auto" },
			],
		}));
	});

	it("clears the previous harness's account when switching harnesses in a single tick (Claude → Codex and Codex → Claude)", async () => {
		const { act } = await import("@testing-library/react");
		const user = userEvent.setup();
		const cases = [
			{
				initial: { agentId: "builtin-claude", configId: "claude-auto" },
				oldAccount: "b3cc59f4-d5b7-46c0-98d6-a3ea71ae1d53",
				next: { agentId: "builtin-codex", configId: "codex-astra" },
			},
			{
				initial: { agentId: "builtin-codex", configId: "codex-astra" },
				oldAccount: "codex-acct-1",
				next: { agentId: "builtin-claude", configId: "claude-auto" },
			},
		];
		for (const { initial, oldAccount, next } of cases) {
			const { onRespond, unmount } = renderModal(makeRequest({
				canAddVariants: false,
				spawn: { choice: initial, prompt: "Review", handoff: false },
			}));
			const launch = await screen.findByTestId("agent-launch-accept");
			await waitFor(() => expect(launch).toBeEnabled());

			// First pick an account for the initial harness, then switch harness the
			// exact way AgentConfigPicker does: onAccountChange(undefined) followed
			// synchronously by onChange(next) in the same render.
			act(() => {
				pickerHooks.onAccountChange?.(oldAccount);
			});
			act(() => {
				pickerHooks.onAccountChange?.(undefined);
				pickerHooks.onChange?.(next);
			});

			await user.click(launch);
			expect(onRespond).toHaveBeenCalledWith(true, { variants: [next] });
			expect(onRespond.mock.calls[0][1].variants[0]).not.toHaveProperty("accountId");
			unmount();
		}
	});

	it("blurs the reason, the spawn prompt and its tab for a task on a sensitive board", async () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["proj-1"], true);
		try {
			const choice = { agentId: "builtin-claude", configId: "claude-plan", accountId: null };
			renderModal(makeRequest({ reason: { text: "Secret reason" }, spawn: { choice, prompt: "Secret prompt", handoff: false, window: "Secret tab" } }));
			expect((await screen.findByText("Secret reason")).className).toContain("streamer-private");
			expect(screen.getByText("Secret prompt").className).toContain("streamer-private");
			expect(screen.getByText("Opens in a separate tab: Secret tab").className).toContain("streamer-private");
			expect(screen.getByText(/Asking task/).closest("p")?.className).toContain("streamer-private");
		} finally {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		}
	});
});

describe("AgentLaunchRequestModal — dev3", () => {
	const DEV3 = { id: "builtin-dev3", name: "dev3", baseCommand: "", configurations: [{ id: "dev3-never-ask", name: "Never ask" }], defaultConfigId: "dev3-never-ask" };
	beforeEach(() => {
		vi.clearAllMocks();
		dev3Blocked.value = false;
		vi.mocked(api.request.getAgents).mockResolvedValueOnce([...AGENTS, DEV3] as never);
		vi.mocked(api.request.getGlobalSettings).mockResolvedValueOnce({
			...SETTINGS, experimentalOwnHarness: true, defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes",
		} as never);
	});

	it("launches a review in exactly the mode the host proposes", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal(makeRequest({
			foreignCode: true, suggested: { agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/demo" },
		}));
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({
			variants: [{ agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/demo" }],
		}));
	});

	it("sends the effort picked in the row with the launch (review 2680 S2)", async () => {
		const user = userEvent.setup();
		const { onRespond } = renderModal();
		const accept = screen.getByTestId("agent-launch-accept");
		await waitFor(() => expect(accept).toBeEnabled());
		act(() => pickerHooks.onThinkingLevelChange?.("high"));
		await user.click(accept);
		expect(onRespond).toHaveBeenCalledWith(true, expect.objectContaining({ variants: [{ agentId: "builtin-dev3", configId: "dev3-ask-changes", harnessThinkingLevel: "high" }] }));
	});

	it("blocks approval and holds the countdown while a dev3 row has no signed-in account (review-2583 W5)", async () => {
		dev3Blocked.value = true;
		renderModal(makeRequest({ autoApproveAt: Date.now() + 60_000 }));
		await waitFor(() => expect(api.request.holdAgentLaunchAutoApprove).toHaveBeenCalledWith({ requestId: "req-1" }));
		expect(screen.getByTestId("agent-launch-accept")).toBeDisabled();
	});
});

