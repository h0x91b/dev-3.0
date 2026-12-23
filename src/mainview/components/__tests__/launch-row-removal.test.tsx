import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentLaunchRequest, CodingAgent, GlobalSettings, LaunchVariant, Project, Task } from "../../../shared/types";
import { DEV3_AGENT } from "../../../shared/dev3-agent";

const mocks = vi.hoisted(() => ({
	spawnVariants: vi.fn(),
	getAgentLiveModels: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessAccounts: vi.fn(),
	getAgents: vi.fn(),
	getGlobalSettings: vi.fn(),
	toastInfo: vi.fn(),
}));

vi.mock("../../toast", () => ({ toast: { info: mocks.toastInfo, error: vi.fn(), success: vi.fn() } }));
vi.mock("../../rpc", () => ({
	api: {
		request: {
			...mocks,
			getSystemMemory: vi.fn().mockResolvedValue(null),
			getProjectClaudeLogin: vi.fn().mockResolvedValue({ configDir: null, identity: null }),
			getAgentRateLimits: vi.fn().mockResolvedValue(null),
			checkAgentAvailability: vi.fn().mockResolvedValue([]),
			updateAgentLaunchChoice: vi.fn().mockResolvedValue(undefined),
			markAgentRequestShown: vi.fn().mockResolvedValue({ autoApproveAt: null }),
			modelCatalogGet: vi.fn().mockResolvedValue({ providers: [], models: [] }),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
				omp: { accounts: [], activeId: null },
			}),
		},
	},
}));

import AgentLaunchRequestModal from "../AgentLaunchRequestModal";
import LaunchVariantsModal from "../LaunchVariantsModal";
import { _resetHarnessModels } from "../../harness/model-lists";
import { I18nProvider } from "../../i18n";
import { setDialogKeyboardGuardClock } from "../../utils/dialog-keyboard-guard";

const levels = ["off", "low", "medium", "high"];
const astra = { provider: "amazon-bedrock", id: "astra", name: "Astra", thinkingLevels: levels, isDefault: true };
const opus = { provider: "anthropic", id: "opus", name: "Opus", thinkingLevels: levels };
const astraConfig = "dev3-ask-changes|model=amazon-bedrock/astra";
const opusConfig = "dev3-ask-changes|model=anthropic/opus";
const settings = {
	experimentalOwnHarness: true,
	defaultAgentId: DEV3_AGENT.id,
	defaultConfigId: astraConfig,
	defaultLaunchAgentId: DEV3_AGENT.id,
	defaultLaunchConfigId: astraConfig,
	taskSortOrder: "oldest-first",
	updateChannel: "stable",
	favorites: [{ agentId: DEV3_AGENT.id, configId: opusConfig, uses: 0, lastUsedAt: 1, harnessThinkingLevel: "medium" }],
} as unknown as GlobalSettings;
const agents = [DEV3_AGENT] as CodingAgent[];

const task = { id: "t1", seq: 1, projectId: "p1", title: "Task", description: "Task", status: "todo", baseBranch: "main", groupId: null, variantIndex: null } as unknown as Task;
const project = { id: "p1", name: "Project", path: "/tmp/test", defaultBaseBranch: "main" } as unknown as Project;
const request = {
	requestId: "req-1", taskId: "t1", projectId: "p1", taskTitle: "Task", targetStatus: "in-progress", scratch: false,
	requesterSeq: 3, requesterTitle: "Asking task", defaultPriority: "P2", canAddVariants: true, autoApproveAt: null,
	subject: { seqLabel: "1", projectName: "Project", priority: "P2", labels: [], overview: "" },
} as unknown as AgentLaunchRequest;

interface Dialog {
	name: string;
	/** Renders the dialog; the answer reads the variants its launch sent. */
	open: () => () => LaunchVariant[];
	launch: RegExp;
}

const dialogs: Dialog[] = [
	{
		name: "LaunchVariantsModal",
		open: () => {
			render(<I18nProvider><LaunchVariantsModal task={task} project={project} targetStatus="in-progress" agents={agents} globalSettings={settings} dispatch={vi.fn()} onClose={vi.fn()} /></I18nProvider>);
			return () => mocks.spawnVariants.mock.calls[0]?.[0].variants;
		},
		launch: /^Launch$/,
	},
	{
		name: "AgentLaunchRequestModal",
		open: () => {
			const onRespond = vi.fn();
			render(<I18nProvider><AgentLaunchRequestModal request={request} onRespond={onRespond} /></I18nProvider>);
			return () => onRespond.mock.calls[0]?.[1].variants;
		},
		launch: /^Launch/,
	},
];

