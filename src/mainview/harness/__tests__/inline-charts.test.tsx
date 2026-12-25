import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";
import { resetPluginsForTests } from "../../plugins/runtime";
import { ChartBoundary } from "../inline-charts/ChartFrame";
import { CHART_FONT } from "../inline-charts/chart-theme";
import { closeExpandedChart } from "../inline-charts/ExpandedChart";

const request = vi.hoisted(() => ({
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
	resolveTaskPrRefs: vi.fn(async () => ({})),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const clipboard = vi.hoisted(() => ({ copyTextToClipboard: vi.fn(async (_text: string) => true) }));
vi.mock("../../utils/clipboard", () => clipboard);

// Mermaid needs a laid-out document; the host is mocked and returns a drawing under the id it was given.
const host = vi.hoisted(() => ({
	renderMermaid: vi.fn(async (id: string, source: string, _config?: Record<string, unknown>) =>
		source.includes("broken")
			? { ok: false as const, error: "Parse error on line 2:\nExpecting 'SEMI'" }
			: { ok: true as const, svg: `<svg id="${id}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><g class="node"><text>${source.split("\n")[1]?.trim() ?? ""}</text></g></svg>` },
	),
}));
vi.mock("../inline-charts/mermaid-host", () => ({ renderMermaid: host.renderMermaid, disposeMermaidHost: () => {} }));

// ECharts needs layout too: a fake instance records what it was given.
const charts = vi.hoisted(() => ({
	init: vi.fn(),
	instances: [] as { element: HTMLElement; theme: Record<string, unknown>; setOption: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn> }[],
	failNext: false,
	/** What `getOption` reports: the reader's hidden slices and zoom. */
	option: {} as Record<string, unknown>,
}));
vi.mock("echarts", () => ({
	init: (element: HTMLElement, theme: Record<string, unknown>) => {
		const instance = {
			element,
			theme,
			setOption: vi.fn(() => {
				if (charts.failNext) {
					charts.failNext = false;
					throw new Error('xAxis "0" not found');
				}
			}),
			getOption: () => charts.option,
			dispose: vi.fn(),
			resize: vi.fn(),
		};
		charts.instances.push(instance);
		return instance;
	},
}));

const ids = { projectId: "p1", taskId: "t1" };
const reply = (body: string, streaming = false) => (
	<I18nProvider>
		<HarnessReplyMarkdown {...ids} body={body} streaming={streaming} />
	</I18nProvider>
);
const mermaid = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``;
const echarts = (json: string) => `\`\`\`echarts\n${json}\n\`\`\``;
const drawing = (figure: HTMLElement) => within(figure).getByTestId("harness-diagram-canvas").querySelector("svg");
const LINE = `{"xAxis":{"type":"category","data":["a","b"]},"yAxis":{},"series":[{"type":"line","data":[1,2]}]}`;

beforeEach(() => {
	resetPluginsForTests();
	host.renderMermaid.mockClear();
	charts.instances.length = 0;
	charts.failNext = false;
	charts.option = {};
	closeExpandedChart();
	clipboard.copyTextToClipboard.mockClear();
});

afterEach(() => vi.unstubAllGlobals());

describe("```mermaid in a harness reply", () => {
	it("draws the diagram inline in a frame that names it, with Copy and a Source toggle", async () => {
		render(reply(`Here:\n\n${mermaid("flowchart LR\n  A --> B")}\n\nDone.`));
		const figure = await screen.findByTestId("harness-diagram");
		await waitFor(() => expect(drawing(figure)).not.toBeNull());
		expect(figure).toHaveAttribute("aria-label", "Diagram: flowchart");
		expect(figure).not.toHaveAttribute("aria-busy");
		expect(figure.closest("pre")).toBeNull();
		expect(host.renderMermaid).toHaveBeenCalledTimes(1);
		expect(host.renderMermaid.mock.calls[0][2]).toMatchObject({ fontFamily: CHART_FONT });
		expect(host.renderMermaid.mock.calls[0][1]).toBe("flowchart LR\n  A --> B");
		// The placed drawing carries its own id, never the one Mermaid drew under.
		const svg = drawing(figure)!;
		expect(svg.id).toMatch(/^dm\d+zp\d+z$/);
		expect(screen.queryByTestId("harness-chart-source")).toBeNull();
		fireEvent.click(within(figure).getByTestId("harness-chart-source-toggle"));
		expect(within(figure).getByTestId("harness-chart-source")).toHaveTextContent("A --> B");
		fireEvent.click(within(figure).getByRole("button", { name: "Copy mermaid code" }));
		await waitFor(() => expect(clipboard.copyTextToClipboard).toHaveBeenCalledWith("flowchart LR\n  A --> B"));
		expect(screen.getByText("Done.")).toBeInTheDocument();
	});
});

describe("```echarts in a harness reply", () => {
	it("draws the option into a sized canvas in dev3's theme, and disposes it with the reply", async () => {
		const { unmount } = render(reply(`Trend:\n\n${echarts(`{"height": 240, ${LINE.slice(1)}`)}`));
		const figure = await screen.findByTestId("harness-chart");
		await waitFor(() => expect(charts.instances).toHaveLength(1));
		const [instance] = charts.instances;
		expect(instance.element).toBe(within(figure).getByTestId("harness-chart-canvas"));
		expect((instance.theme.color as string[])).toHaveLength(6);
		// The reply is set in the user's mono font; the figure keeps the Artifact's chart face.
		expect(instance.theme.textStyle).toMatchObject({ fontFamily: CHART_FONT });
		const option = instance.setOption.mock.calls[0][0] as Record<string, unknown>;
		expect(option).toMatchObject({ aria: { enabled: true }, tooltip: { confine: true, trigger: "axis" }, animation: false });
		expect(option).not.toHaveProperty("height");
		expect(figure).toHaveAttribute("aria-label", "Chart: line");
		expect((figure.querySelector(".dev3-chart-body") as HTMLElement).style.getPropertyValue("--dev3-chart-h")).toBe("240");
		await waitFor(() => expect(figure).not.toHaveAttribute("aria-busy"));
		unmount();
		expect(instance.dispose).toHaveBeenCalled();
	});

	it("says how many unsafe settings it removed, and draws the rest", async () => {
		render(reply(echarts(`{"title":{"text":"T","link":"https://evil.example"},"graphic":[{"type":"image","style":{"image":"https://evil.example/x.png"}}],"series":[{"type":"pie","data":[]}]}`)));
		const figure = await screen.findByTestId("harness-chart");
		expect(figure).toHaveTextContent("2 unsafe settings removed");
		await waitFor(() => expect(charts.instances).toHaveLength(1));
		expect(JSON.stringify(charts.instances[0].setOption.mock.calls[0][0])).not.toContain("evil.example");
	});
});

describe("several charts in one reply", () => {
	it("a renderer that crashes falls back to its source, and only that one", async () => {
		const Boom = (): never => {
			throw new Error("boom");
		};
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		render(
			<div>
				<ChartBoundary fallback={<p>fallback source</p>} resetKey="a">
					<Boom />
				</ChartBoundary>
				<ChartBoundary fallback={<p>never</p>} resetKey="b">
					<p>sibling drawn</p>
				</ChartBoundary>
			</div>,
		);
		expect(screen.getByText("fallback source")).toBeInTheDocument();
		expect(screen.getByText("sibling drawn")).toBeInTheDocument();
		expect(screen.queryByText("never")).toBeNull();
		await act(async () => {});
		warn.mockRestore();
		error.mockRestore();
	});
});
