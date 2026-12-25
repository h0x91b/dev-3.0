import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SecretRequestModal from "../SecretRequestModal";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import type { SecretRequest } from "../../../shared/secret-request";
import { setSensitiveProjectIds } from "../../sensitive-projects";
import { setStreamerMode } from "../../streamer-mode";

vi.mock("../../rpc", () => ({ api: { request: { respondToSecretRequest: vi.fn(), resolveTaskPrRef: vi.fn(async () => null) } } }));
const request: SecretRequest = { requestId: "r", projectId: "p", taskId: "t", taskTitle: "Upload", env: "TOKEN", command: ["node", "upload.mjs", "a b"], cwd: "/worktree", expiresAt: Date.now() + 60_000, runStartedAt: null };
const respond = vi.mocked(api.request.respondToSecretRequest);
beforeEach(() => { respond.mockReset().mockResolvedValue(true); });
afterEach(cleanup);
const mount = () => render(<I18nProvider><SecretRequestModal request={request} onDone={() => {}} /></I18nProvider>);

describe("secret dialog", () => {
	it("blurs the task title and command for a sensitive board in streamer mode", () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["p"], true);
		try {
			mount();
			expect(screen.getByText("Upload").className).toContain("streamer-private");
			expect(screen.getByText(JSON.stringify(request.command, null, 2), { normalizer: (text) => text }).className).toContain("streamer-private");
			expect(document.querySelector('label[for="secret-value"]')?.className).toContain("streamer-private");
		} finally {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		}
	});
	it("leaves the task title readable for a board that is not sensitive", () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["other"], true);
		try {
			mount();
			expect(screen.getByText("Upload").className).not.toContain("streamer-private");
		} finally {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		}
	});
	it("opens the asking task from its number and title, without answering", () => {
		render(<I18nProvider><SecretRequestModal request={{ ...request, taskSeq: 12 }} onDone={() => {}} /></I18nProvider>);
		fireEvent.click(screen.getByRole("button", { name: "Open task Upload" }));
		expect(api.request.resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:12", contextProjectId: "p", taskId: "t" });
		expect(screen.getByRole("button", { name: "Open task #12" })).toBeInTheDocument();
		expect(respond).not.toHaveBeenCalled();
	});
	it("shows exact command and a masked input excluded from automatic capture", () => {
		mount();
		expect(screen.getByText(JSON.stringify(request.command, null, 2), { normalizer: (text) => text })).toBeInTheDocument();
		const input = screen.getByLabelText("Secret for TOKEN");
		expect(input).toHaveAttribute("type", "password");
		expect(input).toHaveAttribute("autocomplete", "off");
		expect(input).toHaveAttribute("data-ph-mask");
		expect(screen.getByRole("dialog")).toHaveClass("ph-no-capture");
		expect(screen.getByRole("button", { name: "Decline" })).toHaveFocus();
	});
	it("submits once and clears the field before the RPC completes", async () => {
		let submitted: unknown;
		respond.mockImplementation((params) => { submitted = { ...params }; return new Promise(() => {}); });
		mount();
		const user = userEvent.setup();
		const input = screen.getByLabelText("Secret for TOKEN");
		await user.click(input);
		await user.type(input, "test-private-value");
		await user.click(screen.getByRole("button", { name: "Use secret and run" }));
		expect(input).toHaveValue("");
		expect(submitted).toEqual({ requestId: "r", secret: "test-private-value" });
		expect(respond).toHaveBeenCalledTimes(1);
	});
	it("declines without sending the value", async () => {
		mount();
		const user = userEvent.setup();
		const input = screen.getByLabelText("Secret for TOKEN");
		await user.click(input);
		await user.type(input, "test-value");
		await user.click(screen.getByRole("button", { name: "Decline" }));
		expect(respond).toHaveBeenCalledWith({ requestId: "r" });
		expect(input).toHaveValue("");
	});
	it("clears the value when another client resolves or the dialog unmounts", async () => {
		const { unmount } = mount();
		const user = userEvent.setup();
		const input = screen.getByLabelText("Secret for TOKEN");
		await user.click(input);
		await user.type(input, "test-value");
		unmount();
		expect(input).toHaveValue("");
	});
	it("shows no transport warning on a protected connection", () => {
		mount();
		expect(screen.queryByRole("checkbox")).toBeNull();
		expect(screen.getByLabelText("Secret for TOKEN")).toBeEnabled();
	});
	describe("over plain HTTP from another machine", () => {
		const acceptLabel = "Send this secret over unencrypted HTTP anyway";
		beforeEach(() => { vi.stubGlobal("location", { protocol: "http:", hostname: "10.0.0.5" }); });
		afterEach(() => vi.unstubAllGlobals());

		it("keeps the field locked and says why until the user accepts", async () => {
			mount();
			expect(screen.getByRole("alert")).toHaveTextContent("plain HTTP");
			const input = screen.getByLabelText("Secret for TOKEN");
			expect(input).toBeDisabled();
			expect(screen.getByRole("button", { name: "Use secret and run" })).toBeDisabled();
			fireEvent.submit(input.closest("form")!);
			expect(respond).not.toHaveBeenCalled();
		});
		it("focuses the field on acceptance and takes typing and paste", async () => {
			mount();
			const user = userEvent.setup();
			await user.click(screen.getByLabelText(acceptLabel));
			const input = screen.getByLabelText("Secret for TOKEN");
			expect(input).toHaveFocus();
			let submitted: unknown;
			respond.mockImplementation(async (params) => { submitted = { ...params }; return true; });
			await user.keyboard("typed-");
			await user.paste("pasted");
			await user.click(screen.getByRole("button", { name: "Use secret and run" }));
			expect(submitted).toEqual({ requestId: "r", secret: "typed-pasted" });
		});
		it("clears and locks the field when the acceptance is withdrawn", async () => {
			mount();
			const user = userEvent.setup();
			await user.click(screen.getByLabelText(acceptLabel));
			await user.keyboard("test-value");
			await user.click(screen.getByLabelText(acceptLabel));
			const input = screen.getByLabelText("Secret for TOKEN");
			expect(input).toHaveValue("");
			expect(input).toBeDisabled();
		});
	});
	it("displays only a generic error if the RPC fails", async () => {
		respond.mockRejectedValue(new Error("test-private-value"));
		mount();
		const user = userEvent.setup();
		const input = screen.getByLabelText("Secret for TOKEN");
		await user.click(input);
		await user.type(input, "test-private-value");
		await user.click(screen.getByRole("button", { name: "Use secret and run" }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Could not submit"));
		expect(document.body.textContent).not.toContain("test-private-value");
		expect(input).toHaveValue("");
	});
});
