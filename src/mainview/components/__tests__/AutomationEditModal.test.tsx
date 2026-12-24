import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Automation, Project } from "../../../shared/types";
import { DEFAULT_AGENTS } from "../../../shared/types";
import { withDev3Agent } from "../../../shared/dev3-agent";
import { I18nProvider } from "../../i18n";

const { ACCOUNTS, MODEL_OPTION } = vi.hoisted(() => ({
	ACCOUNTS: { defaultId: "acc-1", accounts: [{ id: "acc-1", label: "Synthetic", createdAt: 1, signIns: [{ provider: "anthropic", type: "oauth" }] }] },
	MODEL_OPTION: { provider: "anthropic", id: "claude-opus-5-6", name: "Claude Opus 5.6", isDefault: true, thinkingLevels: ["low", "medium", "high"] },
}));

vi.mock("../../rpc", () => ({
	api: {
		request: {
			createAutomation: vi.fn(() => Promise.resolve()),
			updateAutomation: vi.fn(() => Promise.resolve()),
			getAgents: vi.fn(() => Promise.resolve([])),
			checkAgentAvailability: vi.fn(() => Promise.resolve([])),
			getGlobalSettings: vi.fn(() => Promise.resolve({})),
			checkAutomationLaunch: vi.fn(),
			getModelCatalog: vi.fn(() => Promise.resolve(null)),
			getLiveModels: vi.fn(() => Promise.resolve(null)),
			getUnavailableModels: vi.fn(() => Promise.resolve(null)),
			listAgentAccounts: vi.fn(() => Promise.resolve(null)),
			listHarnessAccounts: vi.fn(() => Promise.resolve(ACCOUNTS)),
			listHarnessModels: vi.fn(() => Promise.resolve([MODEL_OPTION])),
			previewHarnessAutoAccount: vi.fn(() => new Promise(() => {})),
		},
	},
	isElectrobun: true,
}));

import { api } from "../../rpc";
import AutomationEditModal from "../AutomationEditModal";

const project: Project = {
	id: "proj-1",
	name: "Test",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2026-01-01T00:00:00Z",
};

const weeklyAutomation: Automation = {
	id: "auto-1",
	projectId: "proj-1",
	name: "Friday report",
	prompt: "Write the report.",
	rrule: "FREQ=WEEKLY;BYDAY=FR;BYHOUR=17;BYMINUTE=0",
	timezone: "UTC",
	agentId: null,
	configId: null,
	enabled: true,
	catchUp: "skip",
	createdAt: "2026-01-01T00:00:00Z",
	updatedAt: "2026-01-01T00:00:00Z",
	nextRunAt: null,
	runs: [],
};

function renderCreate() {
	return render(
		<I18nProvider>
			<AutomationEditModal project={project} automation={null} onClose={() => {}} onSaved={() => {}} />
		</I18nProvider>,
	);
}

async function fillNameAndPrompt(user: ReturnType<typeof userEvent.setup>) {
	await user.type(screen.getByLabelText("Name"), "My automation");
	await user.type(screen.getByLabelText(/Prompt/), "Do the thing.");
}

