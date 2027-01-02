import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubagentAccountQuestion, SubagentProvider, SubagentRoleChoice, SubagentRoleView, SubagentSetupItem } from "../../../shared/harness-subagent-roles";
import { I18nProvider } from "../../i18n";
import { SubagentRoleList } from "../SubagentRoleList";
import { SubagentSetupCard } from "../SubagentSetupCard";
import { useSubagentSetup } from "../subagent-roles";

const request = vi.hoisted(() => ({
	listHarnessAccounts: vi.fn(),
	listHarnessModels: vi.fn(),
	getHarnessSubagentRoles: vi.fn(),
	setHarnessSubagentRole: vi.fn(),
	setHarnessSubagentAccount: vi.fn(),
	getHarnessSubagentSetup: vi.fn(),
	answerHarnessSubagentSetup: vi.fn(),
	getHarnessSubagentKinds: vi.fn(),
	saveHarnessSubagentKind: vi.fn(),
	removeHarnessSubagentKind: vi.fn(),
	getProjects: vi.fn(),
}));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("../../confirm", () => ({ confirm }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const account = (id: string, label: string, provider: string) => ({ id, label, email: null, signIns: [{ provider, type: "oauth" }] });
const model = (provider: string, id: string, name: string, images = true) => ({ provider, id, name, thinkingLevels: ["low", "high"], isDefault: true, images });
const OPUS = { model: { provider: "anthropic", id: "opus" }, thinkingLevel: null };
const terra: SubagentRoleChoice = { accountId: "a3", accountLabel: "Work", model: { provider: "openai", id: "terra" }, modelLabel: "Terra", thinkingLevel: "high", payment: "subscription" };
const openai: SubagentProvider = { provider: "openai", chosen: null, options: [{ accountId: "a2", label: "Work", payment: "subscription" }, { accountId: "a3", label: "Work", payment: "subscription" }] };
const view = (over: Partial<SubagentRoleView> = {}): SubagentRoleView => ({ shared: {}, chat: {}, providers: [], chatKeys: [], ...over });
const accountItem = (question: Partial<SubagentAccountQuestion> = {}): SubagentSetupItem => ({
	key: "account:openai", role: "worker", jobs: [{ id: "c1", label: "Fix the parser" }],
	account: { provider: "openai", why: { code: "limit", account: "Work", until: null }, options: [openai.options[0]], waits: true, ...question },
});
const items: SubagentSetupItem[] = [
	{ key: "role:vision", role: "vision", jobs: [{ id: "c1", label: "Read a screenshot" }, { id: "c2", label: "Compare two" }], images: { model: "Terra", usable: [{ model: OPUS.model, name: "Opus" }] } },
	{ key: "attempt:c9", role: "scout", jobs: [{ id: "c4", label: "Find callers" }], replaces: { problem: { code: "refused", account: "Work" }, current: OPUS } },
];

beforeEach(() => {
	vi.clearAllMocks();
	request.listHarnessAccounts.mockResolvedValue({ accounts: [account("a1", "Claude", "anthropic"), account("a2", "Work", "openai"), account("a3", "Work", "openai")], defaultId: "a1" });
	request.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => [accountId === "a1" ? model("anthropic", "opus", "Opus") : model("openai", "terra", "Terra", false)]);
	request.answerHarnessSubagentSetup.mockResolvedValue({ problems: {} });
	request.getHarnessSubagentSetup.mockResolvedValue([]);
	request.getHarnessSubagentRoles.mockResolvedValue(view());
	request.getHarnessSubagentKinds.mockResolvedValue({ status: "ok", kinds: [], unknown: [] });
});

const card = (list = items) => render(<I18nProvider><SubagentSetupCard projectId="p" taskId="t" items={list} /></I18nProvider>);
const start = () => screen.getByTestId("subagent-setup-start");
const roleList = (ids: { projectId: string; taskId: string } | null = null) => render(<I18nProvider><SubagentRoleList ids={ids} /></I18nProvider>);

describe("SubagentSetupCard", () => {
	it("offers Vision only what can run now, and saves the pick for every chat unless told otherwise", async () => {
		request.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => [accountId === "a1" ? model("anthropic", "opus", "Opus") : model("openai", "spent", "Spent")]);
		card([items[0]]);
		await waitFor(() => expect(start()).toBeEnabled());
		await userEvent.click(screen.getByLabelText("Model"));
		await waitFor(() => expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([expect.stringContaining("Opus")]));
		await userEvent.keyboard("{Escape}");
		await userEvent.click(start());
		expect(request.answerHarnessSubagentSetup).toHaveBeenCalledExactlyOnceWith({ projectId: "p", taskId: "t", scope: "shared", answers: [{ key: "role:vision", pick: expect.objectContaining(OPUS) }] });
	});

	it("drops a picked model once another job joined that it cannot do", async () => {
		request.listHarnessModels.mockResolvedValue([model("anthropic", "opus", "Opus"), model("anthropic", "deep", "Deep")]);
		const offer = (...names: string[]): SubagentSetupItem => ({ ...items[0], images: { model: "Terra", usable: names.map((name) => ({ model: { provider: "anthropic", id: name.toLowerCase() }, name })) } });
		const { rerender } = card([offer("Deep", "Opus")]);
		await waitFor(() => expect(start()).toBeEnabled());
		await userEvent.click(screen.getByLabelText("Model"));
		await userEvent.click(await screen.findByRole("option", { name: /Opus/ }));
		rerender(<I18nProvider><SubagentSetupCard projectId="p" taskId="t" items={[offer("Deep")]} /></I18nProvider>);
		await userEvent.click(start());
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].answers).toEqual([{ key: "role:vision", pick: expect.objectContaining({ model: { provider: "anthropic", id: "deep" } }) }]);
	});

	it("keeps the choice in this chat when that is ticked", async () => {
		card();
		await waitFor(() => expect(start()).toBeEnabled());
		await userEvent.click(screen.getByTestId("subagent-setup-only-chat"));
		await userEvent.click(start());
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].scope).toBe("chat");
	});

	it("cancels one question's subagents only", async () => {
		card();
		const [vision] = screen.getAllByTestId("subagent-setup-item");
		await userEvent.click(within(vision).getByTestId("subagent-setup-cancel"));
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].answers).toEqual([{ key: "role:vision" }]);
	});

	it("says that a key costs money, and gives it no main button", () => {
		card([accountItem({ why: { code: "key", account: "Work" }, options: [{ accountId: "a2", label: "Work", payment: "api" }] })]);
		expect(screen.getByTestId("subagent-account-why")).toHaveTextContent("Only an API key can run this on OpenAI. Pay for each request?");
		for (const button of ["subagent-account-once", "subagent-account-use"]) expect(screen.getByTestId(button)).not.toHaveClass("primary");
	});

	it("keeps an account only when told to, and has nothing to choose while it can only wait", async () => {
		const { unmount } = card([accountItem()]);
		await userEvent.click(screen.getByTestId("subagent-account-once"));
		expect(request.answerHarnessSubagentSetup).toHaveBeenCalledExactlyOnceWith({ projectId: "p", taskId: "t", scope: "shared", answers: [{ key: "account:openai", accountId: "a2", once: true }] });
		unmount();
		card([accountItem({ options: [] })]);
		expect(screen.queryByTestId("subagent-account-use")).not.toBeInTheDocument();
		await userEvent.click(screen.getByTestId("subagent-setup-cancel"));
		expect(request.answerHarnessSubagentSetup.mock.calls[1][0].answers).toEqual([{ key: "account:openai" }]);
	});
});

