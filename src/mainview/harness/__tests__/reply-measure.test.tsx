import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";

const request = vi.hoisted(() => ({ readHarnessImage: vi.fn(async () => ({ dataUrl: null })), resolveTaskPrRefs: vi.fn(async () => ({})) }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const BODY = "Para one.\n\n- item\n\n> quote\n\n## Head\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```\n\nPara two";
// happy-dom applies no stylesheet, so the test runs the stylesheet's own selector against the rendered reply.
const css = readFileSync(join(__dirname, "../../components/TaskDiffViewer.css"), "utf8");
const measureSelector = () => {
	const rule = /([^{}]+)\{\s*max-width:\s*48rem;\s*\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ""));
	if (!rule) throw new Error("no 48rem prose rule in TaskDiffViewer.css");
	return rule[1].trim();
};
const proseUnderMeasure = (streaming: boolean) => {
	const { container, unmount } = render(<I18nProvider><HarnessReplyMarkdown projectId="p1" taskId="t1" body={BODY} streaming={streaming} /></I18nProvider>);
	const tags = [...container.querySelectorAll(measureSelector())].map((el) => el.tagName.toLowerCase());
	unmount();
	return tags;
};

describe("the reply's prose measure", () => {
	it("holds while a reply streams, so prose does not run the full column and snap back when the turn settles", () => {
		const settled = proseUnderMeasure(false);
		expect(settled).toEqual(["p", "ul", "blockquote", "h2", "p"]);
		expect(proseUnderMeasure(true)).toEqual(settled);
	});
});