// The default timezone is the host machine's, so pin it for deterministic presets.
async function setTimezone(user: ReturnType<typeof userEvent.setup>, tz: string) {
	const input = screen.getByLabelText(/Timezone/);
	await user.clear(input);
	await user.type(input, tz);
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("AutomationEditModal — daily day picker", () => {
	it("defaults to Daily with all days selected and saves FREQ=DAILY", async () => {
		const user = userEvent.setup();
		renderCreate();
		await fillNameAndPrompt(user);

		// All seven weekday chips start pressed (= every day).
		for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
			expect(screen.getByRole("button", { name: day }).getAttribute("aria-pressed")).toBe("true");
		}

		await user.click(screen.getByRole("button", { name: "Create" }));
		expect(api.request.createAutomation).toHaveBeenCalledWith(
			expect.objectContaining({ rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0" }),
		);
	});

	it("the Weekdays preset saves a Mon–Fri weekly rule (Western timezone)", async () => {
		const user = userEvent.setup();
		renderCreate();
		await fillNameAndPrompt(user);
		await setTimezone(user, "Europe/Berlin");

		await user.click(screen.getByRole("button", { name: "Weekdays" }));
		expect(screen.getByRole("button", { name: "Sat" }).getAttribute("aria-pressed")).toBe("false");
		expect(screen.getByRole("button", { name: "Sun" }).getAttribute("aria-pressed")).toBe("false");

		await user.click(screen.getByRole("button", { name: "Create" }));
		expect(api.request.createAutomation).toHaveBeenCalledWith(
			expect.objectContaining({ rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0" }),
		);
	});

	it("uses the Israeli work week (Sun–Thu) when the timezone is Asia/Jerusalem", async () => {
		const user = userEvent.setup();
		renderCreate();
		await fillNameAndPrompt(user);
		await setTimezone(user, "Asia/Jerusalem");

		await user.click(screen.getByRole("button", { name: "Weekdays" }));
		// Sun–Thu are work days; Fri–Sat are the weekend.
		for (const day of ["Sun", "Mon", "Tue", "Wed", "Thu"]) {
			expect(screen.getByRole("button", { name: day }).getAttribute("aria-pressed")).toBe("true");
		}
		for (const day of ["Fri", "Sat"]) {
			expect(screen.getByRole("button", { name: day }).getAttribute("aria-pressed")).toBe("false");
		}

		await user.click(screen.getByRole("button", { name: "Create" }));
		expect(api.request.createAutomation).toHaveBeenCalledWith(
			expect.objectContaining({ rrule: "FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH;BYHOUR=9;BYMINUTE=0" }),
		);
	});

	it("the Weekend preset is Fri–Sat under Asia/Jerusalem", async () => {
		const user = userEvent.setup();
		renderCreate();
		await fillNameAndPrompt(user);
		await setTimezone(user, "Asia/Jerusalem");

		await user.click(screen.getByRole("button", { name: "Weekend" }));
		await user.click(screen.getByRole("button", { name: "Create" }));
		expect(api.request.createAutomation).toHaveBeenCalledWith(
			expect.objectContaining({ rrule: "FREQ=WEEKLY;BYDAY=FR,SA;BYHOUR=9;BYMINUTE=0" }),
		);
	});

	it("disables Save when no day is selected", async () => {
		const user = userEvent.setup();
		renderCreate();
		await fillNameAndPrompt(user);

		// Deselect every day.
		for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
			await user.click(screen.getByRole("button", { name: day }));
		}
		expect(screen.getByText("Pick at least one day.")).toBeTruthy();
		expect((screen.getByRole("button", { name: "Create" }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("opens an existing weekly rule under the Daily tab with its days lit", () => {
		render(
			<I18nProvider>
				<AutomationEditModal project={project} automation={weeklyAutomation} onClose={() => {}} onSaved={() => {}} />
			</I18nProvider>,
		);
		// No separate Weekly tab exists anymore.
		expect(screen.queryByRole("button", { name: "Weekly" })).toBeNull();
		expect(screen.getByRole("button", { name: "Fri" }).getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByRole("button", { name: "Mon" }).getAttribute("aria-pressed")).toBe("false");
	});
});

describe("AutomationEditModal — completion", () => {
	it("asks before completing by default", async () => {
		const user = userEvent.setup();
		renderCreate();
		await fillNameAndPrompt(user);

		await user.click(screen.getByRole("button", { name: "Create" }));

		expect(api.request.createAutomation).toHaveBeenCalledWith(expect.objectContaining({ selfCompletion: false }));
	});

	it("saves self-completion and warns about it once chosen", async () => {
		const user = userEvent.setup();
		renderCreate();
		await fillNameAndPrompt(user);

		await user.click(screen.getByLabelText("When the work is done"));
		await user.click(await screen.findByRole("option", { name: "The agent completes the task itself" }));
		expect(await screen.findByText(/No approval dialog/)).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Create" }));
		expect(api.request.createAutomation).toHaveBeenLastCalledWith(expect.objectContaining({ selfCompletion: true }));
	});

	it("opens an opted-in automation with self-completion selected", () => {
		render(
			<I18nProvider>
				<AutomationEditModal project={project} automation={{ ...weeklyAutomation, selfCompletion: true }} onClose={() => {}} onSaved={() => {}} />
			</I18nProvider>,
		);
		expect(screen.getByText(/No approval dialog/)).toBeInTheDocument();
	});
});

const DEV3_MODEL = "dev3-ask-changes|model=anthropic/claude-opus-5-6";

describe("AutomationEditModal — who runs it", () => {
	const onDev3 = { agentId: "builtin-dev3", configId: DEV3_MODEL, block: null, accountId: "acc-1", payer: "subscription" as const };

	function renderEdit(over: Partial<Automation> = {}) {
		return render(
			<I18nProvider>
				<AutomationEditModal project={project} automation={{ ...weeklyAutomation, ...over }} onClose={() => {}} onSaved={() => {}} />
			</I18nProvider>,
		);
	}
	const saved = () => vi.mocked(api.request.updateAutomation).mock.calls[0][0];

	beforeEach(() => {
		vi.mocked(api.request.getAgents).mockResolvedValue(withDev3Agent(DEFAULT_AGENTS) as never);
		vi.mocked(api.request.checkAutomationLaunch).mockResolvedValue(onDev3);
	});

	it("starts a new automation on the default agent and names it", async () => {
		const user = userEvent.setup();
		renderCreate();
		await waitFor(() => expect(screen.getByTestId("automation-agent-now")).toHaveTextContent("Runs use dev3 Agent · Claude Opus 5.6 · Ask before changes."));
		await fillNameAndPrompt(user);
		await user.click(screen.getByRole("button", { name: "Create" }));
		expect(api.request.createAutomation).toHaveBeenCalledWith(expect.objectContaining({ agentId: null, defaultAgent: "launch" }));
	});

	it("calls an old default the terminal default, and keeps it on Save", async () => {
		const user = userEvent.setup();
		renderEdit();
		expect(screen.getByLabelText("Agent")).toHaveTextContent("Terminal default agent");
		await user.click(screen.getByRole("button", { name: "Save" }));
		expect(saved()).toMatchObject({ agentId: null, configId: null, defaultAgent: undefined });
	});

	it("does not offer the terminal default to a new automation", async () => {
		const user = userEvent.setup();
		renderCreate();
		await user.click(screen.getByLabelText("Agent"));
		expect(screen.queryByRole("option", { name: "Terminal default agent" })).toBeNull();
	});

	it("moves an old automation to the real default when the user picks it", async () => {
		const user = userEvent.setup();
		renderEdit();
		await user.click(screen.getByLabelText("Agent"));
		await user.click(await screen.findByRole("option", { name: "Default agent" }));
		await user.click(screen.getByRole("button", { name: "Save" }));
		expect(saved()).toMatchObject({ agentId: null, defaultAgent: "launch" });
	});

	it("offers dev3 Agent with mode, model, account and effort, and saves the pick", async () => {
		const user = userEvent.setup();
		renderEdit({ defaultAgent: "launch" });
		await screen.findByText(/Runs use dev3 Agent/);
		await user.click(screen.getByLabelText("Agent"));
		await user.click(await screen.findByRole("option", { name: "Choose for this automation" }));
		await user.click(await screen.findByLabelText("Effort"));
		await user.click(await screen.findByRole("option", { name: "High" }));
		expect(screen.getByTestId("dev3-account-field")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Save" }));
		expect(saved()).toMatchObject({ agentId: "builtin-dev3", configId: DEV3_MODEL, launch: { agentId: "builtin-dev3", configId: DEV3_MODEL, harnessThinkingLevel: "high" } });
	});

	it("says why a run would not start", async () => {
		vi.mocked(api.request.checkAutomationLaunch).mockResolvedValue({ ...onDev3, block: { reason: "signed-out" } });
		renderEdit({ defaultAgent: "launch" });
		expect(await screen.findByTestId("automation-agent-blocked")).toHaveTextContent("its dev3 account is signed out");
	});

	it("saves the consent to an API key only when it is ticked", async () => {
		vi.mocked(api.request.checkAutomationLaunch).mockResolvedValue({ ...onDev3, block: { reason: "payment" }, payer: "api" });
		const user = userEvent.setup();
		renderEdit({ defaultAgent: "launch" });
		const consent = await screen.findByRole("checkbox", { name: /API key/ });
		expect(consent).not.toBeChecked();
		await user.click(consent);
		await user.click(screen.getByRole("button", { name: "Save" }));
		expect(saved().apiKeyAccountId).toBe("acc-1");
	});
});
