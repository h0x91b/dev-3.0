import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
const openSignIn = vi.hoisted(() => vi.fn());
vi.mock("../use-harness-sign-in", () => ({ useHarnessSignIn: () => ({ open: openSignIn, modal: null }) }));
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
	const filter = () => user.click(screen.getByTestId("harness-account-button"));
	await user.click(screen.getByTestId("harness-settings-chip"));
	return { user, saved, filter, refresh: (second: AccountModelList) => rerender(chip(second)) };
}

it("opens on the chat's own account, saves nothing while looking around, and takes a pick under another account at once", async () => {
	const { user, filter, saved } = await open();
	expect(screen.getAllByRole("radio").filter((row) => /Opus/.test(row.textContent ?? ""))).toHaveLength(1);
	await filter();
	await user.click(screen.getByRole("button", { name: /Other/ }));
	expect(saved).toEqual([]);
	await user.click(screen.getByRole("option"));
	expect(saved).toEqual(["Other\namazon-bedrock/global.anthropic.claude-opus-5"]);
});

it("asks which account under All accounts only when several can run the pick, and never commits a removed one", async () => {
	const { user, filter, saved, refresh } = await open();
	refresh(list("Other", "eu"));
	await filter();
	await user.click(screen.getByRole("button", { name: /All accounts/ }));
	await user.click(screen.getByRole("option", { name: /eu\.anthropic/ }));
	expect(screen.getByTestId("harness-route-step")).toBeTruthy();
	expect(screen.getAllByRole("radio")).toHaveLength(2);
	refresh(list("Replacement"));
	expect(screen.getAllByRole("radio")).toHaveLength(1);
	expect(saved).toEqual([]);
});

it("keeps the current model and filter across a failed list and cancelled account change", async () => {
	const { user, filter, saved } = await open(list("Paris"));
	await filter();
	await user.click(screen.getByRole("button", { name: /Paris/ }));
	expect(screen.getByRole("option", { selected: true }).textContent).toContain(model("eu").id);
	await filter();
	await user.keyboard("{Escape}");
	await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("harness-account-button")));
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

it("connects a provider to the account whose models are listed, not to the chat's own", async () => {
	const { user, filter } = await open();
	await filter();
	await user.click(screen.getByRole("button", { name: /Other/ }));
	await user.click(screen.getByTestId("harness-connect-provider"));
	expect(openSignIn).toHaveBeenCalledWith(expect.objectContaining({ id: "Other" }));
});

it("asks under All accounts when another account has the Bedrock model in another region only", async () => {
	const { user, filter, saved, refresh } = await open();
	refresh(list("Other", "us"));
	await filter();
	await user.click(screen.getByRole("button", { name: /All accounts/ }));
	await user.click(screen.getByRole("option"));
	expect(screen.getByTestId("harness-route-step")).toBeTruthy();
	await user.click(screen.getAllByRole("radio")[1]);
	expect(saved).toEqual(["Other\namazon-bedrock/us.anthropic.claude-opus-5"]);
});

it("asks before another account takes over the current model while the chat's own list could not be read", async () => {
	const { user, filter, saved } = await open(list("Paris"), model("global"));
	await filter();
	await user.click(screen.getByRole("button", { name: /All accounts/ }));
	await user.click(screen.getByRole("option", { selected: true }));
	expect(saved).toEqual([]);
	expect(within(screen.getByTestId("harness-route-step")).getAllByRole("radio")).toHaveLength(2);
});

it("moves to the only account that has the chat's model when its own list lacks it", async () => {
	const { user, filter, saved } = await open({ ...list("Paris", "eu"), models: [{ provider, id: "eu.anthropic.claude-haiku-5", name: "Claude Haiku 5" }] }, model("global"));
	await filter();
	await user.click(screen.getByRole("button", { name: /All accounts/ }));
	await user.click(screen.getByRole("option", { selected: true }));
	expect(saved).toEqual(["Other\namazon-bedrock/global.anthropic.claude-opus-5"]);
});

it("goes back to the account's default from another of its sign-ins", async () => {
	const signIns = [{ provider, type: "api_key" as const }, { provider: "openai", type: "oauth" as const }];
	const paris = list("Paris", "eu");
	const { user, filter, saved } = await open({ ...paris, account: { ...paris.account, signIns }, models: [model("eu"), { provider: "openai", id: "gpt-6.2", name: "GPT-6.2", isDefault: true }] });
	await filter();
	await user.click(screen.getAllByRole("button", { name: /Paris/ })[1]);
	await user.click(screen.getByRole("option", { name: /Account default/ }));
	expect(saved).toEqual(["default"]);
});

it("without an account of its own marks a quick pick only an API key runs, and asks across regions", async () => {
	const user = userEvent.setup();
	const saved: string[] = [];
	const chip = (...lists: AccountModelList[]) => (
		<I18nProvider>
			<HarnessSettingsChip account={{ id: "gone", label: null, status: "removed" }} choice={null} lists={lists} limits={null} onRoute={async (route) => { saved.push(route.key); return null; }}
				onDefaultModel={vi.fn()} running={false} disabled={false} onOpen={vi.fn()} onMode={vi.fn()} onThinkingLevel={vi.fn()} open={null} />
		</I18nProvider>
	);
	const { rerender } = render(chip(list("One", "us")));
	await user.click(screen.getByTestId("harness-settings-chip"));
	expect(screen.getByRole("radio", { name: /Opus/ }).textContent).toContain("API");
	rerender(chip(list("One", "us"), list("Two", "eu")));
	await user.click(screen.getByRole("radio", { name: /Opus/ }));
	expect(within(screen.getByTestId("harness-route-step")).getAllByRole("radio")).toHaveLength(2);
	expect(saved).toEqual([]);
});

it("offers no account default under another sign-in while nothing says which one it pays with", async () => {
	const paris = list("Paris");
	const signIns = [{ provider, type: "api_key" as const }, { provider: "openai", type: "oauth" as const }];
	const { user, filter } = await open({ ...paris, account: { ...paris.account, signIns } });
	for (const row of [0, 1]) {
		await filter();
		await user.click(screen.getAllByRole("button", { name: /Paris/ })[row]);
		expect(screen.queryByRole("option", { name: /Account default/ })).toBeNull();
	}
});

it("names every sign-in of the chat's account while nothing says which one its default pays with", async () => {
	const paris = list("Paris");
	const signIns = [{ provider, type: "api_key" as const }, { provider: "openai", type: "oauth" as const }];
	await open({ ...paris, account: { ...paris.account, signIns } }, null);
	expect(screen.getByTestId("harness-account-button")).toHaveTextContent(/Bedrock.*ChatGPT/);
});