let releaseOpusList: () => Promise<void>;

beforeEach(() => {
	vi.clearAllMocks();
	_resetHarnessModels();
	mocks.spawnVariants.mockResolvedValue([]);
	mocks.getAgents.mockResolvedValue(agents);
	mocks.getGlobalSettings.mockResolvedValue(settings);
	mocks.listHarnessAccounts.mockResolvedValue({
		accounts: [
			{ id: "acct-bedrock", label: "Bedrock", signIns: [{ provider: "amazon-bedrock", type: "oauth" }], createdAt: 1 },
			{ id: "acct-max", label: "Claude Max", signIns: [{ provider: "anthropic", type: "oauth" }], createdAt: 2 },
		],
		defaultId: "acct-bedrock",
	});
	let release: (value: unknown) => void = () => {};
	const opusList = new Promise((resolve) => (release = resolve));
	releaseOpusList = () => act(async () => release([opus]));
	mocks.getAgentLiveModels.mockResolvedValue({ status: "unknown" });
	mocks.listHarnessModels.mockImplementation(({ accountId }: { accountId: string }) => (accountId === "acct-max" ? opusList : Promise.resolve([astra])));
});

describe.each(dialogs)("$name - a favorite waiting on another account, and removed rows", ({ open, launch }) => {
	const row = (n: number) => screen.getByRole("group", { name: `Variant ${n}` });
	const removeButton = (n: number) => within(row(n)).getByTitle("Remove");

	async function openWithRows(count: number) {
		const user = userEvent.setup();
		const sent = open();
		const add = await screen.findByRole("button", { name: /Add variant/ });
		for (let i = 1; i < count; i++) await user.click(add);
		await waitFor(() => expect(screen.getAllByLabelText("Effort")).toHaveLength(count));
		return { user, sent };
	}

	async function applyFavoriteIn(user: ReturnType<typeof userEvent.setup>, n: number) {
		await user.click(within(row(n)).getByRole("button", { name: "Favorites" }));
		await user.click(await screen.findByRole("menuitemradio", { name: /opus/i }));
		await waitFor(() => expect(mocks.listHarnessModels).toHaveBeenCalledWith({ accountId: "acct-max" }));
	}

	it("drops a favorite that was waiting in the removed row instead of applying it to the next one", async () => {
		const { user, sent } = await openWithRows(2);
		await applyFavoriteIn(user, 1);
		await user.click(removeButton(1));
		await releaseOpusList();
		await user.click(screen.getByRole("button", { name: launch }));
		expect(sent()).toHaveLength(1);
		expect(sent()[0].configId).toBe(astraConfig);
		expect(sent()[0].accountId).toBeUndefined();
		expect(sent()[0].harnessThinkingLevel ?? null).toBeNull();
		expect(mocks.toastInfo).not.toHaveBeenCalled();
	});

	it("still applies a favorite waiting in a row that moved up", async () => {
		const { user, sent } = await openWithRows(3);
		await applyFavoriteIn(user, 2);
		await user.click(removeButton(1));
		await releaseOpusList();
		await user.click(screen.getByRole("button", { name: launch }));
		expect(sent()).toHaveLength(2);
		expect(sent()[0]).toMatchObject({ configId: opusConfig, accountId: "acct-max", harnessThinkingLevel: "medium" });
		expect(sent()[1].configId).toBe(astraConfig);
		expect(sent()[1].accountId).toBeUndefined();
	});

	it("keeps keyboard focus on a remaining Remove button, so a second Enter never launches", async () => {
		setDialogKeyboardGuardClock(() => Number.MAX_SAFE_INTEGER);
		try {
			const { user, sent } = await openWithRows(4);
			removeButton(1).focus();
			await user.keyboard("{Enter}");
			expect(removeButton(1)).toHaveFocus();
			removeButton(3).focus();
			await user.keyboard("{Enter}");
			expect(removeButton(2)).toHaveFocus();
			await user.keyboard("{Enter}");
			// One row left has no Remove button: another Enter adds a row back rather than launching.
			expect(screen.getByRole("button", { name: /Add variant/ })).toHaveFocus();
			await user.keyboard("{Enter}");
			expect(sent()).toBeUndefined();
		} finally {
			setDialogKeyboardGuardClock(null);
		}
	});

	async function applyFavoriteInOnlyRow(user: ReturnType<typeof userEvent.setup>) {
		await user.click(screen.getByRole("button", { name: "Favorites" }));
		await user.click(await screen.findByRole("menuitemradio", { name: /opus/i }));
	}

	it("blocks Launch while nobody is known to serve the favorite, then moves it to the one subscription that does", async () => {
		const { user, sent } = await openWithRows(1);
		await applyFavoriteInOnlyRow(user);
		expect(screen.getByTestId("dev3-account-problem")).toHaveTextContent("Checking your accounts…");
		expect(screen.getByRole("button", { name: launch })).toBeDisabled();
		await releaseOpusList();
		await user.click(screen.getByRole("button", { name: launch }));
		expect(sent()[0]).toMatchObject({ configId: opusConfig, accountId: "acct-max", harnessThinkingLevel: "medium" });
	});

	it("never launches a favorite whose account was removed while its list was loading", async () => {
		const { user, sent } = await openWithRows(1);
		await applyFavoriteInOnlyRow(user);
		const { accounts } = await mocks.listHarnessAccounts();
		mocks.listHarnessAccounts.mockResolvedValue({ accounts: [accounts[0]], defaultId: "acct-bedrock" });
		await act(async () => void window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged")));
		await releaseOpusList();
		await waitFor(() => expect(screen.getByTestId("dev3-account-problem")).toHaveTextContent("None of your accounts offers opus."));
		expect(screen.getByRole("button", { name: launch })).toBeDisabled();
		expect(sent()).toBeUndefined();
	});

	it("never takes another provider's model of the same id for the favorite", async () => {
		mocks.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => (accountId === "acct-max" ? [{ ...opus, provider: "openrouter" }] : [astra]));
		const { user, sent } = await openWithRows(1);
		await waitFor(() => expect(mocks.listHarnessModels).toHaveBeenCalledWith({ accountId: "acct-max" }));
		await applyFavoriteInOnlyRow(user);
		expect(mocks.toastInfo).toHaveBeenCalledWith("opus is not available right now, so the favorite was not applied.");
		await user.click(screen.getByRole("button", { name: launch }));
		expect(sent()[0].configId).toBe(astraConfig);
	});
});

