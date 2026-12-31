import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GlobalSettings } from "../../../../shared/types";
import SharedAgentSettingsSection from "../SharedAgentSettingsSection";

vi.mock("../../../i18n", () => ({ useT: () => (key: string) => key }));

const { impact, confirmMock } = vi.hoisted(() => ({ impact: vi.fn(), confirmMock: vi.fn() }));
vi.mock("../../../rpc", () => ({ api: { request: { claudeFolderSwitchImpact: impact } } }));
vi.mock("../../../confirm", () => ({ confirm: confirmMock }));

const t = Object.assign((key: string) => key, {
	plural: (key: string, count: number, vars?: Record<string, string>) => `${key}:${count}:${vars?.projects}`,
}) as never;

beforeEach(() => {
	impact.mockReset().mockResolvedValue({ taskCount: 0, projectNames: [] });
	confirmMock.mockReset();
});

function renderSection(settings: Partial<GlobalSettings> = {}) {
	const onChange = vi.fn();
	render(<SharedAgentSettingsSection t={t} globalSettings={settings as GlobalSettings} onRateLimitTrackingToggle={vi.fn()} onCodexChatWithPermissionHooksToggle={vi.fn()} onChange={onChange} />);
	return { onChange, textarea: screen.getByRole("textbox", { name: "settings.agentEnvDefaults" }) };
}

describe("SharedAgentSettingsSection", () => {
	it("saves the parsed defaults once, on blur", () => {
		const { onChange, textarea } = renderSection();
		fireEvent.change(textarea, { target: { value: "CLAUDE_CONFIG_DIR={home}/.claude-projects/{projectName}" } });
		expect(onChange).not.toHaveBeenCalled();
		fireEvent.blur(textarea);
		expect(onChange).toHaveBeenCalledExactlyOnceWith({ CLAUDE_CONFIG_DIR: "{home}/.claude-projects/{projectName}" });
	});

	it("never saves a partial value while the text has an invalid line", () => {
		const { onChange, textarea } = renderSection({ agentEnvDefaults: { A: "1" } });
		fireEvent.change(textarea, { target: { value: "A=1\nB=2" } });
		fireEvent.change(textarea, { target: { value: "A=1\nB=2\noops" } });
		fireEvent.blur(textarea);
		expect(onChange).not.toHaveBeenCalled();

		fireEvent.change(textarea, { target: { value: "A=1\nB=2" } });
		fireEvent.blur(textarea);
		expect(onChange).toHaveBeenCalledExactlyOnceWith({ A: "1", B: "2" });
	});

	it("asks first when the switch would change the folder of active tasks, and keeps it on cancel", async () => {
		impact.mockResolvedValue({ taskCount: 2, projectNames: ["web", "api"] });
		confirmMock.mockResolvedValue(false);
		const { onChange } = renderSection();
		fireEvent.click(screen.getByRole("switch", { name: "settings.projectClaudeFolder" }));
		await waitFor(() => expect(confirmMock).toHaveBeenCalledOnce());
		expect(impact).toHaveBeenCalledWith({ enabled: true });
		expect(confirmMock.mock.calls[0][0]).toMatchObject({
			message: "settings.projectClaudeFolderConfirmMessage:2:web, api",
			confirmLabel: "settings.projectClaudeFolderConfirmOn",
		});
		expect(onChange).not.toHaveBeenCalled();
	});
});
