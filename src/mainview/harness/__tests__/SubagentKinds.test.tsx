import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubagentKindInput, SubagentKindProposal } from "../../../shared/harness-subagent-kinds";
import { I18nProvider } from "../../i18n";
import { SubagentKindForm, NEW_KIND } from "../SubagentKindForm";
import { SubagentKindProposalCard } from "../SubagentKindProposalCard";
import { useKindProposals } from "../subagent-kinds";

const request = vi.hoisted(() => ({ answerHarnessSubagentKindProposal: vi.fn(), getHarnessSubagentKindProposals: vi.fn(), getProjects: vi.fn(), getHarnessSubagentRoles: vi.fn(), listHarnessAccounts: vi.fn(), listHarnessModels: vi.fn() }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
vi.mock("../../confirm", () => ({ confirm }));

const reviewer: SubagentKindInput = { name: "Reviewer", when: "Reviews a change.", access: "read", instructions: "Look for bugs.", choice: null, projectId: null };
const saved = { ok: true, kind: { ...reviewer, id: "k", revision: 1, updatedAt: "" } } as const;
const onSubmit = vi.fn();
const onClose = vi.fn();
const field = (name: string) => screen.getByTestId(`subagent-kind-${name}`);

beforeEach(() => {
	vi.clearAllMocks();
	onSubmit.mockResolvedValue(saved);
	confirm.mockResolvedValue(true);
	request.getHarnessSubagentKindProposals.mockResolvedValue([]);
	request.getHarnessSubagentRoles.mockResolvedValue({ shared: {}, chat: {}, providers: [] });
	request.listHarnessAccounts.mockResolvedValue({ accounts: [], defaultId: null });
	request.getProjects.mockResolvedValue([{ id: "p", name: "Demo" }]);
});

const form = (start = NEW_KIND) => render(
	<I18nProvider>
		<SubagentKindForm title="New" start={start} renderModel={({ access }) => <span data-testid="model">{access}</span>} onSubmit={onSubmit} onClose={onClose} />
	</I18nProvider>,
);

describe("SubagentKindForm", () => {
	it("needs only a name and when to use it, and starts read-only", async () => {
		form();
		expect(field("save")).toBeDisabled();
		await userEvent.type(field("name"), " Reviewer ");
		await userEvent.type(field("when"), "Reviews a change.");
		await userEvent.click(field("save"));
		expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ ...reviewer, instructions: "" });
		await waitFor(() => expect(onClose).toHaveBeenCalled());
	});

	it("explains a built-in's name at the field and saves nothing", async () => {
		form({ ...reviewer, name: "Scout" });
		await userEvent.click(field("save"));
		expect(field("name-problem")).toHaveTextContent("Scout is built in. Pick another name.");
		expect(field("name")).toHaveFocus();
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("keeps the text and says what to do when the host refuses", async () => {
		onSubmit.mockResolvedValue({ ok: false, reason: "problems", problems: { name: "taken" } });
		form(reviewer);
		await userEvent.click(field("save"));
		expect(await screen.findByTestId("subagent-kind-name-problem")).toHaveTextContent("You already have a subagent called Reviewer");
		onSubmit.mockResolvedValue({ ok: false, reason: "changed", kind: saved.kind });
		await userEvent.click(field("save"));
		expect(await screen.findByTestId("subagent-kind-error")).toHaveTextContent("Another window saved this subagent");
		expect(field("instructions")).toHaveValue("Look for bugs.");
		expect(onClose).not.toHaveBeenCalled();
	});

	it("moves between the levels with the arrows and tells the model field", async () => {
		form(reviewer);
		await userEvent.click(field("access-read"));
		await userEvent.keyboard("{ArrowDown}{ArrowDown}");
		expect(field("access-write")).toHaveAttribute("aria-checked", "true");
		expect(field("access-write")).toHaveFocus();
		expect(screen.getByTestId("model")).toHaveTextContent("write");
	});

	it("can be kept to one project", async () => {
		form(reviewer);
		await userEvent.click(field("more"));
		await userEvent.click(screen.getByRole("button", { name: /Available in/ }));
		await userEvent.click(await screen.findByRole("option", { name: "Demo" }));
		await userEvent.click(field("save"));
		expect(onSubmit).toHaveBeenCalledWith({ ...reviewer, projectId: "p" });
	});

	it("asks before it drops typed text, and not without any", async () => {
		confirm.mockResolvedValue(false);
		form(reviewer);
		await userEvent.type(field("instructions"), " More.");
		await userEvent.keyboard("{Escape}");
		expect(confirm).toHaveBeenCalledOnce();
		expect(onClose).not.toHaveBeenCalled();
		await userEvent.type(field("instructions"), "{Backspace>6/}");
		await userEvent.keyboard("{Escape}");
		expect(confirm).toHaveBeenCalledOnce();
		expect(onClose).toHaveBeenCalledOnce();
	});
});

const proposal: SubagentKindProposal = { id: "x", at: "2026-12-24T00:00:00Z", input: { ...reviewer, instructions: "Line one.\nLine two.", projectId: "p" } };
const card = () => render(<I18nProvider><SubagentKindProposalCard projectId="p" taskId="t" proposal={proposal} /></I18nProvider>);
const answered = (answer: object) => ({ projectId: "p", taskId: "t", proposalId: "x", answer });

describe("SubagentKindProposalCard", () => {
	it("shows all of it before it can be added, and sends only its id", async () => {
		request.answerHarnessSubagentKindProposal.mockResolvedValue(saved);
		card();
		expect(screen.getByTestId("subagent-kind-proposal-instructions").textContent).toBe("Line one.\nLine two.");
		for (const text of ["Reviews a change.", "Read only", "Same as Scout", "This project only"]) expect(screen.getByText(text)).toBeInTheDocument();
		await userEvent.click(screen.getByTestId("subagent-kind-proposal-add"));
		expect(request.answerHarnessSubagentKindProposal).toHaveBeenCalledExactlyOnceWith(answered({ kind: "add" }));
	});

	it("sends what the user made of it", async () => {
		request.answerHarnessSubagentKindProposal.mockResolvedValue(saved);
		card();
		await userEvent.click(screen.getByTestId("subagent-kind-proposal-edit"));
		await userEvent.type(field("name"), " two");
		await userEvent.click(field("save"));
		expect(request.answerHarnessSubagentKindProposal).toHaveBeenCalledWith(answered({ kind: "edited", input: { ...proposal.input, name: "Reviewer two" } }));
		await waitFor(() => expect(screen.queryByTestId("subagent-kind-form")).toBeNull());
	});

	it("says why it was not added", async () => {
		request.answerHarnessSubagentKindProposal.mockResolvedValue({ ok: false, reason: "problems", problems: { name: "taken" } });
		card();
		await userEvent.click(screen.getByTestId("subagent-kind-proposal-add"));
		expect(await screen.findByRole("alert")).toHaveTextContent("You already have a subagent called Reviewer");
	});
});

describe("useKindProposals", () => {
	it("follows its own chat, and a late first read never brings an answered card back", async () => {
		let read: (value: SubagentKindProposal[]) => void = () => {};
		request.getHarnessSubagentKindProposals.mockReturnValue(new Promise((resolve) => (read = resolve)));
		const Probe = () => <p data-testid="probe">{useKindProposals("p", "t").map((each) => each.id).join(",")}</p>;
		render(<Probe />);
		const push = (taskId: string, proposals: SubagentKindProposal[]) => act(() => void window.dispatchEvent(new CustomEvent("rpc:harnessSubagentKindProposalsChanged", { detail: { projectId: "p", taskId, proposals } })));
		push("other", [proposal]);
		expect(screen.getByTestId("probe")).toHaveTextContent("");
		push("t", []);
		await act(async () => read([proposal]));
		expect(screen.getByTestId("probe")).toHaveTextContent("");
		push("t", [proposal]);
		expect(screen.getByTestId("probe")).toHaveTextContent("x");
	});
});
