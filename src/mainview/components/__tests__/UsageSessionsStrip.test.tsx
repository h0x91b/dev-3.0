import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { setSensitiveProjectIds } from "../../sensitive-projects";
import { setStreamerMode } from "../../streamer-mode";
import UsageSessionsStrip from "../UsageSessionsStrip";
import { NOW, session } from "./session-test-fixtures";

function renderStrip(sessions: Parameters<typeof UsageSessionsStrip>[0]["sessions"], onOpenAll?: () => void) {
	return render(
		<I18nProvider>
			<UsageSessionsStrip sessions={sessions} onOpenAll={onOpenAll} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
	setStreamerMode(false);
	setSensitiveProjectIds([], true);
});

describe("UsageSessionsStrip", () => {
	it("masks a sensitive project's task title in streamer mode", () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["p2"], true);
		renderStrip([
			session("a", { taskTitle: "Open task", contextPercent: 90 }),
			session("b", { taskTitle: "Secret task", contextPercent: 95, projectId: "p2" }),
		]);
		// The title is a link inside its row's cell; the cell carries the mask and the tooltip.
		const secret = screen.getByText("Secret task").closest(".truncate")!;
		expect(secret.className).toContain("streamer-private");
		expect(secret.getAttribute("title")).toBeNull();
		expect(screen.getByText("Open task").closest(".truncate")!.className).not.toContain("streamer-private");
	});
});
