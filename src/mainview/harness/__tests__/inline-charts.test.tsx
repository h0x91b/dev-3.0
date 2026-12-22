import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";
import { resetPluginsForTests } from "../../plugins/runtime";
import { ChartBoundary } from "../inline-charts/ChartFrame";
import { CHART_FONT } from "../inline-charts/chart-theme";
import { closeExpandedChart, closeExpandedChartOf, ExpandedChartHost } from "../inline-charts/ExpandedChart";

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

	it("names the drawing, and lets the keyboard reach a diagram only when it overflows the reply", async () => {
		const resizeObservers = new Set<() => void>();
		vi.stubGlobal("ResizeObserver", class {
			constructor(private callback: () => void) { resizeObservers.add(callback); }
			observe() {}
			unobserve() {}
			disconnect() { resizeObservers.delete(this.callback); }
		});
		render(reply(mermaid("flowchart LR\n  N --> M")));
		const figure = await screen.findByTestId("harness-diagram");
		await waitFor(() => expect(drawing(figure)).not.toBeNull());
		expect(drawing(figure)).toHaveAttribute("aria-label", "Diagram: flowchart");
		const body = within(figure).getByTestId("harness-diagram-body");
		expect(body).not.toHaveAttribute("tabindex");
		Object.defineProperty(body, "scrollWidth", { configurable: true, value: 900 });
		Object.defineProperty(body, "clientWidth", { configurable: true, value: 600 });
		act(() => resizeObservers.forEach((callback) => callback()));
		expect(body).toHaveAttribute("tabindex", "0");
		expect(body).toHaveAttribute("role", "region");
		expect(body).toHaveAttribute("aria-label", "Diagram: flowchart");
	});

	it("holds a placeholder while the fence streams, and draws once, even when the stored reply replaces the streamed one", async () => {
		const { rerender } = render(reply(`Here:\n\n\`\`\`mermaid\nflowchart LR\n  A --> `, true));
		expect(await screen.findByTestId("harness-chart-pending")).toHaveTextContent("Drawing diagram…");
		expect(host.renderMermaid).not.toHaveBeenCalled();
		const body = `Here:\n\n${mermaid("sequenceDiagram\n  A->>B: hi")}`;
		rerender(reply(body, true));
		await waitFor(() => expect(drawing(screen.getByTestId("harness-diagram"))).not.toBeNull());
		rerender(reply(`${body}\n\nAnd more text after it.`, false));
		expect(await screen.findByText("And more text after it.")).toBeInTheDocument();
		expect(drawing(screen.getByTestId("harness-diagram"))).not.toBeNull();
		expect(host.renderMermaid).toHaveBeenCalledTimes(1);
	});

	it("shows the source and Mermaid's first error line when the diagram does not parse", async () => {
		render(reply(mermaid("flowchart LR\n  broken --")));
		const figure = await screen.findByTestId("harness-diagram");
		await waitFor(() => expect(within(figure).getByTestId("harness-chart-source")).toHaveTextContent("broken --"));
		expect(figure).toHaveTextContent("Couldn't draw this diagram. Its source is below. Parse error on line 2:");
		expect(within(figure).queryByTestId("harness-chart-source-toggle")).toBeNull();
	});

	it("draws without the directives and click statements dev3 owns", async () => {
		render(reply(mermaid(`%%{init: {"theme":"forest"}}%%\nflowchart LR\n  C --> D\n  click C "https://evil.example"`)));
		await screen.findByTestId("harness-diagram");
		await waitFor(() => expect(host.renderMermaid).toHaveBeenCalled());
		expect(host.renderMermaid.mock.calls[0][1]).toBe("flowchart LR\n  C --> D");
		expect(host.renderMermaid.mock.calls[0][2]).toMatchObject({ securityLevel: "strict", theme: "base" });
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

	it("lets a plain wheel over an inside-zoom plot scroll the chat, and hands only the ⌃-wheel to the chart", async () => {
		const zoomed = `{"dataZoom":[{"type":"inside"}],${LINE.slice(1)}`;
		render(reply(`${echarts(zoomed)}\n\n${echarts(LINE)}`));
		await waitFor(() => expect(charts.instances).toHaveLength(2));
		const [withZoom, without] = charts.instances.map((instance) => {
			// What zrender listens on: a node inside the canvas host.
			const root = instance.element.appendChild(document.createElement("div"));
			const heard = vi.fn();
			root.addEventListener("wheel", heard);
			return { root, heard };
		});
		// happy-dom's WheelEvent drops modifier flags from its init dictionary.
		const wheel = (ctrlKey = false) => Object.defineProperty(new WheelEvent("wheel", { deltaY: 100, bubbles: true }), "ctrlKey", { value: ctrlKey });
		withZoom.root.dispatchEvent(wheel());
		expect(withZoom.heard).not.toHaveBeenCalled();
		withZoom.root.dispatchEvent(wheel(true));
		expect(withZoom.heard).toHaveBeenCalledTimes(1);
		without.root.dispatchEvent(wheel());
		expect(without.heard).toHaveBeenCalledTimes(1);
	});

	it("reserves the final height while streaming, naming the series already seen, and draws nothing half-written", async () => {
		render(reply(`\`\`\`echarts\n{"height": 420, "series": [{"type": "bar", "data": [1, 2`, true));
		const figure = await screen.findByTestId("harness-chart");
		expect(within(figure).getByTestId("harness-chart-pending")).toBeInTheDocument();
		const body = figure.querySelector(".dev3-chart-body") as HTMLElement;
		expect(body).toHaveAttribute("data-sized");
		expect(body.style.getPropertyValue("--dev3-chart-h")).toBe("420");
		expect(figure).toHaveAttribute("aria-label", "Chart: bar");
		expect(charts.instances).toHaveLength(0);
	});

	it("asks for the lane's width itself: fitted to its content, a chart shrinks to its header in a wide pane", () => {
		const css = readFileSync("src/mainview/harness/inline-charts/inline-charts.css", "utf8");
		const rule = /\.dev3-chart\[data-family="chart"\] \{([^}]*)\}/.exec(css)?.[1] ?? "the chart's width rule moved: update this selector";
		expect(rule).toContain("width: 100%;");
		expect(rule).toContain("max-width: 60rem;");
	});

	it("leaves a chart without a height to the frame's width, streaming and drawn alike", async () => {
		const sized = () => screen.getByTestId("harness-chart").querySelector(".dev3-chart-body")!.hasAttribute("data-sized");
		const { rerender } = render(reply(`\`\`\`echarts\n${LINE.slice(0, -5)}`, true));
		await screen.findByTestId("harness-chart-pending");
		expect(sized()).toBe(false);
		rerender(reply(echarts(LINE)));
		await waitFor(() => expect(charts.instances).toHaveLength(1));
		expect(sized()).toBe(false);
	});

	it("shows the source with the reason when the JSON is broken, a map is asked for, or a function is needed", async () => {
		render(reply([echarts(`{"series": [`), echarts(`{"series":[{"type":"map","map":"world"}]}`), echarts(`{"series":[{"type":"custom"}]}`)].join("\n\n")));
		const figures = await screen.findAllByTestId("harness-chart");
		expect(figures).toHaveLength(3);
		expect(figures[0]).toHaveTextContent(/Couldn't draw this chart\. Its source is below\. \(.+\)/);
		expect(figures[1]).toHaveTextContent("Map charts need geographic data dev3 doesn't ship");
		expect(figures[2]).toHaveTextContent("Custom series need JavaScript");
		for (const figure of figures) expect(within(figure).getByTestId("harness-chart-source")).toBeInTheDocument();
		expect(charts.instances).toHaveLength(0);
	});

	it("says how many unsafe settings it removed, and draws the rest", async () => {
		render(reply(echarts(`{"title":{"text":"T","link":"https://evil.example"},"graphic":[{"type":"image","style":{"image":"https://evil.example/x.png"}}],"series":[{"type":"pie","data":[]}]}`)));
		const figure = await screen.findByTestId("harness-chart");
		expect(figure).toHaveTextContent("2 unsafe settings removed");
		await waitFor(() => expect(charts.instances).toHaveLength(1));
		expect(JSON.stringify(charts.instances[0].setOption.mock.calls[0][0])).not.toContain("evil.example");
	});
});

