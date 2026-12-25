import { render, screen, within } from "@testing-library/react";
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

beforeEach(() => {
	request.getHarnessImageGen.mockReset().mockImplementation(async () => imageGenView(stored, ACCOUNTS));
	request.setHarnessImageGen.mockReset().mockImplementation(async ({ enabled, accountId }: { enabled: boolean; accountId: string | null }) => imageGenView((stored = { enabled, ...(accountId ? { accountId } : {}) }), ACCOUNTS));
});

describe("HarnessImageGenSetting", () => {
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

	it("asks again before sending to another subscription", async () => {
		const user = userEvent.setup();
		await open({ enabled: true, accountId: "plus" });
		await user.click(screen.getByTestId("harness-image-gen-account-work"));
		expect(request.setHarnessImageGen).not.toHaveBeenCalled();
		expect(screen.getByRole("dialog").textContent).toContain("Company workspace: images may be billed to it");
		await user.click(screen.getByRole("button", { name: "Turn on" }));
		expect(request.setHarnessImageGen).toHaveBeenCalledExactlyOnceWith({ enabled: true, accountId: "work" });
	});
});
