import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";

const remembered = vi.hoisted(() => ({ value: null as { profile: string | null } | null }));

vi.mock("../../rpc", () => ({
	api: {
		request: {
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: { accounts: [], activeId: null, systemConfigDir: "/home/me/.claude", systemIdentity: null },
				codex: { accounts: [], activeId: null, currentIdentity: null },
			}),
			setActiveAgentAccount: vi.fn(),
			modelCatalogGet: vi.fn().mockResolvedValue({ providers: [], models: [] }),
			getRememberedBedrockProfile: vi.fn(async () => remembered.value),
			listAwsProfiles: vi.fn(async () => ({ profiles: [{ name: "sandbox-aws-claude-code" }, { name: "team", region: "eu-west-1" }], source: { kind: "default" } })),
			listBedrockAccounts: vi.fn(async () => []),
			addAgentAwsProfile: vi.fn(async () => ({ name: "team" })),
			getProjectClaudeLogin: vi.fn().mockResolvedValue({ configDir: null }),
		},
	},
}));

import { api } from "../../rpc";
import AgentConfigPicker from "../AgentConfigPicker";
import { I18nProvider } from "../../i18n";
import type { CodingAgent } from "../../../shared/types";

const configurations = [{ id: "auto", name: "Auto (Opus 5)", model: "claude-opus-5", permissionMode: "auto" as const }];
const bedrockAgent: CodingAgent = {
	id: "claude-bedrock",
	name: "Claude · Bedrock",
	baseCommand: "claude",
	configurations,
	defaultConfigId: "auto",
	llmProvider: "bedrock",
	providerConfig: {
		bedrock: {
			profiles: [
				{ name: "og", awsProfile: "og-aws-claude-code", region: "us-west-2" },
				{ name: "sandbox", awsProfile: "sandbox-aws-claude-code" },
			],
			defaultProfile: "sandbox",
		},
	},
};
const nativeAgent: CodingAgent = { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations, defaultConfigId: "auto" };

function Harness({ agentId, initial, onPick, inherit }: { agentId: string; initial?: string | null; onPick: (p: string | null | undefined) => void; inherit?: boolean }) {
	const [profile, setProfile] = useState<string | null | undefined>(initial);
	const [agent, setAgent] = useState(agentId);
	return (
		<I18nProvider>
			<AgentConfigPicker
				idPrefix="t"
				projectId="p1"
				agents={[bedrockAgent, nativeAgent]}
				agentId={agent}
				configId="auto"
				onChange={(next) => setAgent(next.agentId ?? agent)}
				bedrockProfile={profile}
				onBedrockProfileChange={(next) => {
					setProfile(next);
					onPick(next);
				}}
				bedrockProfileInheritLabel={inherit ? "Same as the task" : undefined}
			/>
		</I18nProvider>
	);
}

const awsSelect = () => document.getElementById("t-aws-profile") as HTMLButtonElement | null;

beforeEach(() => {
	remembered.value = null;
});