describe("a limit another provider can take over", () => {
	const limited = (): SubagentSetupItem => ({ ...accountItem({ options: [] }), moves: { jobs: ["c1"], out: [{ accountId: "a2", provider: "openai" }, { accountId: "a3", provider: "openai" }] }, keeps: { roles: ["worker"], scope: "shared" } });
	const pickOpus = async () => {
		await userEvent.click(await screen.findByRole("button", { name: "Model" }));
		expect(screen.queryByRole("option", { name: "Terra" })).not.toBeInTheDocument();
		await userEvent.click(await screen.findByRole("option", { name: "Opus" }));
	};
	const sent = () => request.answerHarnessSubagentSetup.mock.calls.map(([call]) => call.answers);

	it("starts on the account shown, and keeps the model only when that is ticked", async () => {
		card([limited()]);
		await pickOpus();
		await userEvent.click(screen.getByTestId("subagent-move-start"));
		await userEvent.click(screen.getByTestId("subagent-setup-keep"));
		await userEvent.click(screen.getByTestId("subagent-move-start"));
		const answer = { key: "account:openai", pick: OPUS, accountId: "a1", payment: "subscription", jobs: ["c1"] };
		expect(sent()).toEqual([[answer], [{ ...answer, keep: "shared" }]]);
	});

	it("keeps a restarted one's model only where the ticked box said", async () => {
		const at = (scope: "chat" | "shared") => <I18nProvider><SubagentSetupCard projectId="p" taskId="t" items={[{ ...items[1], keeps: { roles: ["scout"], scope } }]} /></I18nProvider>;
		const { rerender } = render(at("chat"));
		await waitFor(() => expect(start()).toBeEnabled());
		await userEvent.click(screen.getByTestId("subagent-setup-keep"));
		rerender(at("shared"));
		await userEvent.click(start());
		await userEvent.click(screen.getByTestId("subagent-setup-keep"));
		await userEvent.click(start());
		expect(sent()).toEqual([[{ key: "attempt:c9", pick: OPUS }], [{ key: "attempt:c9", pick: OPUS, keep: "shared" }]]);
	});

	it("does not keep a model that took the place of the one shown when the box was ticked", async () => {
		const late = Promise.withResolvers<void>();
		request.listHarnessAccounts.mockResolvedValue({ accounts: [account("late", "Claude", "anthropic"), account("early", "Work", "openai")], defaultId: "late" });
		request.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => {
			if (accountId !== "late") return [model("openai", "terra", "Terra")];
			await late.promise;
			return [model("anthropic", "opus", "Opus")];
		});
		card([{ ...items[1], replaces: { problem: { code: "refused", account: "Work" }, current: null }, keeps: { roles: ["scout"], scope: "shared" } }]);
		await waitFor(() => expect(start()).toBeEnabled());
		expect(screen.getByLabelText("Model")).toHaveTextContent("Terra");
		await userEvent.click(screen.getByTestId("subagent-setup-keep"));
		late.resolve();
		await waitFor(() => expect(screen.getByLabelText("Model")).toHaveTextContent("Opus"));
		await userEvent.click(start());
		expect(sent()).toEqual([[{ key: "attempt:c9", pick: OPUS }]]);
	});

	it("offers the efforts of the account that pays, and drops one the next account lacks", async () => {
		request.listHarnessAccounts.mockResolvedValue({ accounts: [account("a1", "One", "anthropic"), account("a4", "Two", "anthropic")], defaultId: "a1" });
		request.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => [{ ...model("anthropic", "opus", "Opus"), thinkingLevels: accountId === "a1" ? ["low", "high"] : ["low"] }]);
		card([limited()]);
		await pickOpus();
		const options = async (field: string) => {
			await userEvent.click(screen.getByRole("combobox", { name: field }));
			return screen.findAllByRole("option");
		};
		await userEvent.click((await options("Effort"))[2]);
		await userEvent.click((await options("Account that pays"))[1]);
		await userEvent.click(screen.getByTestId("subagent-move-start"));
		expect(sent()).toEqual([[{ key: "account:openai", pick: OPUS, accountId: "a4", payment: "subscription", jobs: ["c1"] }]]);
		expect(await options("Effort")).toHaveLength(2);
	});

	it("names the key that pays, not the spent plan beside it, and never turns a plan's button into the key's", async () => {
		request.listHarnessAccounts.mockResolvedValue({ accounts: [{ ...account("b", "Both", "openai-codex"), signIns: [{ provider: "openai-codex", type: "oauth", email: "plan@example.test" }, { provider: "openai", type: "api_key" }] }], defaultId: "b" });
		request.listHarnessModels.mockResolvedValue([model("openai-codex", "terra", "Terra"), { ...model("openai", "terra", "Terra"), defaultEffort: "high" }]);
		const pickTerra = async () => {
			await userEvent.click(await screen.findByRole("button", { name: "Model" }));
			await userEvent.click(await screen.findByRole("option", { name: "Terra" }));
		};
		const at = (out: { accountId: string; provider: string }[]) => <I18nProvider><SubagentSetupCard projectId="p" taskId="t" items={[{ ...limited(), moves: { jobs: ["c1"], out } }]} /></I18nProvider>;
		const { rerender } = render(at([]));
		await pickTerra();
		expect(screen.getByTestId("subagent-move")).toHaveTextContent("plan@example.test");
		rerender(at([{ accountId: "b", provider: "openai-codex" }]));
		expect(screen.queryByTestId("subagent-move-start")).not.toBeInTheDocument();
		await pickTerra();
		expect(screen.getByTestId("subagent-move")).not.toHaveTextContent("plan@example.test");
		// The effort the key will be charged for.
		expect(screen.getByRole("combobox", { name: "Effort" })).toHaveTextContent("High");
		await userEvent.click(screen.getByTestId("subagent-move-start"));
		expect(sent()).toMatchObject([[{ pick: { model: { provider: "openai" } }, accountId: "b", payment: "api" }]]);
	});

	it("tells two keys apart that would be charged, though each account has a plan too", async () => {
		request.listHarnessAccounts.mockResolvedValue({ accounts: ["b", "c"].map((id) => ({ ...account(id, id, "openai-codex"), named: "auto", signIns: [{ provider: "openai-codex", type: "oauth", email: `${id}@example.test` }, { provider: "openai", type: "api_key" }] })), defaultId: "b" });
		request.listHarnessModels.mockResolvedValue([model("openai-codex", "terra", "Terra"), model("openai", "terra", "Terra")]);
		card([{ ...limited(), moves: { jobs: ["c1"], out: ["b", "c"].map((accountId) => ({ accountId, provider: "openai-codex" })) } }]);
		await userEvent.click(await screen.findByRole("button", { name: "Model" }));
		await userEvent.click(await screen.findByRole("option", { name: "Terra" }));
		await userEvent.click(screen.getByRole("combobox", { name: "Account that pays" }));
		const rows = (await screen.findAllByRole("option")).map((row) => row.textContent);
		expect(new Set(rows).size).toBe(2);
	});
});