it.each([false, true])("applies a dev3 favorite from another agent's row, unless its account was removed meanwhile (removed: %s)", async (removed) => {
	const claude = { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [{ id: "c-default", name: "Default" }], defaultConfigId: "c-default" } as CodingAgent;
	const onClaude = { ...settings, defaultAgentId: claude.id, defaultConfigId: "c-default", defaultLaunchAgentId: claude.id, defaultLaunchConfigId: "c-default" } as GlobalSettings;
	const user = userEvent.setup();
	render(<I18nProvider><LaunchVariantsModal task={task} project={project} targetStatus="in-progress" agents={[claude, DEV3_AGENT]} globalSettings={onClaude} dispatch={vi.fn()} onClose={vi.fn()} /></I18nProvider>);
	await user.click(await screen.findByRole("button", { name: "Favorites" }));
	await waitFor(() => expect(mocks.listHarnessModels).toHaveBeenCalledWith({ accountId: "acct-max" }));
	await user.click(await screen.findByRole("menuitemradio", { name: /opus/i }));
	if (removed) {
		const { accounts } = await mocks.listHarnessAccounts();
		mocks.listHarnessAccounts.mockResolvedValue({ accounts: [accounts[0]], defaultId: "acct-bedrock" });
		await act(async () => void window.dispatchEvent(new CustomEvent("rpc:harnessAccountsChanged")));
	}
	await releaseOpusList();
	if (removed) {
		await waitFor(() => expect(screen.getByTestId("dev3-account-problem")).toHaveTextContent("None of your accounts offers opus."));
		expect(screen.getByRole("button", { name: "Launch" })).toBeDisabled();
		return;
	}
	await user.click(screen.getByRole("button", { name: "Launch" }));
	expect(mocks.spawnVariants.mock.calls[0][0].variants[0]).toMatchObject({ configId: opusConfig, accountId: "acct-max", harnessThinkingLevel: "medium" });
});
