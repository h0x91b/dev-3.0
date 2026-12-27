import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
	it("asks for plain HTTP consent again for the next secret, with an empty field", async () => {
		vi.stubGlobal("location", { protocol: "http:", hostname: "10.0.0.5" });
		try {
			const { rerender } = mount();
			const user = userEvent.setup();
			await user.click(screen.getByRole("checkbox"));
			await user.keyboard("first-secret");
			rerender(<I18nProvider><SecretRequestModal request={{ ...request, requestId: "r2", env: "NEXT" }} onDone={() => {}} /></I18nProvider>);
			const input = screen.getByLabelText("Secret for NEXT");
			expect(screen.getByRole("checkbox")).not.toBeChecked();
			expect(input).toBeDisabled();
			expect(input).toHaveValue("");
		} finally {
			vi.unstubAllGlobals();
		}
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
	it("sends nothing over plain HTTP until the user accepts it, then takes typing and paste", async () => {
		vi.stubGlobal("location", { protocol: "http:", hostname: "10.0.0.5" });
		try {
			let submitted: unknown;
			respond.mockImplementation(async (params) => { submitted = { ...params }; return true; });
			mount();
			const user = userEvent.setup();
			const input = screen.getByLabelText("Secret for TOKEN");
			expect(input).toBeDisabled();
			fireEvent.submit(input.closest("form")!);
			expect(respond).not.toHaveBeenCalled();
			await user.click(screen.getByRole("checkbox"));
			expect(input).toHaveFocus();
			await user.keyboard("typed-");
			await user.paste("pasted");
			await user.click(screen.getByRole("button", { name: "Use secret and run" }));
			expect(submitted).toEqual({ requestId: "r", secret: "typed-pasted" });
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