describe("an expanded chart", () => {
	const chat = (body: string | null) => (
		<I18nProvider>
			<section data-conversation="p1/t1">
				{body !== null && <HarnessReplyMarkdown {...ids} body={body} streaming={false} />}
				<textarea aria-label="Message" />
			</section>
			<ExpandedChartHost />
		</I18nProvider>
	);
	const expand = async () => {
		await userEvent.click(await screen.findByRole("button", { name: "Expand chart" }));
		return screen.findByRole("dialog", { name: "Chart: line" });
	};

	it("opens a second live chart over the window with what the reader hid, and leaves the inline one alone", async () => {
		charts.option = { legend: [{ selected: { a: false } }], dataZoom: [{ start: 10, end: 60, type: "inside" }] };
		render(chat(echarts(LINE)));
		const dialog = await expand();
		await waitFor(() => expect(charts.instances).toHaveLength(2));
		const [inline, expanded] = charts.instances;
		expect(dialog).toContainElement(expanded.element);
		expect(expanded.setOption).toHaveBeenLastCalledWith({ legend: [{ selected: { a: false } }], dataZoom: [{ start: 10, end: 60 }] });
		expect(inline.dispose).not.toHaveBeenCalled();
		expect(inline.setOption).toHaveBeenCalledTimes(1);
	});

	it("closes on Escape before anything behind it hears the key, and hands focus back to its button", async () => {
		const behind = vi.fn();
		document.addEventListener("keydown", behind);
		render(chat(echarts(LINE)));
		await userEvent.type(screen.getByLabelText("Message"), "draft");
		behind.mockClear();
		await expand();
		await waitFor(() => expect(charts.instances).toHaveLength(2));
		await userEvent.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(behind).not.toHaveBeenCalled();
		expect(charts.instances[1].dispose).toHaveBeenCalled();
		await waitFor(() => expect(screen.getByRole("button", { name: "Expand chart" })).toHaveFocus());
		expect(screen.getByLabelText("Message")).toHaveValue("draft");
		document.removeEventListener("keydown", behind);
	});

	it("stays open while its row is replaced, then focuses the same chart's new button", async () => {
		const { rerender } = render(chat(echarts(LINE)));
		await expand();
		rerender(chat(null));
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		rerender(chat(`${echarts(LINE.replace("[1,2]", "[3,4]"))}\n\n${echarts(LINE)}`));
		await waitFor(() => expect(screen.getAllByTestId("harness-chart-expand")).toHaveLength(2));
		await userEvent.click(screen.getByRole("button", { name: "Close expanded chart" }));
		await waitFor(() => expect(screen.getAllByTestId("harness-chart-expand")[1]).toHaveFocus());
	});

	it("closes with its own conversation only", async () => {
		render(chat(echarts(LINE)));
		await expand();
		act(() => closeExpandedChartOf("p1/other"));
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		act(() => closeExpandedChartOf("p1/t1"));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("says so when the bigger drawing fails, and can still be closed", async () => {
		render(chat(echarts(LINE)));
		await screen.findByRole("button", { name: "Expand chart" });
		charts.failNext = true;
		const dialog = await expand();
		await waitFor(() => expect(dialog).toHaveTextContent("The chart couldn't be drawn at this size."));
		await userEvent.click(within(dialog).getByRole("button", { name: "Close expanded chart" }));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("is not offered for a chart that shows only its source", async () => {
		render(chat(echarts(`{"series": [`)));
		await screen.findByTestId("harness-chart-source");
		expect(screen.queryByTestId("harness-chart-expand")).toBeNull();
	});
});

describe("several charts in one reply", () => {
	it("keep drawing when one of them fails: the failure stays in its own frame", async () => {
		charts.failNext = true;
		render(reply([echarts(LINE), mermaid("flowchart LR\n  A --> B"), echarts(LINE)].join("\n\nText between.\n\n")));
		await waitFor(() => expect(charts.instances).toHaveLength(2));
		const figures = await screen.findAllByTestId("harness-chart");
		await waitFor(() => expect(figures[0]).toHaveTextContent('xAxis "0" not found'));
		expect(within(figures[0]).getByTestId("harness-chart-source")).toBeInTheDocument();
		expect(within(figures[1]).queryByTestId("harness-chart-source")).toBeNull();
		await waitFor(() => expect(figures[1]).not.toHaveAttribute("aria-busy"));
		await waitFor(() => expect(drawing(screen.getByTestId("harness-diagram"))).not.toBeNull());
		expect(screen.getAllByText("Text between.")).toHaveLength(2);
	});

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
