import { render, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../../i18n";
import { HarnessReplyMarkdown } from "../markdown";

vi.mock("../../../rpc", () => ({ api: { request: { resolveTaskPrRefs: vi.fn(async () => ({})) } }, isElectrobun: false }));

const list = "Summary.\n\nDetails.\n\nObservations:\n\n- A\n- B";
const table = "| A | B |\n| --- | --- |\n| 1 | 2 |";
const code = "Example:\n\n```ts\nconst n = 1;\n```";
const body = [list, table, code, "Next step."].join("\n\n");

function reply(text: string, streaming = false, quotable = true) {
	return <I18nProvider><HarnessReplyMarkdown body={text} projectId="p" taskId="t" streaming={streaming} quotable={quotable} /></I18nProvider>;
}

function cells(container: HTMLElement) {
	return Array.from(container.querySelectorAll<HTMLElement>(".dev3-reply-md > div > :not(div[dir]), .dev3-reply-md > div > div[dir] > *"), (block) =>
		[block.dataset.replyCell, block.style.getPropertyValue("--reply-row")]);
}

describe("wide harness reply layout", () => {
	it.each([false, true])("pairs adjacent lists and code without moving nodes or pairing tables (streaming %s)", (streaming) => {
		const { container } = render(reply(body, streaming));
		expect(cells(container)).toEqual([
			["main", "1"], ["main", "2"], ["list-heading", "1"], ["list", "2"],
			[undefined, ""],
			["code-heading", "4"], ["code-with-note", "4"], ["note", "5"],
		]);
		expect(container.querySelector(".dev3-reply-table")).toBeInTheDocument();
	});
	it.each([false, true])("shares the opening row's timeline marker only for the first paired fence (streaming %s)", (streaming) => {
		const { container } = render(reply(code + "\n\n" + code, streaming));
		const fences = container.querySelectorAll(".dev3-reply-code");
		expect(fences[0]).toHaveAttribute("data-reply-first");
		expect(fences[1]).not.toHaveAttribute("data-reply-first");
	});
	it("removes stale placement if the next paragraph introduces another fence", async () => {
		const { container, rerender } = render(reply(code + "\n\nNext", true));
		expect(cells(container).pop()).toEqual(["note", "2"]);
		rerender(reply(code + "\n\nNext:\n\n```js\nfn()", true));
		await waitFor(() => expect(cells(container)).toEqual([["code-heading", "1"], ["code", "1"], ["code-heading", "2"], ["code", "2"]]));
	});
	it("leaves nested replies and ordinary paragraphs unpaired", () => {
		const { container, rerender } = render(reply(body, false, false));
		expect(container.querySelector("[data-reply-cell]")).toBeNull();
		rerender(reply(list.replace("Observations:", "Conclusion.") + "\n\n```sh\ntrue\n```"));
		expect(container.querySelector("[data-reply-cell]")).toBeNull();
	});
});
