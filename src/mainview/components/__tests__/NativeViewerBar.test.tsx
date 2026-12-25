/**
 * The native terminal's read-only strip (seq 1300).
 *
 * The point of the strip is that a read-only terminal must never be mistakable
 * for a hung one — so it renders for an observer, offers the takeover, reacts to
 * a refused keystroke, and disappears entirely for the writer (and therefore for
 * every tmux terminal, which never reports a role at all).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import NativeViewerBar from "../NativeViewerBar";
import { I18nProvider } from "../../i18n";

afterEach(cleanup);

function renderBar(props: Partial<React.ComponentProps<typeof NativeViewerBar>> = {}) {
	const onTakeControl = vi.fn();
	const result = render(
		<I18nProvider>
			<NativeViewerBar role="observer" refusedAt={0} onTakeControl={onTakeControl} {...props} />
		</I18nProvider>,
	);
	return { ...result, onTakeControl };
}

describe("NativeViewerBar", () => {
	it("asks for the writer lease when the user takes control", async () => {
		const { onTakeControl } = renderBar();

		await userEvent.click(screen.getByRole("button", { name: /take control/i }));

		expect(onTakeControl).toHaveBeenCalledTimes(1);
	});
});
