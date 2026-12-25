import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AGENTS, type ModelCatalogView } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import AgentConfigPicker from "../AgentConfigPicker";
import { RECOMMENDED_REVISION } from "../../../shared/recommended-models";

const modelCatalogGet = vi.fn<() => Promise<ModelCatalogView>>();
const modelCatalogSave = vi.fn();
const getAgents = vi.fn();
const saveAgents = vi.fn();

vi.mock("../../rpc", () => ({
	api: {
		request: {
			modelCatalogGet: (...args: []) => modelCatalogGet(...args),
			modelCatalogSave: (...args: unknown[]) => modelCatalogSave(...args),
			getAgents: (...args: unknown[]) => getAgents(...args),
			saveAgents: (...args: unknown[]) => saveAgents(...args),
			// The account pill under the picker renders nothing without it, which is
			// exactly what this file wants.
			listAgentAccounts: () => Promise.reject(new Error("not under test")),
		},
	},
}));

const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;
DEFAULT_AGENTS.find((a) => a.baseCommand.endsWith("gemini"))!;


describe("a curated list that moved on after the user was seeded", () => {
	// No `seededRevision`: seeded before dev3 started stamping them, which is
	// exactly the population this prompt exists for.
	const stale = {
		...claude,
		configurations: [
			...claude.configurations,
			{ id: "seeded", name: "Best value", groupLabel: "Best value", modelRoles: { opus: "m1" } },
		],
	};

	beforeEach(() => {
		vi.clearAllMocks();
		modelCatalogGet.mockResolvedValue({
			providers: [{ id: "p1", kind: "openrouter", label: "OpenRouter", hasKey: true }],
			models: [{ id: "m1", providerId: "p1", name: "glm-5.2", modelId: "z-ai/glm-5.2" }],
		});
		modelCatalogSave.mockResolvedValue({ providers: [], models: [] });
		getAgents.mockResolvedValue([stale]);
		saveAgents.mockResolvedValue(undefined);
	});

	it("changes nothing until the user approves, then writes both sides", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<AgentConfigPicker idPrefix="t" agents={[stale]} agentId={stale.id} configId="seeded" onChange={() => {}} />
			</I18nProvider>,
		);
		await user.click(await screen.findByTestId("t-recommended-update"));
		// Both sides of every changing role are on screen — that is the consent.
		expect(await screen.findByTestId("recommended-update-modal")).toBeTruthy();
		expect(screen.getAllByText("kimi-k3").length).toBeGreaterThan(0);
		// The tier this revision added is offered as a whole preset, marked as new.
		expect(screen.getByText("new preset")).toBeTruthy();
		// The Opus slot really moves off `glm-5.2`, so the rebind shows both sides of
		// it. The roles that were never bound show only where they land.
		const rebind = screen.getByTestId("recommended-update-tier-practical");
		expect(rebind.textContent).toContain("glm-5.2");
		expect(rebind.textContent).toContain("ds-v41-flash");
		// The tier the user does not have yet is a whole new preset: nothing of
		// theirs is on its "from" side.
		expect(screen.getByTestId("recommended-update-tier-smart").textContent).not.toContain("glm-5.2");
		expect(modelCatalogSave).not.toHaveBeenCalled();
		expect(saveAgents).not.toHaveBeenCalled();

		await user.click(screen.getByTestId("recommended-update-apply"));
		await waitFor(() => expect(saveAgents).toHaveBeenCalled());
		// The models have to be in the catalog before a preset may point at them.
		const savedCatalog = modelCatalogSave.mock.calls[0][0].catalog as ModelCatalogView;
		expect(savedCatalog.models.map((m) => m.modelId)).toContain("moonshotai/kimi-k3");
		const savedAgents = saveAgents.mock.calls[0][0].agents as typeof DEFAULT_AGENTS;
		const seeded = savedAgents[0].configurations.find((c) => c.id === "seeded")!;
		expect(Object.keys(seeded.modelRoles!).sort()).toEqual(["fable", "haiku", "opus", "sonnet"]);
		expect(seeded.seededRevision).toBe(RECOMMENDED_REVISION);
		// …and the new tier is written in the same save, not on some later launch.
		expect(savedAgents[0].configurations.some((c) => c.seededTier === "smart")).toBe(true);
		// The answer is saved, but this surface was handed its agents as a prop:
		// without dropping the notice itself it would go on asking.
		await waitFor(() => expect(screen.queryByTestId("t-recommended-update")).toBeNull());
	});

	// The modal used to save the catalog snapshot it rendered from. Since
	// `modelCatalogSave` replaces the catalog wholesale and forgets the keys of
	// providers missing from it, a provider added in Settings while the launcher
	// sat open was deleted — API key and all — by pressing Apply.
	it("keeps a provider added while it sat open, instead of writing its own snapshot", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<AgentConfigPicker idPrefix="t" agents={[stale]} agentId={stale.id} configId="seeded" onChange={() => {}} />
			</I18nProvider>,
		);
		await user.click(await screen.findByTestId("t-recommended-update"));
		await screen.findByTestId("recommended-update-modal");

		// Meanwhile, in Settings.
		modelCatalogGet.mockResolvedValue({
			providers: [
				{ id: "p1", kind: "openrouter", label: "OpenRouter", hasKey: true },
				{ id: "p2", kind: "custom", label: "My box", baseUrl: "http://localhost:11434/v1", hasKey: true },
			],
			models: [{ id: "m1", providerId: "p1", name: "glm-5.2", modelId: "z-ai/glm-5.2" }],
		});

		await user.click(screen.getByTestId("recommended-update-apply"));
		await waitFor(() => expect(saveAgents).toHaveBeenCalled());

		const savedCatalog = modelCatalogSave.mock.calls[0][0].catalog as ModelCatalogView;
		expect(savedCatalog.providers.map((p) => p.id).sort()).toEqual(["p1", "p2"]);
		// And the bindings resolve through that same fresh catalog, not through ids
		// invented for the stale one.
		const savedAgents = saveAgents.mock.calls[0][0].agents as typeof DEFAULT_AGENTS;
		const bound = Object.values(savedAgents[0].configurations.find((c) => c.id === "seeded")!.modelRoles!);
		const known = new Set(savedCatalog.models.map((m) => m.id));
		expect(bound.every((id) => known.has(id))).toBe(true);
	});

	it("takes no for an answer without touching the catalog or the models", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<AgentConfigPicker idPrefix="t" agents={[stale]} agentId={stale.id} configId="seeded" onChange={() => {}} />
			</I18nProvider>,
		);
		await user.click(await screen.findByTestId("t-recommended-update"));
		await user.click(await screen.findByTestId("recommended-update-keep"));

		await waitFor(() => expect(saveAgents).toHaveBeenCalled());
		expect(modelCatalogSave).not.toHaveBeenCalled();
		const savedAgents = saveAgents.mock.calls[0][0].agents as typeof DEFAULT_AGENTS;
		const seeded = savedAgents[0].configurations.find((c) => c.id === "seeded")!;
		// Their models stay theirs; only the "you have been asked" stamp moves.
		expect(seeded.modelRoles).toEqual({ opus: "m1" });
		expect(seeded.seededRevision).toBe(RECOMMENDED_REVISION);
	});
});