describe("useSubagentSetup", () => {
	it("follows this chat's pushes and ignores another chat's", async () => {
		const Probe = () => <p data-testid="probe">{useSubagentSetup("p", "t").map((item) => item.key).join(",")}</p>;
		render(<Probe />);
		const push = (taskId: string, list: SubagentSetupItem[]) => act(() => void window.dispatchEvent(new CustomEvent("rpc:harnessSubagentSetupChanged", { detail: { taskId, items: list } })));
		push("other", items);
		expect(screen.getByTestId("probe")).toHaveTextContent("");
		push("t", items);
		expect(screen.getByTestId("probe")).toHaveTextContent("role:vision,attempt:c9");
	});
});

describe("SubagentRoleList", () => {
	it("tells two accounts of one name apart, and saves the one picked for the provider", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue(view({ shared: { worker: terra }, providers: [{ ...openai, chosen: "a3" }] }));
		request.setHarnessSubagentAccount.mockResolvedValue({ settings: view({ providers: [{ ...openai, chosen: "a2" }] }) });
		roleList();
		const field = await screen.findByTestId("subagent-account-openai");
		await waitFor(() => expect(field).toHaveTextContent("(2)"));
		await userEvent.click(within(field).getByRole("combobox"));
		await userEvent.click(await screen.findByRole("option", { name: /\(1\)/ }));
		expect(request.setHarnessSubagentAccount).toHaveBeenCalledExactlyOnceWith({ provider: "openai", accountId: "a2" });
		await waitFor(() => expect(screen.getByTestId("subagent-account-openai")).toHaveTextContent("(1)"));
	});
});