describe("AgentConfigPicker — AWS profile", () => {
	it("seeds the project's remembered pick", async () => {
		remembered.value = { profile: "og" };
		const onPick = vi.fn();
		render(<Harness agentId="claude-bedrock" onPick={onPick} />);
		await waitFor(() => expect(onPick).toHaveBeenLastCalledWith("og"));
		expect(awsSelect()?.textContent).toContain("og-aws-claude-code");
	});

	it("falls back to the agent default when the remembered profile was removed", async () => {
		remembered.value = { profile: "gone" };
		const onPick = vi.fn();
		render(<Harness agentId="claude-bedrock" onPick={onPick} />);
		await waitFor(() => expect(onPick).toHaveBeenLastCalledWith("sandbox"));
	});

	it("saves a profile found in the AWS files on the agent and launches on it, with no Claude login beside it", async () => {
		const onPick = vi.fn();
		render(<Harness agentId="claude-bedrock" onPick={onPick} />);
		await waitFor(() => expect(onPick).toHaveBeenLastCalledWith("sandbox"));
		fireEvent.click(awsSelect()!);
		fireEvent.click(await screen.findByRole("option", { name: /^team/ }));
		await waitFor(() => expect(onPick).toHaveBeenLastCalledWith("team"));
		expect(api.request.addAgentAwsProfile).toHaveBeenCalledWith({ agentId: "claude-bedrock", profile: { name: "team", awsProfile: "team", region: "eu-west-1" } });
		// The agent list that carries it has not arrived, and the pick stays.
		expect(awsSelect()?.textContent).toContain("team");
		expect(api.request.listAgentAccounts).not.toHaveBeenCalled();
	});

	it("offers the user's Bedrock accounts, and puts the picked one on the agent with its own AWS files", async () => {
		vi.mocked(api.request.listBedrockAccounts).mockResolvedValue([
			{ id: "1", name: "Work", awsProfile: "work", region: "eu-west-1", awsFiles: { AWS_CONFIG_FILE: "/w" } },
			{ id: "2", name: "Mine", awsProfile: "og-aws-claude-code" },
		] as never);
		vi.mocked(api.request.addAgentAwsProfile).mockResolvedValueOnce({ name: "Work" });
		const onPick = vi.fn();
		render(<Harness agentId="claude-bedrock" onPick={onPick} />);
		await waitFor(() => expect(onPick).toHaveBeenLastCalledWith("sandbox"));
		fireEvent.click(awsSelect()!);
		fireEvent.click(await screen.findByRole("option", { name: /^Work/ }));
		await waitFor(() => expect(onPick).toHaveBeenLastCalledWith("Work"));
		expect(api.request.addAgentAwsProfile).toHaveBeenLastCalledWith({ agentId: "claude-bedrock", profile: { name: "Work", awsProfile: "work", region: "eu-west-1", awsFiles: { AWS_CONFIG_FILE: "/w" } } });
		fireEvent.click(awsSelect()!);
		// The agent has this account's profile already: one row, under the agent's own name for it.
		expect(screen.queryByRole("option", { name: /^Mine/ })).toBeNull();
		vi.mocked(api.request.listBedrockAccounts).mockResolvedValue([]);
	});

	it.each([
		["picked", null, bedrockAgent],
		["all an agent without profiles has", undefined, { ...bedrockAgent, providerConfig: { bedrock: { profiles: [] } } }],
	])("keeps None in a favorite, so applying it never leaves another AWS account paying: %s", async (_name, none, savedOn) => {
		const onPick = vi.fn();
		const onToggleFavorite = vi.fn();
		const launch = (agent: CodingAgent, profile: string | null | undefined, account?: string) => (
			<I18nProvider>
				<AgentConfigPicker idPrefix="t" agents={[agent]} agentId="claude-bedrock" configId="auto" onChange={() => {}} bedrockProfile={profile} onBedrockProfileChange={onPick} showFavorites favorites={account ? [{ agentId: "claude-bedrock", configId: "auto", uses: 1, lastUsedAt: 1, account }] : []} onToggleFavorite={onToggleFavorite} />
			</I18nProvider>
		);
		const { rerender } = render(launch(savedOn, none));
		fireEvent.click(document.getElementById("t-favorites")!);
		fireEvent.click(await screen.findByRole("menuitem", { name: /Save as favorite/ }));
		rerender(launch(bedrockAgent, "og", onToggleFavorite.mock.calls[0][3]));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /None/ }));
		expect(onPick.mock.calls).toEqual([[null]]);
	});

	it("saves no favorite before it is known which AWS profile the row stands on", async () => {
		let read = (_: { profile: string }) => {};
		vi.mocked(api.request.getRememberedBedrockProfile).mockReturnValueOnce(new Promise((resolve) => (read = resolve)) as never);
		const onToggleFavorite = vi.fn();
		function Launch() {
			const [profile, setProfile] = useState<string | null | undefined>();
			return (
				<I18nProvider>
					<AgentConfigPicker idPrefix="t" projectId="p1" agents={[bedrockAgent]} agentId="claude-bedrock" configId="auto" onChange={() => {}} bedrockProfile={profile} onBedrockProfileChange={setProfile} showFavorites favorites={[]} onToggleFavorite={onToggleFavorite} />
				</I18nProvider>
			);
		}
		render(<Launch />);
		fireEvent.click(document.getElementById("t-favorites")!);
		const save = await screen.findByRole("menuitem", { name: /Save as favorite/ });
		expect(save).toBeDisabled();
		read({ profile: "og" });
		await waitFor(() => expect(save).toBeEnabled());
		fireEvent.click(save);
		expect(onToggleFavorite.mock.calls[0][3]).toBe("og");
	});

	it("puts a favorite's own AWS account on the launch, and leaves the account alone for one that is gone", async () => {
		const onPick = vi.fn();
		function Launch({ account }: { account: string }) {
			return (
				<I18nProvider>
					<AgentConfigPicker idPrefix="t" agents={[bedrockAgent]} agentId="claude-bedrock" configId="auto" onChange={() => {}} bedrockProfile="sandbox" onBedrockProfileChange={onPick} showFavorites favorites={[{ agentId: "claude-bedrock", configId: "auto", uses: 1, lastUsedAt: 1, account }]} />
				</I18nProvider>
			);
		}
		const apply = async () => {
			fireEvent.click(document.getElementById("t-favorites")!);
			fireEvent.click(await screen.findByRole("menuitemradio"));
		};
		const { rerender } = render(<Launch account="gone" />);
		await apply();
		expect(onPick).not.toHaveBeenCalled();
		rerender(<Launch account="og" />);
		await apply();
		expect(onPick).toHaveBeenLastCalledWith("og");
	});

	it("keeps the picked model region with the launch, saves it in a favorite, and drops it for a favorite without one", async () => {
		const picks: string[] = [];
		const toggled = vi.fn();
		function Launch() {
			const [configId, setConfigId] = useState<string | null>("auto");
			return (
				<I18nProvider>
					<AgentConfigPicker
						idPrefix="t"
						agents={[bedrockAgent]}
						agentId="claude-bedrock"
						configId={configId}
						onChange={(next) => {
							setConfigId(next.configId);
							picks.push(next.configId ?? "");
						}}
						showFavorites
						favorites={[{ agentId: "claude-bedrock", configId: "auto", uses: 1, lastUsedAt: 1 }]}
						onToggleFavorite={toggled}
					/>
				</I18nProvider>
			);
		}
		render(<Launch />);
		fireEvent.click(document.getElementById("t-model-region")!);
		fireEvent.click(await screen.findByRole("option", { name: "US" }));
		expect(picks[picks.length - 1]).toBe("auto|geo=us");
		fireEvent.click(document.getElementById("t-favorites")!);
		fireEvent.click(await screen.findByText(/save/i));
		expect(toggled).toHaveBeenLastCalledWith("claude-bedrock", "auto|geo=us", null, null);
		if (!screen.queryByRole("menuitemradio")) fireEvent.click(document.getElementById("t-favorites")!);
		fireEvent.click(await screen.findByRole("menuitemradio"));
		expect(picks[picks.length - 1]).toBe("auto");
	});

	it("shows a found profile only once a launch would send it, and never over a later pick", async () => {
		let saved!: (answer: { name: string }) => void;
		vi.mocked(api.request.addAgentAwsProfile).mockReturnValueOnce(new Promise((resolve) => (saved = resolve)) as never);
		const onPick = vi.fn();
		render(<Harness agentId="claude-bedrock" onPick={onPick} />);
		await waitFor(() => expect(onPick).toHaveBeenLastCalledWith("sandbox"));
		fireEvent.click(awsSelect()!);
		fireEvent.click(await screen.findByRole("option", { name: /^team/ }));
		expect(awsSelect()?.textContent).toContain("sandbox");
		fireEvent.click(awsSelect()!);
		fireEvent.click(await screen.findByRole("option", { name: /^og/ }));
		saved({ name: "team" });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onPick).toHaveBeenLastCalledWith("og");
	});

	it("keeps a None picked over the task's profile, but takes no None along from an agent that has no profiles", async () => {
		const bare: CodingAgent = { ...bedrockAgent, id: "bare", name: "Bare", providerConfig: {} };
		const onPick = vi.fn();
		const picker = (agentId: string, bedrockProfile: string | null | undefined, inherit?: string) => <I18nProvider><AgentConfigPicker idPrefix="t" agents={[bare, bedrockAgent]} agentId={agentId} configId="auto" onChange={() => {}} bedrockProfile={bedrockProfile} onBedrockProfileChange={onPick} bedrockProfileInheritLabel={inherit} /></I18nProvider>;
		render(picker("bare", null, "Same as the task"));
		expect(onPick).not.toHaveBeenCalled();
		cleanup();
		const { rerender } = render(picker("bare", "og"));
		expect(onPick).toHaveBeenLastCalledWith(undefined);
		rerender(picker("claude-bedrock", undefined));
		await waitFor(() => expect(onPick).toHaveBeenLastCalledWith("sandbox"));
	});

	it("keeps the login a Bedrock task ran on, drops one picked for the agent before it, and drops an unused model region", async () => {
		const mapped: CodingAgent = { ...bedrockAgent, configurations: [...configurations, { id: "own", name: "Auto (Sonnet 5)", model: "claude-sonnet-5", permissionMode: "auto" }], providerConfig: { bedrock: { modelOverrides: { "claude-sonnet-5": "my.id" } } } };
		const onChange = vi.fn();
		const onAccountChange = vi.fn();
		render(<I18nProvider><AgentConfigPicker idPrefix="t" agents={[mapped]} agentId="claude-bedrock" configId="auto|geo=eu" onChange={onChange} accountId="acct-1" onAccountChange={onAccountChange} /></I18nProvider>);
		fireEvent.click(document.getElementById("t-model")!);
		fireEvent.click(await screen.findByRole("option", { name: /Sonnet/ }));
		expect(onChange).toHaveBeenLastCalledWith({ agentId: "claude-bedrock", configId: "own" });
		expect(onAccountChange).not.toHaveBeenCalled();
		cleanup();
		render(<I18nProvider><AgentConfigPicker idPrefix="t" agents={[nativeAgent, mapped]} agentId="builtin-claude" configId="auto" onChange={onChange} accountId="acct-1" onAccountChange={onAccountChange} /></I18nProvider>);
		fireEvent.click(document.getElementById("t-harness")!);
		fireEvent.click(await screen.findByRole("option", { name: /Bedrock/ }));
		expect(onAccountChange).toHaveBeenLastCalledWith(undefined);
	});

	it("answers a late save through the newest handler, so changes made meanwhile are kept", async () => {
		let saved!: (answer: { name: string }) => void;
		vi.mocked(api.request.addAgentAwsProfile).mockReturnValueOnce(new Promise((resolve) => (saved = resolve)) as never);
		const [first, second] = [vi.fn(), vi.fn()];
		const field = (onBedrockProfileChange: typeof first) => <I18nProvider><AgentConfigPicker idPrefix="t" agents={[bedrockAgent]} agentId="claude-bedrock" configId="auto" onChange={() => {}} bedrockProfile="og" onBedrockProfileChange={onBedrockProfileChange} /></I18nProvider>;
		const { rerender } = render(field(first));
		fireEvent.click(awsSelect()!);
		fireEvent.click(await screen.findByRole("option", { name: /^team/ }));
		rerender(field(second));
		saved({ name: "team" });
		await waitFor(() => expect(second).toHaveBeenLastCalledWith("team"));
		expect(first).not.toHaveBeenCalledWith("team");
	});
});
