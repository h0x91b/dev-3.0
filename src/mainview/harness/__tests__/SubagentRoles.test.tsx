import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubagentAccountQuestion, SubagentProvider, SubagentRoleChoice, SubagentRoleView, SubagentSetupItem } from "../../../shared/harness-subagent-roles";
import { I18nProvider } from "../../i18n";
import { DecisionMarker } from "../DecisionDock";
import { SubagentRoleList } from "../SubagentRoleList";
import { SubagentRolesModal } from "../SubagentRolesModal";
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
const TERRA = { model: { provider: "openai", id: "terra" }, thinkingLevel: null };
const openai: SubagentProvider = { provider: "openai", chosen: null, suggested: "a3", options: [{ accountId: "a2", label: "Work", payment: "subscription" }, { accountId: "a3", label: "Work", payment: "subscription" }] };
const view = (over: Partial<SubagentRoleView> = {}): SubagentRoleView => ({ shared: {}, chat: {}, providers: [], ...over });
const accountItem = (question: Partial<SubagentAccountQuestion> = {}): SubagentSetupItem => ({
	key: "account:openai", role: "worker", jobs: [{ id: "c1", label: "Fix the parser" }],
	account: { provider: "openai", why: { code: "limit", account: "Work", until: null }, options: [openai.options[0]], suggested: "a2", ...question },
});
const items: SubagentSetupItem[] = [
	{ key: "role:worker", role: "worker", jobs: [{ id: "c1", label: "Fix the parser" }, { id: "c2", label: "Add export" }, { id: "c3", label: "Rename a key" }] },
	{ key: "role:scout", role: "scout", jobs: [{ id: "c4", label: "Find callers" }, { id: "c5", label: "Read notes" }] },
];
const attempt: SubagentSetupItem = { key: "attempt:c1", role: "worker", jobs: [{ id: "c9", label: "Finish the parser" }], replaces: { problem: { code: "signed-out", account: "Work", provider: "openai" }, current: OPUS } };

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
	it("asks once per role for five subagents and saves for every chat unless told otherwise", async () => {
		card();
		expect(screen.getAllByTestId("subagent-setup-item")).toHaveLength(2);
		await waitFor(() => expect(start()).toBeEnabled());
		await userEvent.click(start());
		expect(request.answerHarnessSubagentSetup).toHaveBeenCalledExactlyOnceWith({ projectId: "p", taskId: "t", scope: "shared", answers: [{ key: "role:worker", pick: OPUS }, { key: "role:scout", pick: OPUS }] });
	});

	it("keeps the choice in this chat when that is ticked", async () => {
		card();
		await waitFor(() => expect(start()).toBeEnabled());
		await userEvent.click(screen.getByTestId("subagent-setup-only-chat"));
		await userEvent.click(start());
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].scope).toBe("chat");
	});

	it("cancels one role's subagents only", async () => {
		card();
		const [worker] = screen.getAllByTestId("subagent-setup-item");
		await userEvent.click(within(worker).getByTestId("subagent-setup-cancel"));
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].answers).toEqual([{ key: "role:worker" }]);
	});

	it("says at the role why a pick was refused, with the account's name masked", async () => {
		request.answerHarnessSubagentSetup.mockResolvedValue({ problems: { "role:scout": { code: "model", account: "Claude", model: "Opus" } } });
		card();
		await waitFor(() => expect(start()).toBeEnabled());
		await userEvent.click(start());
		const problem = await screen.findByTestId("subagent-setup-problem");
		expect(problem).toHaveTextContent("Claude does not offer Opus.");
		expect(within(problem).getByText("Claude")).toHaveClass("streamer-private");
	});

	it("names why a failed subagent needs a replacement, and offers no place to save it", async () => {
		card([attempt]);
		expect(screen.getByTestId("subagent-setup-reason")).toHaveTextContent("Work is signed out of OpenAI. Your pick is used for this attempt only.");
		expect(screen.queryByTestId("subagent-setup-only-chat")).toBeNull();
		await waitFor(() => expect(start()).toBeEnabled());
	});

	const choose = async (trigger: string, option: string | RegExp) => {
		await userEvent.click(screen.getByRole("button", { name: new RegExp(trigger) }));
		await userEvent.click(await screen.findByRole("option", { name: option }));
	};

	it("asks for the account beside the model only while its provider has several and none is chosen", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue(view({ providers: [openai] }));
		card([items[0]]);
		await waitFor(() => expect(start()).toBeEnabled());
		expect(screen.queryByTestId("subagent-setup-account")).toBeNull();
		await choose("Model", /Terra/);
		expect(screen.getByTestId("subagent-setup-account")).toHaveTextContent("OpenAI account");
		await userEvent.click(start());
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].answers).toEqual([{ key: "role:worker", pick: TERRA, accountId: "a3" }]);
	});

	it.each([["subagent-account-use", {}], ["subagent-account-once", { once: true }]])("moves subagents whose account is at its limit with one click: %s", async (button, rest) => {
		card([accountItem()]);
		expect(screen.getByTestId("subagent-account-why")).toHaveTextContent("Work is at its limit.");
		expect(screen.queryByTestId("subagent-setup-start")).toBeNull();
		await userEvent.click(screen.getByTestId(button));
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].answers).toEqual([{ key: "account:openai", accountId: "a2", ...rest }]);
	});

	it("turns the waiting subagent down without an account", async () => {
		card([accountItem()]);
		await userEvent.click(screen.getByTestId("subagent-setup-cancel"));
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].answers).toEqual([{ key: "account:openai" }]);
	});

	it("says that a key costs money, and gives it no main button", () => {
		card([accountItem({ why: { code: "key", account: "Work" }, options: [{ accountId: "a2", label: "Work", payment: "api" }] })]);
		expect(screen.getByTestId("subagent-account-why")).toHaveTextContent("Only an API key can run this on OpenAI. Pay for it by use?");
		expect(screen.getByTestId("subagent-account-use")).not.toHaveClass("primary");
		// The button is a flex box: text beside the account's name would lose the space between them.
		expect(screen.getByTestId("subagent-account-use").childNodes).toHaveLength(1);
		expect(screen.getByText(/charges this API key for every request/)).toBeInTheDocument();
	});
});