describe("the user's own subagents", () => {
	const reviewer = { id: "k", revision: 3, updatedAt: "", name: "Reviewer", when: "Reviews a change.", access: "read", instructions: "Look.", choice: null, projectId: null } as const;
	const list = (...kinds: object[]) => request.getHarnessSubagentKinds.mockResolvedValue({ status: "ok", kinds, unknown: [] });
	const inputOf = ({ id: _id, revision: _revision, updatedAt: _at, ...input }: typeof reviewer) => input;
	beforeEach(() => {
		request.getProjects.mockResolvedValue([]);
		request.saveHarnessSubagentKind.mockResolvedValue({ ok: true, kind: reviewer });
		request.removeHarnessSubagentKind.mockResolvedValue({ ok: true });
	});

	it("are duplicated and deleted from their form", async () => {
		list(reviewer);
		roleList();
		await userEvent.click(await screen.findByTestId("subagent-kind-edit"));
		await userEvent.click(screen.getByTestId("subagent-kind-duplicate"));
		expect(screen.getByTestId("subagent-kind-name")).toHaveValue("Reviewer copy");
		await userEvent.click(screen.getByTestId("subagent-kind-save"));
		expect(request.saveHarnessSubagentKind).toHaveBeenCalledExactlyOnceWith({ input: { ...inputOf(reviewer), name: "Reviewer copy" } });
		await userEvent.click(await screen.findByTestId("subagent-kind-edit"));
		confirm.mockResolvedValue(false);
		await userEvent.click(screen.getByTestId("subagent-kind-delete"));
		expect(request.removeHarnessSubagentKind).not.toHaveBeenCalled();
		confirm.mockResolvedValue(true);
		await userEvent.click(screen.getByTestId("subagent-kind-delete"));
		expect(request.removeHarnessSubagentKind).toHaveBeenCalledExactlyOnceWith({ id: "k" });
		expect(screen.queryByTestId("subagent-kind-form")).not.toBeInTheDocument();
	});

	it("leave the built-in ones working when their file cannot be read", async () => {
		request.getHarnessSubagentKinds.mockResolvedValue({ status: "damaged" });
		roleList();
		expect(await screen.findByTestId("own-subagents-damaged")).toHaveTextContent("harness-subagent-kinds.json");
		expect(screen.getByTestId("subagent-role-worker")).toBeVisible();
		expect(screen.queryByTestId("subagent-kind-new")).not.toBeInTheDocument();
	});
});
