import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import HarnessSettingsChip from "../HarnessSettingsChip";
import type { AccountModelList } from "../model-lists";

const provider = "amazon-bedrock";
const model = (geo: string) => ({ provider, id: `${geo}.anthropic.claude-opus-5`, name: "Claude Opus 5" });
const list = (id: string, ...regions: string[]): AccountModelList => ({
	account: { id, label: id, named: "user", signedIn: true, signIns: [{ provider, type: "api_key" }] },
	status: regions.length ? "ready" : "failed",
	models: regions.length ? regions.map(model) : null,
});
afterEach(cleanup);

async function open(first = list("Paris", "eu"), chosen: ReturnType<typeof model> | null = model("eu")) {
	const user = userEvent.setup();
	const saved: string[] = [];
	const chip = (second = list("Other", "global", "us")) => (
		<I18nProvider>
			<HarnessSettingsChip account={first.account} choice={{ accountId: first.account.id, model: chosen, thinkingLevel: null }}
				lists={[first, second]} limits={null} onRoute={async (route) => { saved.push(route.key); return null; }} onDefaultModel={() => saved.push("default")}
				running={false} disabled={false} onOpen={vi.fn()} onMode={vi.fn()} onThinkingLevel={vi.fn()} open={null} />
		</I18nProvider>
	);
	const { rerender } = render(chip());
	const filter = () => user.click(screen.getByTestId("harness-model-filter"));
	await user.click(screen.getByTestId("harness-settings-chip"));
	return { user, saved, filter, refresh: (second: AccountModelList) => rerender(chip(second)) };
}

it("keeps a Bedrock region change explicit and never commits a removed account", async () => {
	const { user, filter, saved, refresh } = await open();
	await filter();
	await user.click(screen.getByRole("button", { name: /Other/ }));
	await user.click(screen.getByRole("option"));
	expect(screen.getByTestId("harness-route-step").textContent).toContain("Global");
	refresh(list("Replacement", "global"));
	expect(screen.queryByRole("radio")).toBeNull();
	await user.keyboard("{Escape}");
	expect(screen.queryByRole("option")).toBeNull();
	expect(saved).toEqual([]);
});

it("keeps the current model and filter across a failed list and cancelled account change", async () => {
	const { user, filter, saved } = await open(list("Paris"));
	await filter();
	await user.click(screen.getByRole("button", { name: /Paris/ }));
	expect(screen.getByRole("option", { selected: true }).textContent).toContain(model("eu").id);
	await filter();
	await user.keyboard("{Escape}");
	await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("harness-model-filter")));
	expect(screen.getByRole("option", { selected: true }).textContent).toContain(model("eu").id);
	expect(saved).toEqual([]);
});

it("leads Back from a filtered list to its account, then to the settings, without a loop", async () => {
	const { user, filter, saved } = await open();
	await filter();
	await user.click(screen.getByRole("button", { name: /Other/ }));
	await filter();
	await user.keyboard("{Escape}");
	await user.click(screen.getByTestId("harness-settings-back"));
	expect(screen.getByRole("button", { current: true }).textContent).toContain("Other");
	await user.click(screen.getByTestId("harness-settings-back"));
	expect(screen.getByTestId("harness-model-shortlist")).toBeTruthy();
	await filter();
	expect(screen.getByRole("button", { current: true }).textContent).not.toContain("Other");
	expect(saved).toEqual([]);
});

it("does not pin a chat on the account default when its own model is clicked under the filter", async () => {
	const paris = list("Paris", "eu");
	const { user, filter, saved } = await open({ ...paris, models: [{ ...model("eu"), isDefault: true }] }, null);
	await filter();
	await user.click(screen.getByRole("button", { name: /Paris/ }));
	await user.click(screen.getByRole("option", { selected: true }));
	expect(saved).toEqual([]);
});
