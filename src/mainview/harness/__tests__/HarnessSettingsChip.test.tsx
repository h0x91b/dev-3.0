import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import HarnessSettingsChip from "../HarnessSettingsChip";

const parsed = vi.hoisted(() => ({ ids: 0 }));
vi.mock("../../../shared/agent-live-models", async (original) => {
	const real = await original<typeof import("../../../shared/agent-live-models")>();
	return { ...real, bedrockModelRegion: (model: { provider: string; id: string }) => (parsed.ids++, real.bedrockModelRegion(model)) };
});

it("does not group the whole Bedrock list again on every keystroke in the message box", () => {
	const models = Array.from({ length: 204 }, (_, at) => {
		const id = `${["global", "us", "eu", "jp"][at % 4]}.anthropic.claude-test-${Math.floor(at / 4)}`;
		return { provider: "amazon-bedrock", id, name: id, ...(at === 0 ? { isDefault: true as const } : {}) };
	});
	const account = { id: "aws", label: "AWS", status: "ready" as const };
	const choice = { accountId: "aws", model: null, thinkingLevel: null };
	const lists = [{ account: { id: "aws", label: "AWS", signedIn: true }, status: "ready" as const, models }];
	// The composer renders the chip again on every keystroke, with the same lists.
	const chip = () => (
		<I18nProvider>
			<HarnessSettingsChip account={account} choice={choice} lists={lists} limits={null} onRoute={vi.fn()} onDefaultModel={vi.fn()} running={false} disabled={false} onOpen={vi.fn()} onMode={vi.fn()} onThinkingLevel={vi.fn()} open={null} />
		</I18nProvider>
	);
	const { rerender } = render(chip());
	// The first grouping reads each model a few times, not once per other model.
	expect(parsed.ids).toBeLessThan(models.length * 10);
	parsed.ids = 0;
	rerender(chip());
	expect(parsed.ids).toBeLessThan(models.length * 2);
});
