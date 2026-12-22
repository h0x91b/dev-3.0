// dev3-test: real-locales (reads non-English dictionaries; see src/mainview/i18n/test-dictionaries.ts)
import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { Context, Fiber } from "cordis";
import type { HarnessConversation, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import type { Task } from "../../../shared/types";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import { applyBuiltinPlugins, getPluginsSnapshot, resetPluginsForTests, setExtensionImporterForTests, startPlugins, syncPlugins } from "../../plugins/runtime";
import type { InstalledExtension } from "../../../shared/extensions";
import { getCommandsRegistry } from "../../commands/registry";
import { availableCommands } from "../../commands/available";
import { resolveCommandTitle } from "../../commands/public";
import TaskDock from "../../task-panels/TaskDock";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { getTaskDock, openTaskPanel, resetTaskDocksForTests } from "../../task-panels/dock-store";
import { getTaskPanelsRegistry } from "../../task-panels/registry";
import { BUILTIN_HARNESS_SLOTS_PLUGIN, openPanelCommandId } from "../panels";
import type { HarnessCodeBlock, HarnessPanelProps, HarnessToolCall } from "../public";
import { getHarnessMarkdownBlocksRegistry, getHarnessPanelsRegistry, getHarnessToolRenderersRegistry } from "../registry";
import { ToolCardChain } from "../tool-renderers";
import { HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { ApprovalRecord } from "../../harness/HarnessApproval";

const request = vi.hoisted(() => ({
	getHarnessConversation: vi.fn(),
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
	reportExtensionFailure: vi.fn(async () => {}),
	reportExtensionLoaded: vi.fn(async () => {}),
	listExtensions: vi.fn(),
	getExtensionSource: vi.fn(async ({ id }: { id: string }) => id),
	getExtensionFailures: vi.fn(async () => ({})),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const ids = { projectId: "p1", taskId: "t1" };
const dev3Task = { id: "t1", projectId: "p1", title: "T", description: "T", status: "in-progress", agentId: "builtin-dev3" } as unknown as Task;
const terminalTask = { ...dev3Task, id: "t2", agentId: "builtin-claude" } as unknown as Task;

function conversation(messages: HarnessTranscriptMessage[], runningRunId: string | null = null): HarnessConversation {
	return {
		messages, truncated: false, sessionId: "session-1", runningRunId, runningMessage: null, interrupted: false, newerVersion: false, queued: 0,
		questions: { open: [], settled: [] }, approval: null, composer: { account: null, choice: null },
	} as unknown as HarnessConversation;
}

async function settle(): Promise<void> {
	for (let tick = 0; tick < 50; tick++) await act(async () => {});
}

/** A plugin on the app root registering into `slot`; returns its fiber, to unload it. */
async function contribute(slot: string, register: (ctx: Context) => void): Promise<Fiber> {
	const fiber = getAppRoot().plugin({ name: `test-${slot}-${Math.random()}`, inject: [slot], apply: register });
	await settle();
	return fiber;
}

const reply = (body: string, streaming = false) => (
	<I18nProvider>
		<HarnessReplyMarkdown {...ids} body={body} streaming={streaming} />
	</I18nProvider>
);

beforeEach(() => {
	resetPluginsForTests();
	resetTaskDocksForTests();
	request.getHarnessConversation.mockResolvedValue(conversation([]));
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe("harnessMarkdownBlocks", () => {
	it("draws a fence of a registered language, gets a frozen block, and leaves other fences to the plain code block", async () => {
		const seen: HarnessCodeBlock[] = [];
		await contribute("harnessMarkdownBlocks", (ctx) => {
			ctx.harnessMarkdownBlocks.register({ id: "x:csv", languages: ["CSV"], render: (block) => (seen.push(block), <table data-testid="csv-table"><tbody><tr><td>{block.code.trim()}</td></tr></tbody></table>) });
		});
		render(reply("Before\n\n```csv title=\"t\"\na,b\n```\n\n```js\nlet x = 1\n```"));
		expect(await screen.findByTestId("csv-table")).toHaveTextContent("a,b");
		expect(seen[0]).toMatchObject({ language: "csv", meta: 'title="t"', complete: true, scope: { ...ids, locale: "en" } });
		expect(Object.isFrozen(seen[0])).toBe(true);
		// The js fence is untouched: Streamdown's own code block, not an extension's.
		expect(screen.getByTestId("harness-reply-markdown").querySelectorAll("[data-harness-block]")).toHaveLength(1);
		expect(screen.getByText(/let x = 1/)).toBeInTheDocument();
	});

	it("passes a block on when a renderer returns null or throws, in order, down to the plain code block", async () => {
		await contribute("harnessMarkdownBlocks", (ctx) => {
			ctx.harnessMarkdownBlocks.register({ id: "x:skip", languages: ["csv"], order: 1, render: () => null });
			ctx.harnessMarkdownBlocks.register({ id: "x:throw", languages: ["csv"], order: 2, render: () => { throw new Error("nope"); } });
			ctx.harnessMarkdownBlocks.register({ id: "x:draw", languages: ["csv"], order: 3, render: () => <p data-testid="third">third</p> });
			ctx.harnessMarkdownBlocks.register({ id: "x:never", languages: ["tsv"], render: () => null });
		});
		render(reply("```csv\na\n```\n\n```tsv\nb\n```"));
		expect(await screen.findByTestId("third")).toBeInTheDocument();
		expect(screen.getByText("b")).toBeInTheDocument();
		// A drawn block is the extension's own; a fence every renderer passed on gets the reply's framed code block.
		expect(screen.getByTestId("third").closest("[data-testid='harness-reply-code']")).toBeNull();
		expect(screen.getByText("b").closest("[data-testid='harness-reply-code']")).toHaveAttribute("data-language", "tsv");
		expect(console.error).toHaveBeenCalledWith("[harnessMarkdownBlocks] x:throw render() threw", expect.any(Error));
	});

	it("hands the host's sanitized Markdown to a block, which never runs the block renderers again", async () => {
		const render$ = vi.fn((block: HarnessCodeBlock) => <block.Markdown body={"[bad](javascript:alert(1)) inner\n\n```csv\nnested\n```"} />);
		await contribute("harnessMarkdownBlocks", (ctx) => {
			ctx.harnessMarkdownBlocks.register({ id: "x:csv", languages: ["csv"], render: render$ });
		});
		render(reply("```csv\nouter\n```"));
		expect(await screen.findByText(/inner/)).toBeInTheDocument();
		expect(screen.getByText(/bad/).closest("a")).toBeNull();
		expect(render$).toHaveBeenCalled();
		expect(render$.mock.calls.every(([block]) => block.code.includes("outer"))).toBe(true);
	});

	it("[dispose] unloading the extension puts the plain code block back", async () => {
		const fiber = await contribute("harnessMarkdownBlocks", (ctx) => {
			ctx.harnessMarkdownBlocks.register({ id: "x:csv", languages: ["csv"], render: () => <p data-testid="drawn">drawn</p> });
		});
		render(reply("```csv\nraw-cells\n```"));
		expect(await screen.findByTestId("drawn")).toBeInTheDocument();
		await act(async () => void (await fiber.dispose()));
		await waitFor(() => expect(screen.queryByTestId("drawn")).toBeNull());
		expect(screen.getByText("raw-cells")).toBeInTheDocument();
		expect(getHarnessMarkdownBlocksRegistry().list()).toHaveLength(0);
	});

	it("lets a trusted extension take ```echarts and ```mermaid, with dev3's chart as the end of its chain", async () => {
		await contribute("harnessMarkdownBlocks", (ctx) => {
			ctx.harnessMarkdownBlocks.register({ id: "x:mermaid", languages: ["mermaid"], render: () => <p data-testid="own-diagram">own</p> });
			ctx.harnessMarkdownBlocks.register({ id: "x:echarts", languages: ["ECharts"], render: () => null });
		});
		render(reply("```mermaid\nflowchart LR\n  A --> B\n```\n\n```echarts\n{ not json\n```"));
		expect(await screen.findByTestId("own-diagram")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-diagram")).toBeNull();
		// The extension passed on ```echarts: dev3 still frames it as a chart, never as a plain code block.
		expect(await screen.findByTestId("harness-chart")).toBeInTheDocument();
		expect(screen.queryByText("{ not json")?.closest("[data-testid='harness-reply-code']:not(.dev3-chart)") ?? null).toBeNull();
	});

	it("refuses a bad def, and a builtin: id outside dev3's own plugins", async () => {
		const errors: unknown[] = [];
		await contribute("harnessMarkdownBlocks", (ctx) => {
			for (const def of [
				{ id: "x:a", languages: [], render: () => null },
				{ id: "x:b", languages: ["has space"], render: () => null },
				{ id: "x:c", languages: ["csv"] },
				{ id: "builtin:csv", languages: ["csv"], render: () => null },
				{ id: "x:d", languages: ["csv", "DEV3"], render: () => null },
			]) {
				try {
					ctx.harnessMarkdownBlocks.register(def as never);
				} catch (err) {
					errors.push(err);
				}
			}
		});
		expect(errors).toHaveLength(5);
		expect(String(errors[4])).toMatch(/"dev3" in languages/);
		expect(getHarnessMarkdownBlocksRegistry().list()).toHaveLength(0);
	});
});

const toolProps = { id: "call-1", name: "bash", args: { command: "npm test" }, result: { text: "ok 3 tests", isError: false }, state: "done" as const, ...ids };

function renderTool(props: Partial<typeof toolProps> = {}) {
	return render(
		<I18nProvider>
			<ToolCardChain {...toolProps} {...props} />
		</I18nProvider>,
	);
}

describe("harnessToolRenderers", () => {
	it("wraps dev3's card through next(), with a frozen call, and leaves other tools alone", async () => {
		const calls: HarnessToolCall[] = [];
		await contribute("harnessToolRenderers", (ctx) => {
			ctx.harnessToolRenderers.register({
				id: "x:bash", tools: ["bash"],
				render: (call, next) => (calls.push(call), <section data-testid="wrapped"><b>{call.output}</b>{next()}</section>),
			});
		});
		renderTool();
		const wrapped = screen.getByTestId("wrapped");
		expect(within(wrapped).getByTestId("harness-tool-card")).toBeInTheDocument();
		expect(calls[0]).toMatchObject({ id: "call-1", name: "bash", state: "done", output: "ok 3 tests", isError: false, patch: null, tail: null, scope: { ...ids, locale: "en" } });
		expect(() => {
			(calls[0].args as Record<string, unknown>).command = "rm -rf /";
		}).toThrow();
		expect(toolProps.args.command).toBe("npm test");
		renderTool({ id: "call-2", name: "read" });
		expect(screen.getAllByTestId("harness-tool-card")).toHaveLength(2);
		expect(screen.getAllByTestId("wrapped")).toHaveLength(1);
	});

	it("falls back to the next renderer and finally dev3's card when one throws, crashes or returns nothing", async () => {
		const Crash = () => {
			throw new Error("render crash");
		};
		await contribute("harnessToolRenderers", (ctx) => {
			ctx.harnessToolRenderers.register({ id: "x:throw", tools: ["bash"], order: 1, render: () => { throw new Error("nope"); } });
			ctx.harnessToolRenderers.register({ id: "x:crash", tools: ["bash"], order: 2, render: () => <Crash /> });
			ctx.harnessToolRenderers.register({ id: "x:empty", tools: ["bash"], order: 3, render: () => null });
		});
		renderTool();
		expect(screen.getByTestId("harness-tool-card")).toHaveAttribute("data-tool", "bash");
	});

	it("draws the calls an approval record ran through the same renderers", async () => {
		await contribute("harnessToolRenderers", (ctx) => {
			ctx.harnessToolRenderers.register({ id: "x:bash", tools: ["bash"], render: (call, next) => <section data-testid="wrapped">{call.output}{next()}</section> });
		});
		const block = { kind: "tool", id: "call-9", name: "bash", args: { command: "npm test" }, result: { text: "ok", isError: false } } as const;
		render(<I18nProvider><ApprovalRecord decision="run" blocks={[block as never]} {...ids} /></I18nProvider>);
		expect(within(screen.getByTestId("wrapped")).getByTestId("harness-tool-card")).toBeInTheDocument();
	});

	it("gives a renderer that crashed on a running call another try once the call is done", async () => {
		const Fragile = ({ state }: { state: string }) => {
			if (state === "running") throw new Error("no output yet");
			return <p data-testid="fragile">drawn</p>;
		};
		await contribute("harnessToolRenderers", (ctx) => {
			ctx.harnessToolRenderers.register({ id: "x:fragile", tools: ["bash"], render: (call) => <Fragile state={call.state} /> });
		});
		const { rerender } = render(<I18nProvider><ToolCardChain {...toolProps} result={undefined} state="running" /></I18nProvider>);
		expect(screen.getByTestId("harness-tool-card")).toBeInTheDocument();
		rerender(<I18nProvider><ToolCardChain {...toolProps} state="done" /></I18nProvider>);
		expect(await screen.findByTestId("fragile")).toBeInTheDocument();
	});

	it("never offers ask_user: its card takes the user's answer", async () => {
		let error: unknown;
		await contribute("harnessToolRenderers", (ctx) => {
			try {
				ctx.harnessToolRenderers.register({ id: "x:ask", tools: ["bash", "ask_user"], render: () => <p /> });
			} catch (err) {
				error = err;
			}
		});
		expect(String(error)).toMatch(/may not render the ask_user tool/);
		expect(getHarnessToolRenderersRegistry().list()).toHaveLength(0);
	});

	it("[dispose] unloading the extension gives the call dev3's card back", async () => {
		const fiber = await contribute("harnessToolRenderers", (ctx) => {
			ctx.harnessToolRenderers.register({ id: "x:bash", tools: ["bash"], render: () => <p data-testid="replaced">replaced</p> });
		});
		renderTool();
		expect(screen.getByTestId("replaced")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-tool-card")).toBeNull();
		await act(async () => void (await fiber.dispose()));
		expect(screen.queryByTestId("replaced")).toBeNull();
		expect(screen.getByTestId("harness-tool-card")).toBeInTheDocument();
	});
});

describe("harnessPanels", () => {
	const message = { id: "m1", at: "2026-12-12T00:00:00Z", role: "user", text: "hello" } as HarnessTranscriptMessage;
	let received: HarnessPanelProps[];

	function Plan(props: HarnessPanelProps) {
		received.push(props);
		return <div data-testid="plan-panel">{props.messages.length} messages, {props.running ? "running" : "idle"}</div>;
	}

	async function withBridge(): Promise<void> {
		applyBuiltinPlugins([], [BUILTIN_HARNESS_SLOTS_PLUGIN]);
		await settle();
	}

	const panelCommands = (harnessTask: boolean, taskId = "t1") =>
		availableCommands(getCommandsRegistry().list().map((entry) => entry.def), { hasProject: true, hasTask: true, projectId: "p1", taskId, locale: "en", harnessTask });

	function Screen({ tasks = [dev3Task], taskId = "t1", canDock = true }: { tasks?: Task[]; taskId?: string; canDock?: boolean }) {
		return (
			<I18nProvider>
				<TaskPanelInstances tasks={tasks} />
				<div className="flex"><TaskDock taskId={taskId} covered={false} canDock={canDock} /></div>
			</I18nProvider>
		);
	}

	beforeEach(() => {
		received = [];
	});

	it("is offered as \"Open <title>\" in the palette for a dev3 task only, and opens a dock tab with the frozen conversation", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation([message], "run-1"));
		await withBridge();
		const when = vi.fn(() => true);
		await contribute("harnessPanels", (ctx) => {
			ctx.harnessPanels.register({ id: "x:plan", title: { en: "Plan", ru: "План" }, when, component: Plan });
		});
		render(<Screen />);
		expect(panelCommands(false)).toEqual([]);
		const [open] = panelCommands(true);
		expect(open.id).toBe(openPanelCommandId("x:plan"));
		expect(open.origin === "extension" && [resolveCommandTitle(open.title, "en"), resolveCommandTitle(open.title, "ru"), resolveCommandTitle(open.title, "es")]).toEqual(["Open Plan", "Открыть План", "Abrir Plan"]);
		expect(when).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", locale: "en" });

		act(() => {
			if (open.origin === "extension") void open.run({ projectId: "p1", taskId: "t1", locale: "en", harnessTask: true } as never);
		});
		expect(getTaskDock("t1").open).toEqual(["x:plan"]);
		expect(await screen.findByText("1 messages, running")).toBeInTheDocument();
		expect(within(screen.getByRole("tablist")).getByRole("tab", { name: /Plan/ })).toBeInTheDocument();
		const props = received[received.length - 1];
		expect(props).toMatchObject({ projectId: "p1", taskId: "t1", locale: "en", running: true });
		expect(Object.isFrozen(props.messages) && Object.isFrozen(props.messages[0])).toBe(true);
		expect(props).not.toHaveProperty("composer");
		expect(props).not.toHaveProperty("approval");
	});

	it("reports a turn that starts after the panel opened as running, and idle again once it ends", async () => {
		await withBridge();
		await contribute("harnessPanels", (ctx) => {
			ctx.harnessPanels.register({ id: "x:plan", title: "Plan", component: Plan });
		});
		render(<Screen />);
		act(() => openTaskPanel("t1", "x:plan"));
		expect(await screen.findByText("0 messages, idle")).toBeInTheDocument();
		const push = (detail: object) => act(() => {
			window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { ...ids, ...detail } }));
		});
		push({ kind: "turn-started", runId: "run-2", prompt: "go" });
		expect(await screen.findByText("0 messages, running")).toBeInTheDocument();
		push({ kind: "turn-ended", runId: "run-2", outcome: "done" });
		expect(await screen.findByText("0 messages, idle")).toBeInTheDocument();
	});

	it("offers no Open command where the task has no room for a dock (narrow window, immersive)", async () => {
		await withBridge();
		await contribute("harnessPanels", (ctx) => {
			ctx.harnessPanels.register({ id: "x:plan", title: "Plan", component: Plan });
		});
		expect(panelCommands(true)).toEqual([]);
		const { unmount } = render(<Screen canDock={false} />);
		expect(panelCommands(true)).toEqual([]);
		unmount();
		render(<Screen />);
		expect(panelCommands(true).map((command) => command.id)).toEqual([openPanelCommandId("x:plan")]);
	});

	it("hides its command where its when() says no, and draws nothing for a terminal task", async () => {
		await withBridge();
		await contribute("harnessPanels", (ctx) => {
			ctx.harnessPanels.register({ id: "x:plan", title: "Plan", when: (scope) => scope.taskId === "t1", component: Plan });
		});
		expect(panelCommands(true, "t3")).toEqual([]);
		render(<Screen tasks={[terminalTask]} taskId="t2" />);
		act(() => openTaskPanel("t2", "x:plan"));
		await settle();
		expect(screen.queryByTestId("plan-panel")).toBeNull();
	});

	it("closes the tab of a panel that crashes", async () => {
		await withBridge();
		const Crash = () => {
			throw new Error("panel crash");
		};
		await contribute("harnessPanels", (ctx) => {
			ctx.harnessPanels.register({ id: "x:crash", title: "Crash", component: Crash });
		});
		render(<Screen />);
		act(() => openTaskPanel("t1", "x:crash"));
		await waitFor(() => expect(getTaskDock("t1").open).toEqual([]));
	});

	it("[dispose] unloading the extension removes its dock tab and its palette command", async () => {
		await withBridge();
		const fiber = await contribute("harnessPanels", (ctx) => {
			ctx.harnessPanels.register({ id: "x:plan", title: "Plan", component: Plan });
		});
		render(<Screen />);
		act(() => openTaskPanel("t1", "x:plan"));
		expect(await screen.findByTestId("plan-panel")).toBeInTheDocument();
		expect(getTaskPanelsRegistry().get("x:plan")).toBeTruthy();
		await act(async () => void (await fiber.dispose()));
		await waitFor(() => expect(screen.queryByTestId("plan-panel")).toBeNull());
		expect(getTaskPanelsRegistry().get("x:plan")).toBeUndefined();
		expect(panelCommands(true)).toEqual([]);
		expect(getHarnessPanelsRegistry().list()).toHaveLength(0);
	});
});

describe("the manifest guard", () => {
	function extension(contributes: InstalledExtension["manifest"] extends infer M ? (M extends { contributes: infer C } ? Partial<C> : never) : never): InstalledExtension {
		return {
			id: "extras",
			status: "active",
			manifest: { id: "extras", name: "Extras", version: "1.0.0", publisher: "P", engines: { dev3: "^1.3.0" }, main: "index.js", contributes: { boardViews: [], ...contributes } },
		};
	}

	async function load(ext: InstalledExtension, plugin: unknown): Promise<void> {
		vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:test/extras");
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		setExtensionImporterForTests(async () => ({ default: plugin }));
		request.listExtensions.mockResolvedValue({ enabled: true, enabledSetting: true, lockedBy: null, apiVersion: "1.3.0", disabledBuiltins: [], extensions: [ext] });
		startPlugins([]);
		await syncPlugins();
		await settle();
	}

	it("lets an extension register the harness items its manifest declares, under its own prefix", async () => {
		await load(extension({ harnessMarkdownBlocks: [{ id: "csv" }], harnessToolRenderers: [{ id: "bash" }], harnessPanels: [{ id: "plan" }] }), {
			name: "extras",
			inject: ["harnessMarkdownBlocks", "harnessToolRenderers", "harnessPanels"],
			apply(ctx: Context) {
				ctx.harnessMarkdownBlocks.register({ id: "extras:csv", languages: ["csv"], render: () => null });
				ctx.harnessToolRenderers.register({ id: "extras:bash", tools: ["bash"], render: (_call, next) => next() });
				ctx.harnessPanels.register({ id: "extras:plan", title: "Plan", component: () => null });
			},
		});
		expect(getPluginsSnapshot().loads.extras).toEqual({ state: "loaded" });
		expect(getHarnessPanelsRegistry().list().map((entry) => entry.def.id)).toEqual(["extras:plan"]);
	});

	it("unloads an extension that registers a harness item its manifest does not declare", async () => {
		await load(extension({ harnessMarkdownBlocks: [{ id: "csv" }] }), {
			name: "extras",
			inject: ["harnessToolRenderers"],
			apply(ctx: Context) {
				ctx.harnessToolRenderers.register({ id: "extras:bash", tools: ["bash"], render: (_call, next) => next() });
			},
		});
		expect(getPluginsSnapshot().loads.extras).toMatchObject({ state: "failed", error: expect.stringContaining("undeclared tool renderer") });
		expect(getHarnessToolRenderersRegistry().list()).toHaveLength(0);
	});
});
