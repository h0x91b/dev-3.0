import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessImageGenSetting as Stored, imageGenView } from "../../../../shared/image-gen";
import { I18nProvider, useT } from "../../../i18n";
import HarnessImageGenSetting from "../HarnessImageGenSetting";

const request = vi.hoisted(() => ({ getHarnessImageGen: vi.fn(), setHarnessImageGen: vi.fn() }));
vi.mock("../../../rpc", () => ({ api: { request }, isElectrobun: false }));

const ACCOUNTS = [
	{ id: "free", label: "Free", unusable: "free-plan" as const },
	{ id: "api", label: "API", unusable: "other-sign-in" as const },
	{ id: "plus", label: "ChatGPT", signIns: [{ provider: "anthropic", type: "oauth" as const, email: "claude@example.test" }, { provider: "openai-codex", type: "oauth" as const, email: "plus@example.test", team: { kind: "personal" as const } }] },
	{ id: "work", label: "Work", workspace: true as const },
];
let stored: Stored | undefined;
const Setting = () => <HarnessImageGenSetting t={useT()} />;
const open = async (setting?: Stored) => {
	stored = setting;
	render(<I18nProvider><Setting /></I18nProvider>);
	return screen.findByRole("switch", { name: "Image generation (experimental)" });
};
const checked = () => screen.getAllByRole("radio").filter((radio) => radio.getAttribute("aria-checked") === "true").map((radio) => radio.dataset.testid?.replace("harness-image-gen-account-", ""));

beforeEach(() => {
	request.getHarnessImageGen.mockReset().mockImplementation(async () => imageGenView(stored, ACCOUNTS));
	request.setHarnessImageGen.mockReset().mockImplementation(async ({ enabled, accountId }: { enabled: boolean; accountId: string | null }) => imageGenView((stored = { enabled, ...(accountId ? { accountId } : {}) }), ACCOUNTS));
});

describe("HarnessImageGenSetting", () => {
	it("is absent where dev3 has no image service", async () => {
		request.getHarnessImageGen.mockResolvedValue(null);
		const { container } = render(<I18nProvider><Setting /></I18nProvider>);
		await waitFor(() => expect(request.getHarnessImageGen).toHaveBeenCalled());
		expect(container.innerHTML).toBe("");
	});

	it("starts on with the first subscription that can suggested, and stores nothing by itself", async () => {
		expect((await open()).getAttribute("aria-checked")).toBe("true");
		expect(checked()).toEqual(["plus"]);
		expect(request.setHarnessImageGen).not.toHaveBeenCalled();
	});

	it("turns off at once and names no account the user never picked", async () => {
		const toggle = await open();
		await userEvent.setup().click(toggle);
		expect(request.setHarnessImageGen).toHaveBeenCalledExactlyOnceWith({ enabled: false, accountId: null });
		await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
	});

	it("says why an account cannot, and which one a company may pay for", async () => {
		await open();
		expect(screen.getByTestId("harness-image-gen-account-api").textContent).toContain("This sign-in cannot generate images");
		expect(screen.getByTestId("harness-image-gen-account-work").textContent).toContain("Company workspace: images may be billed to it");
		expect(screen.getByTestId("harness-image-gen-account-plus").textContent).not.toContain("workspace");
	});

	it("names each account by its ChatGPT sign-in, in the list and before sending to it", async () => {
		const user = userEvent.setup();
		await open({ enabled: true, accountId: "work" });
		const plus = screen.getByTestId("harness-image-gen-account-plus");
		expect(plus).toHaveTextContent("ChatGPT (Codex) · plus@example.test · Personal");
		expect(within(plus).getByText("plus@example.test")).toHaveClass("streamer-private");
		await user.click(plus);
		expect(screen.getByRole("dialog")).toHaveTextContent("ChatGPT (Codex) · plus@example.test · Personal");
	});

	it("discloses the second provider before turning on; Cancel has the focus and changes nothing", async () => {
		const user = userEvent.setup();
		await user.click(await open({ enabled: false }));
		const dialog = screen.getByRole("dialog", { name: "Send image requests to OpenAI?" });
		expect(dialog.textContent).toContain("when the chat runs on Claude or another provider");
		expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
		await user.keyboard("{Enter}");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(request.setHarnessImageGen).not.toHaveBeenCalled();
	});

	it("turns on for the account the dialog named", async () => {
		const user = userEvent.setup();
		const toggle = await open({ enabled: false });
		await user.click(toggle);
		await user.click(screen.getByRole("button", { name: "Turn on" }));
		expect(request.setHarnessImageGen).toHaveBeenCalledExactlyOnceWith({ enabled: true, accountId: "plus" });
		await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
	});

	it("asks again before sending to another subscription", async () => {
		const user = userEvent.setup();
		await open({ enabled: true, accountId: "plus" });
		await user.click(screen.getByTestId("harness-image-gen-account-work"));
		expect(request.setHarnessImageGen).not.toHaveBeenCalled();
		expect(screen.getByRole("dialog").textContent).toContain("Company workspace: images may be billed to it");
		await user.click(screen.getByRole("button", { name: "Turn on" }));
		expect(request.setHarnessImageGen).toHaveBeenCalledExactlyOnceWith({ enabled: true, accountId: "work" });
	});

	it("does not pick an account that cannot generate", async () => {
		const user = userEvent.setup();
		await open();
		await user.click(screen.getByTestId("harness-image-gen-account-free"));
		expect(checked()).toEqual(["plus"]);
		expect(request.setHarnessImageGen).not.toHaveBeenCalled();
	});

	it("names no replacement for a lost pick, and can still be turned off", async () => {
		const user = userEvent.setup();
		const toggle = await open({ enabled: true, accountId: "gone" });
		expect(screen.getByTestId("harness-image-gen-lost")).toBeTruthy();
		expect(checked()).toEqual([]);
		await user.click(toggle);
		expect(request.setHarnessImageGen).toHaveBeenCalledExactlyOnceWith({ enabled: false, accountId: "gone" });
	});
});
