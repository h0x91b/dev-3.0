import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCatalogView, ModelSidecarStatus } from "../../../../shared/types";
import { I18nProvider, type TFunction } from "../../../i18n";
import ModelCatalogSection from "../ModelCatalogSection";

vi.mock("../../../rpc", () => ({
	api: {
		request: {
			modelCatalogGet: vi.fn(),
			modelCatalogSave: vi.fn(),
			modelSidecarStatus: vi.fn(),
			modelSidecarStart: vi.fn(),
			modelSidecarStop: vi.fn(),
			modelCatalogListModels: vi.fn(),
			modelCatalogRevealKey: vi.fn(),
			getAgents: vi.fn(),
		},
	},
}));

vi.mock("../../../confirm", () => ({ confirm: vi.fn(async () => true) }));
vi.mock("../../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

import { api } from "../../../rpc";
import { confirm } from "../../../confirm";

/** Stub translator: keys make assertions stable and locale-agnostic. */
const t = Object.assign(
	(key: string, params?: Record<string, unknown>) =>
		params?.url ? `${key}|${params.url}` : params?.seconds ? `${key}|${params.seconds}s` : key,
	{
		plural: (key: string, count: number) => `${key}|${count}`,
	},
) as unknown as TFunction;

const CATALOG: ModelCatalogView = {
	providers: [{ id: "p-or", kind: "openrouter", label: "OpenRouter", hasKey: true }],
	models: [{ id: "m-fast", providerId: "p-or", name: "fast-gremlin", modelId: "deepseek/flash" }],
};

function status(over: Partial<ModelSidecarStatus> = {}): ModelSidecarStatus {
	return { running: false, starting: false, binaryAvailable: true, version: "v1.6.10", providerCount: 1, modelCount: 1, ...over };
}

function renderSection() {
	return render(
		<I18nProvider>
			<ModelCatalogSection t={t} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(api.request.modelCatalogGet).mockResolvedValue(CATALOG);
	vi.mocked(api.request.modelSidecarStatus).mockResolvedValue(status());
	vi.mocked(api.request.modelCatalogSave).mockResolvedValue(CATALOG);
	vi.mocked(confirm).mockResolvedValue(true);
	vi.mocked(api.request.getAgents).mockResolvedValue([]);
});

describe("the proxy's state", () => {
	it("lets the user stop the retries while one is queued, even with no provider saved", async () => {
		vi.mocked(api.request.modelCatalogGet).mockResolvedValue({ providers: [], models: [] });
		vi.mocked(api.request.modelSidecarStatus).mockResolvedValue(status({ restart: { attempt: 6, inMs: 80_000 } }));
		vi.mocked(api.request.modelSidecarStop).mockResolvedValue(status());
		renderSection();
		const stop = await screen.findByRole("button", { name: "catalog.stopRetrying" });
		expect(screen.queryByRole("button", { name: "catalog.startProxy" })).toBeNull();
		await userEvent.click(stop);
		expect(api.request.modelSidecarStop).toHaveBeenCalledOnce();
	});
});

describe("editing the catalog", () => {
	it("shows a stored key as a mask, and refuses to be edited while masked", async () => {
		renderSection();
		expect(await screen.findByText("catalog.providerKeyStored")).toBeTruthy();
		const key = screen.getByLabelText("catalog.providerKey") as HTMLInputElement;
		expect(key.type).toBe("password");
		expect(key.readOnly).toBe(true);
		// The mask is a stand-in, never the secret: nothing was asked for it.
		expect(key.value).not.toContain("sk-");
		expect(api.request.modelCatalogRevealKey).not.toHaveBeenCalled();
	});

	it("blurs the revealed key under streamer mode instead of putting a secret on the recording", async () => {
		vi.mocked(api.request.modelCatalogRevealKey).mockResolvedValue({ key: "sk-or-live" });
		renderSection();
		await userEvent.click(await screen.findByRole("button", { name: "catalog.providerKeyShow" }));
		const key = await screen.findByDisplayValue("sk-or-live");
		expect(key.className).toContain("streamer-private");
	});

	it("removes the key when the revealed field is emptied", async () => {
		vi.mocked(api.request.modelCatalogRevealKey).mockResolvedValue({ key: "sk-or-live" });
		renderSection();
		await userEvent.click(await screen.findByRole("button", { name: "catalog.providerKeyShow" }));
		await userEvent.clear(await screen.findByDisplayValue("sk-or-live"));
		expect(screen.getByText("catalog.providerKeyRemoving")).toBeTruthy();
		await userEvent.click(screen.getByRole("button", { name: "catalog.save" }));
		await waitFor(() => expect(api.request.modelCatalogSave).toHaveBeenCalled());
		expect(vi.mocked(api.request.modelCatalogSave).mock.calls[0][0].providerKeys).toEqual({ "p-or": "" });
	});

	it("sends the edit and the typed key together", async () => {
		vi.mocked(api.request.modelCatalogRevealKey).mockResolvedValue({ key: "sk-or-live" });
		renderSection();
		await userEvent.click(await screen.findByRole("button", { name: "catalog.providerKeyShow" }));
		const key = await screen.findByDisplayValue("sk-or-live");
		await userEvent.clear(key);
		await userEvent.type(key, "sk-new");
		await userEvent.click(screen.getByRole("button", { name: "catalog.save" }));
		await waitFor(() => expect(api.request.modelCatalogSave).toHaveBeenCalled());
		expect(vi.mocked(api.request.modelCatalogSave).mock.calls[0][0].providerKeys).toEqual({ "p-or": "sk-new" });
	});

	it("drops nothing when the user cancels the removal", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		renderSection();
		await userEvent.click(await screen.findByRole("button", { name: "catalog.removeProvider" }));
		await waitFor(() => expect(confirm).toHaveBeenCalled());
		expect(screen.getByDisplayValue("OpenRouter")).toBeTruthy();
	});
});

describe("telling the user what to do", () => {
	// A saved provider is the whole precondition: asking it what models it offers
	// is the step BEFORE naming any of them, so models cannot be required here.
	it("lets the proxy start on a saved provider alone, before any model is named", async () => {
		vi.mocked(api.request.modelCatalogGet).mockResolvedValue({
			providers: [{ id: "p-or", kind: "openrouter", label: "OpenRouter", hasKey: true }],
			models: [],
		});
		renderSection();
		await screen.findByDisplayValue("OpenRouter");
		expect(screen.queryByText("catalog.startNeedsProvider")).toBeNull();
		expect(screen.getByRole("button", { name: "catalog.startProxy" })).toHaveProperty("disabled", false);
	});
});

describe("the live model list", () => {
	// The backend starts the proxy itself when it lists models, so requiring a
	// manual start was friction over a step that does not exist.
	it("loads models with the proxy stopped, and lets the backend start it", async () => {
		vi.mocked(api.request.modelCatalogListModels).mockResolvedValue({ models: ["openrouter/a"] });
		renderSection();
		const load = await screen.findByRole("button", { name: "catalog.refreshModels" });
		expect(await screen.findByText("catalog.proxyStopped")).toBeTruthy();
		expect(load).toHaveProperty("disabled", false);
		expect(screen.queryByText("catalog.listNeedsProvider")).toBeNull();

		await userEvent.click(load);
		expect(await screen.findByText("catalog.listLoaded|1")).toBeTruthy();
	});
});

