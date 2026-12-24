import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubagentRoleChoice, SubagentSetupItem } from "../../../shared/harness-subagent-roles";
import { I18nProvider } from "../../i18n";
import { DecisionMarker } from "../DecisionDock";
import { SubagentRoleList } from "../SubagentRoleList";
import { SubagentRolePicker } from "../SubagentRolePicker";
import { SubagentRolesModal } from "../SubagentRolesModal";
import { SubagentSetupCard } from "../SubagentSetupCard";
import { useSubagentSetup } from "../subagent-roles";

const request = vi.hoisted(() => ({
	listHarnessAccounts: vi.fn(),
	listHarnessModels: vi.fn(),
	previewHarnessAutoAccount: vi.fn(),
	getModelCatalog: vi.fn(),
	getHarnessSubagentRoles: vi.fn(),
	setHarnessSubagentRole: vi.fn(),
	getHarnessSubagentSetup: vi.fn(),
	answerHarnessSubagentSetup: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const account = (id: string, label: string, provider: string) => ({ id, label, email: null, signIns: [{ provider, type: "oauth" }] });
const model = (provider: string, id: string, name: string, images = true) => ({ provider, id, name, thinkingLevels: ["low", "high"], isDefault: true, images });
const OPUS = { accountId: "a1", model: { provider: "anthropic", id: "opus" }, thinkingLevel: null };
const terra: SubagentRoleChoice = { accountId: "a3", accountLabel: "Work", model: { provider: "openai", id: "terra" }, modelLabel: "Terra", thinkingLevel: "high", payment: "subscription" };
const items: SubagentSetupItem[] = [
	{ key: "role:worker", role: "worker", jobs: [{ id: "c1", label: "Fix the parser" }, { id: "c2", label: "Add export" }, { id: "c3", label: "Rename a key" }] },
	{ key: "role:scout", role: "scout", jobs: [{ id: "c4", label: "Find callers" }, { id: "c5", label: "Read notes" }] },
];
const attempt: SubagentSetupItem = { key: "attempt:c1", role: "worker", jobs: [{ id: "c9", label: "Finish the parser" }], replaces: { problem: { code: "signed-out", account: "Work", provider: "openai" }, current: OPUS } };

beforeEach(() => {
	vi.clearAllMocks();
	request.listHarnessAccounts.mockResolvedValue({ accounts: [account("a1", "Claude", "anthropic"), account("a2", "Work", "openai"), account("a3", "Work", "openai")], defaultId: "a1" });
	request.listHarnessModels.mockImplementation(async ({ accountId }: { accountId: string }) => [accountId === "a1" ? model("anthropic", "opus", "Opus") : model("openai", "terra", "Terra", false)]);
	request.previewHarnessAutoAccount.mockResolvedValue(null);
	request.getModelCatalog.mockResolvedValue(null);
	request.answerHarnessSubagentSetup.mockResolvedValue({ problems: {} });
	request.getHarnessSubagentSetup.mockResolvedValue([]);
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
		expect(request.answerHarnessSubagentSetup.mock.calls[0]?.[0].answers).toEqual([{ key: "role:worker", pick: null }]);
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
});

describe("SubagentRolePicker", () => {
	const AUTO = { accountId: "auto", model: { provider: "openai", id: "terra" }, thinkingLevel: null };
	const picker = (props: Partial<ComponentProps<typeof SubagentRolePicker>>) => {
		const onChange = vi.fn();
		render(<I18nProvider><SubagentRolePicker role="worker" value={AUTO} onChange={onChange} idPrefix="x" {...props} /></I18nProvider>);
		return onChange;
	};
	const full = { ok: false, why: "limits", earliestResetAt: null, message: "", accounts: [] };

	it("offers Vision only models that read images", async () => {
		const onChange = picker({ role: "vision", value: { ...AUTO, accountId: "a2" } });
		expect(await screen.findByTestId("dev3-account-problem")).toBeInTheDocument();
		expect(onChange).toHaveBeenLastCalledWith(null);
	});

	it("starts nobody on Auto while every subscription is full, but lets Settings keep it", async () => {
		request.previewHarnessAutoAccount.mockResolvedValue(full);
		const now = picker({ startsNow: true });
		await waitFor(() => expect(screen.getByTestId("dev3-account-problem")).toHaveTextContent("at or near their limits"));
		expect(now).toHaveBeenLastCalledWith(null);
		const kept = picker({});
		await waitFor(() => expect(kept).toHaveBeenLastCalledWith(AUTO));
	});

	it("is not ready while nobody was picked to pay", async () => {
		const onChange = picker({ value: { ...AUTO, accountId: "unpicked" } });
		await screen.findByTestId("dev3-account-problem");
		expect(onChange).toHaveBeenLastCalledWith(null);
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
	it("tells two accounts of one name apart", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue({ shared: { worker: terra }, chat: {} });
		roleList();
		await waitFor(() => expect(screen.getByTestId("subagent-role-worker-choice")).toHaveTextContent("Terra · High · ChatGPT (OpenAI) (2) · no email or team known · “Work”"));
		expect(screen.getByTestId("subagent-role-scout-choice")).toHaveTextContent("Not chosen");
	});

	it("saves nothing until Save, then saves for every chat", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue({ shared: {}, chat: {} });
		request.setHarnessSubagentRole.mockResolvedValue({ settings: { shared: { worker: terra }, chat: {} } });
		roleList();
		await userEvent.click(await screen.findByTestId("subagent-role-worker-change"));
		await waitFor(() => expect(screen.getByTestId("subagent-role-worker-save")).toBeEnabled());
		expect(request.setHarnessSubagentRole).not.toHaveBeenCalled();
		await userEvent.click(screen.getByTestId("subagent-role-worker-save"));
		expect(request.setHarnessSubagentRole).toHaveBeenCalledExactlyOnceWith({ scope: "shared", role: "worker", pick: OPUS });
	});

	it("goes back from a chat's own choice to the shared one", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue({ shared: { worker: terra }, chat: { worker: { ...terra, modelLabel: "Luna" } } });
		request.setHarnessSubagentRole.mockResolvedValue({ settings: { shared: { worker: terra }, chat: {} } });
		roleList({ projectId: "p", taskId: "t" });
		const reset = await screen.findByRole("button", { name: "Use global settings" });
		await userEvent.click(reset);
		expect(request.setHarnessSubagentRole).toHaveBeenCalledWith({ projectId: "p", taskId: "t", scope: "chat", role: "worker", pick: null });
		await waitFor(() => expect(screen.getByTestId("subagent-role-worker-choice")).toHaveTextContent("Terra"));
		expect(screen.queryByTestId("subagent-role-worker-reset")).toBeNull();
	});
});

describe("SubagentRolesModal", () => {
	it("closes on a click on the backdrop, never on a press that began inside", async () => {
		request.getHarnessSubagentRoles.mockResolvedValue({ shared: {}, chat: {} });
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
