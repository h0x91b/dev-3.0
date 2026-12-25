import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellPromptPreview } from "../../../../shared/types";
import { SHELL_PROMPT_STYLES } from "../../../../shared/shell-prompt-styles";
import type { TFunction } from "../../../i18n";
import ShellPromptGallery, { clearShellPromptPreviewCache } from "../ShellPromptGallery";

vi.mock("../../../rpc", () => ({
	api: { request: { previewShellPrompt: vi.fn() } },
}));

import { api } from "../../../rpc";

const t = Object.assign((key: string, params?: Record<string, string>) => (params ? `${key}:${JSON.stringify(params)}` : key), {
	plural: (key: string, count: number) => `${key}|${count}`,
}) as unknown as TFunction;

const preview = vi.mocked(api.request.previewShellPrompt);
const RED_ARROW = "\u001b[31m❯\u001b[39m";

function Harness({ shell = "zsh", onSaveCustom = vi.fn() }: { shell?: string; onSaveCustom?: (s: string) => void }) {
	const [value, setValue] = useState<string | undefined>(undefined);
	const [custom, setCustom] = useState<string | undefined>(undefined);
	return (
		<ShellPromptGallery
			t={t}
			value={value}
			custom={custom}
			shell={shell}
			onSelect={setValue}
			onSaveCustom={(source) => {
				setCustom(source);
				setValue("custom");
				onSaveCustom(source);
			}}
		/>
	);
}

beforeEach(() => {
	clearShellPromptPreviewCache();
	preview.mockReset();
	preview.mockImplementation(async ({ source }): Promise<ShellPromptPreview> =>
		source.includes("broken")
			? { ok: false, reason: "invalid", error: "unmatched '" }
			: { ok: true, afterSlowCommand: [`ok ${source.length}`], afterFailedCommand: [RED_ARROW] },
	);
});

describe("ShellPromptGallery", () => {
	it("copies a style into the custom editor and applies it only after zsh accepts it", async () => {
		const onSaveCustom = vi.fn();
		render(<Harness onSaveCustom={onSaveCustom} />);
		await userEvent.click(screen.getByRole("radio", { name: /^Minimal/ }));
		await userEvent.click(screen.getByRole("button", { name: "settings.shellPromptCustomize" }));

		const editor = screen.getByRole("textbox", { name: "settings.shellPromptCustom" });
		expect(editor).toHaveValue(SHELL_PROMPT_STYLES.find((s) => s.id === "minimal")!.source);

		await userEvent.clear(editor);
		await userEvent.type(editor, "PROMPT=broken");
		await userEvent.click(screen.getByRole("button", { name: "settings.shellPromptApply" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("unmatched '");
		expect(onSaveCustom).not.toHaveBeenCalled();

		await userEvent.clear(editor);
		await userEvent.type(editor, "PROMPT=fine");
		await userEvent.click(screen.getByRole("button", { name: "settings.shellPromptApply" }));
		await waitFor(() => expect(onSaveCustom).toHaveBeenCalledWith("PROMPT=fine"));
		expect(screen.queryByRole("alert")).toBeNull();
	});
});
