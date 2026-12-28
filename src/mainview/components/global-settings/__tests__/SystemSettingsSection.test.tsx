import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { GlobalSettings } from "../../../../shared/types";
import { I18nProvider, type TFunction } from "../../../i18n";
import SystemSettingsSection from "../SystemSettingsSection";

const t = Object.assign((key: string) => key, {
	plural: (key: string, count: number) => `${key}|${count}`,
}) as unknown as TFunction;

function renderSection(settings: Partial<GlobalSettings> = {}) {
	const onRemoteTunnelChange = vi.fn();
	const onResourceLevelsChange = vi.fn();
	const onStaticAccessCodeChange = vi.fn();
	const onRemotePortChange = vi.fn();
	const tree = (next: Partial<GlobalSettings>) => (
		<I18nProvider>
			<SystemSettingsSection
				t={t}
				globalSettings={{ updateChannel: "stable", ...next } as GlobalSettings}
				caffeinateAvailable
				canaryAvailable
				onUpdateChannelChange={vi.fn()}
				onRemoteTunnelChange={onRemoteTunnelChange}
				onRemotePortChange={onRemotePortChange}
				onLocalNetworkAccessToggle={vi.fn()}
				onRemoteSilentUpdateToggle={vi.fn()}
				onRemoteConfirmTabCloseToggle={vi.fn()}
				onRemoteAutoFullscreenToggle={vi.fn()}
				onStaticAccessCodeChange={onStaticAccessCodeChange}
				onPreventSleepToggle={vi.fn()}
				onResourceLevelsChange={onResourceLevelsChange}
				onAutoCleanupTaskHistoryToggle={vi.fn()}
				onLogRetentionChange={vi.fn()}
				hostSettingsLoaded
			/>
		</I18nProvider>
	);
	const { rerender } = render(tree(settings));
	/** Settings arrive asynchronously; this is the second render carrying them. */
	const settingsArrive = (next: Partial<GlobalSettings>) => rerender(tree(next));
	return { onRemoteTunnelChange, onRemotePortChange, onStaticAccessCodeChange, onResourceLevelsChange, settingsArrive };
}

describe("SystemSettingsSection — tunnel provider", () => {
	it("persists BOTH fields together on blur, so neither can wipe the other", async () => {
		const { onRemoteTunnelChange } = renderSection({
			remoteTunnel: { provider: "custom", command: "tunnel {port}" },
		});
		const pattern = screen.getByTestId("remote-tunnel-url-pattern") as HTMLInputElement;
		await userEvent.type(pattern, "url=(https://\\S+)");
		await userEvent.tab();
		expect(onRemoteTunnelChange).toHaveBeenLastCalledWith({
			provider: "custom",
			command: "tunnel {port}",
			urlPattern: "url=(https://\\S+)",
		});
	});
});

describe("static access code", () => {
	it("persists the trimmed code on blur, not on every keystroke", async () => {
		const { onStaticAccessCodeChange } = renderSection();
		const field = screen.getByTestId("static-access-code") as HTMLInputElement;

		await userEvent.type(field, "  correct-horse-battery-staple  ");
		expect(onStaticAccessCodeChange).not.toHaveBeenCalled();

		await userEvent.tab();
		expect(onStaticAccessCodeChange).toHaveBeenCalledWith("correct-horse-battery-staple");
	});

	it("masks the code by default and reveals it on request", async () => {
		renderSection({ staticAccessCode: "sesame" });
		const field = screen.getByTestId("static-access-code");
		expect(field).toHaveAttribute("type", "password");

		await userEvent.click(screen.getByTestId("static-access-code-reveal"));
		expect(field).toHaveAttribute("type", "text");
	});

	// The host DROPS a code below the floor and falls back to QR links, so saving
	// one would leave a field that looks set and a feature that is quietly off.
	it("refuses to save a code shorter than the shared minimum", async () => {
		const { onStaticAccessCodeChange } = renderSection();
		await userEvent.type(screen.getByTestId("static-access-code"), "short");
		expect(screen.getByTestId("static-access-code-error")).toBeInTheDocument();

		await userEvent.tab();
		expect(onStaticAccessCodeChange).not.toHaveBeenCalled();
	});
});