describe("DecisionMarker", () => {
	it("says while it is on screen, and takes it back when it goes", () => {
		let report: (entries: { isIntersecting: boolean }[]) => void = () => {};
		vi.stubGlobal("IntersectionObserver", class {
			constructor(callback: typeof report) {
				report = callback;
			}
			observe() {}
			disconnect() {}
		});
		const onInView = vi.fn();
		const view = render(<I18nProvider><DecisionMarker taskId="t" count={1} onInView={onInView} /></I18nProvider>);
		report([{ isIntersecting: true }]);
		view.unmount();
		expect(onInView.mock.calls).toEqual([[true], [false]]);
		vi.unstubAllGlobals();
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
		expect(screen.getByTestId("probe")).toHaveTextContent("role:worker,role:scout");
	});
});

describe("SubagentRoleList", () => {
	const pickModel = async (role: string, option: string | RegExp) => {
		const row = await screen.findByTestId(`subagent-role-${role}`);
		await userEvent.click(within(row).getByRole("button", { name: /Model/ }));
		await userEvent.click(await screen.findByRole("option", { name: option }));
	};

	it("shows no account while no provider has several, nor in a chat's own settings", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue(view({ shared: { worker: terra }, providers: [{ ...openai, options: openai.options.slice(0, 1) }] }));
		const one = roleList();
		expect(await screen.findByTestId("subagent-role-worker")).toHaveTextContent("Terra");
		expect(screen.queryByTestId("subagent-accounts")).toBeNull();
		one.unmount();
		request.getHarnessSubagentRoles.mockResolvedValue(view({ providers: [openai] }));
		roleList({ projectId: "p", taskId: "t" });
		await screen.findByTestId("subagent-role-worker");
		expect(screen.queryByTestId("subagent-accounts")).toBeNull();
	});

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

	it("saves a picked model at once, for every chat", async () => {
		request.setHarnessSubagentRole.mockResolvedValue({ settings: view({ shared: { worker: terra } }) });
		roleList();
		await pickModel("worker", /Terra/);
		expect(request.setHarnessSubagentRole).toHaveBeenCalledExactlyOnceWith({ scope: "shared", role: "worker", pick: TERRA });
		await waitFor(() => expect(screen.getByTestId("subagent-role-worker")).toHaveTextContent("High"));
	});

	it("offers Vision only models that read images", async () => {
		roleList();
		const row = await screen.findByTestId("subagent-role-vision");
		await userEvent.click(within(row).getByRole("button", { name: /Model/ }));
		await screen.findByRole("option", { name: /Opus/ });
		expect(screen.queryByRole("option", { name: /Terra/ })).toBeNull();
	});

	it("goes back from a chat's own choice to the shared one", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue(view({ shared: { worker: terra }, chat: { worker: { ...terra, modelLabel: "Luna", model: { provider: "openai", id: "luna" } } } }));
		request.setHarnessSubagentRole.mockResolvedValue({ settings: view({ shared: { worker: terra } }) });
		roleList({ projectId: "p", taskId: "t" });
		await pickModel("worker", "Same as every chat: Terra");
		expect(request.setHarnessSubagentRole).toHaveBeenCalledWith({ projectId: "p", taskId: "t", scope: "chat", role: "worker", pick: null });
		await waitFor(() => expect(screen.getByTestId("subagent-role-worker")).toHaveTextContent("Same as every chat: Terra"));
	});

	it("says at the role why it was not saved", async () => {
		request.setHarnessSubagentRole.mockResolvedValue({ problem: { code: "no-account", provider: "openai" } });
		roleList();
		await pickModel("worker", /Terra/);
		expect(await screen.findByTestId("subagent-role-worker-problem")).toHaveTextContent("No account is signed in to OpenAI.");
	});
});

