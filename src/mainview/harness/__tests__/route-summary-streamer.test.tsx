import { render, screen } from "@testing-library/react";
import type { SubagentRoute } from "../../../shared/harness-subagent-roles";
import { I18nProvider } from "../../i18n";
import { setStreamerMode } from "../../streamer-mode";
import { RouteSummary } from "../subagent-roles";

vi.mock("../../rpc", () => ({ api: { request: {} }, isElectrobun: false }));

const route = { model: { id: "gpt-x", provider: "openai" }, modelLabel: "GPT X", thinkingLevel: null, accountId: "a1", accountLabel: "someone@example.com" } as unknown as SubagentRoute;
const title = () => screen.getByTestId("subagent-route-summary").title;

beforeEach(() => localStorage.setItem("dev3-locale", "en"));
afterEach(() => setStreamerMode(false));

describe("The route tooltip names the account", () => {
	it("in full, so a cut-off account can be read", () => {
		render(<I18nProvider><RouteSummary route={route} className="" /></I18nProvider>);
		expect(title()).toContain("someone@example.com");
	});

	it("never in streamer mode, where a tooltip cannot be blurred", () => {
		setStreamerMode(true);
		render(<I18nProvider><RouteSummary route={route} className="" /></I18nProvider>);
		expect(title()).not.toContain("someone@example.com");
	});
});
