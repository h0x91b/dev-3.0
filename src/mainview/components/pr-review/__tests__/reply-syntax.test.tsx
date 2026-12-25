import { act, render, screen, waitFor, within } from "@testing-library/react";
import { HarnessReplyMarkdown } from "../markdown";
import { I18nProvider } from "../../../i18n";

vi.mock("../../../rpc", () => ({ api: { request: { readHarnessImage: vi.fn(async () => ({ dataUrl: null })) } }, isElectrobun: false }));

describe("highlighting in a reply", () => {
	it("keeps an unlabeled fence growing while the reply streams", async () => {
		const reply = (body: string) => (
			<I18nProvider>
				<HarnessReplyMarkdown body={body} projectId="p1" taskId="t1" streaming />
			</I18nProvider>
		);
		// Streamdown loads its highlighted body lazily; until then a fallback that follows the code is on screen.
		const { rerender } = render(reply("```ts\nconst warm = 1;\n```"));
		await waitFor(() => expect(within(screen.getByTestId("harness-reply-code")).getByText("const").getAttribute("style")).toContain("--syntax-keyword"));
		await act(async () => void rerender(reply("```\nalpha_one")));
		const pre = () => screen.getByTestId("harness-reply-code").querySelector("pre");
		await waitFor(() => expect(pre()).toHaveTextContent("alpha_one"));

		for (const body of ["```\nalpha_one\nbeta_two", "```\nalpha_one\nbeta_two\ngamma"]) {
			await act(async () => void rerender(reply(body)));
		}
		await waitFor(() => expect(pre()).toHaveTextContent("alpha_onebeta_twogamma"));
	});
});