describe("SubagentRolesModal", () => {
	it("closes on a click on the backdrop, never on a press that began inside", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue(view());
		const onClose = vi.fn();
		render(<I18nProvider><SubagentRolesModal projectId="p" taskId="t" onClose={onClose} /></I18nProvider>);
		const dialog = await screen.findByRole("dialog");
		const backdrop = dialog.parentElement as HTMLElement;
		const user = userEvent.setup();
		await user.pointer([{ keys: "[MouseLeft>]", target: screen.getByRole("button", { name: "Done" }) }, { target: backdrop }, { keys: "[/MouseLeft]", target: backdrop }]);
		expect(onClose).not.toHaveBeenCalled();
		await user.click(backdrop);
		expect(onClose).toHaveBeenCalledOnce();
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

	it("stand in the settings and not in a chat's own choices, which has three rows", async () => {
		list();
		const settings = roleList();
		expect(await screen.findByTestId("own-subagents-empty")).toBeVisible();
		settings.unmount();
		roleList({ projectId: "p", taskId: "t" });
		expect(await screen.findByTestId("subagent-role-vision")).toBeVisible();
		expect(screen.queryByTestId("own-subagents")).not.toBeInTheDocument();
	});

	it("follow their role until a model is picked in the row, which is saved over the copy on screen", async () => {
		list(reviewer);
		request.getHarnessSubagentRoles.mockResolvedValue(view({ shared: { scout: terra } }));
		roleList();
		const row = await screen.findByTestId("own-subagent");
		const field = within(row).getByRole("button", { name: /Model/ });
		expect(field).toHaveTextContent("Same as Scout (Terra)");
		await userEvent.click(field);
		await userEvent.click(await screen.findByRole("option", { name: /Opus/ }));
		expect(request.saveHarnessSubagentKind).toHaveBeenCalledExactlyOnceWith({ input: { ...inputOf(reviewer), choice: { ...OPUS, modelLabel: "Opus" } }, edit: { id: "k", revision: 3 } });
	});

	it("say when their model is on no account", async () => {
		list({ ...reviewer, choice: { model: { provider: "anthropic", id: "gone" }, modelLabel: "Old", thinkingLevel: null } });
		roleList();
		expect(await screen.findByTestId("subagent-kind-model-problem")).toHaveTextContent("Old");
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
