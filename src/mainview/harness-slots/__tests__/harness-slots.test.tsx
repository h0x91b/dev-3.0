// dev3-test: real-locales (reads non-English dictionaries; see src/mainview/i18n/test-dictionaries.ts)
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Context, Fiber } from "cordis";
import type { HarnessConversation, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import type { Project, Task } from "../../../shared/types";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { _resetTopicStore, setCoordinatorQuestions } from "../../harness/topic-store";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import { applyBuiltinPlugins, getPluginsSnapshot, resetPluginsForTests, setExtensionImporterForTests, startPlugins, syncPlugins } from "../../plugins/runtime";
import type { InstalledExtension } from "../../../shared/extensions";
import { getCommandsRegistry } from "../../commands/registry";
import { availableCommands } from "../../commands/available";
import { resolveCommandTitle } from "../../commands/public";
import TaskDock from "../../task-panels/TaskDock";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { TopicsPanel } from "../../task-panels/topics-panel";
import { getTaskDock, openTaskPanel, resetTaskDocksForTests } from "../../task-panels/dock-store";
import { BUILTIN_HARNESS_SLOTS_PLUGIN, openPanelCommandId } from "../panels";
import type { HarnessCodeBlock, HarnessPanelProps } from "../public";
import { type ReplyChat, ReplyChatContext } from "../reply";
import { getHarnessMarkdownBlocksRegistry, getHarnessToolRenderersRegistry } from "../registry";
import { ToolCardChain } from "../tool-renderers";

const request = vi.hoisted(() => ({
	getHarnessConversation: vi.fn(),
	readHarnessImage: vi.fn(async (_params: object) => ({ dataUrl: null })),
	reportExtensionFailure: vi.fn(async () => {}),
	reportExtensionLoaded: vi.fn(async () => {}),
	listExtensions: vi.fn(),
	getExtensionSource: vi.fn(async ({ id }: { id: string }) => id),
	getExtensionFailures: vi.fn(async () => ({})),
	sendHarnessButtonReply: vi.fn(async (_params: { text: string }) => ({ sent: true })),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));

const ids = { projectId: "p1", taskId: "t1" };
const dev3Task = { id: "t1", projectId: "p1", title: "T", description: "T", status: "in-progress", agentId: "builtin-dev3" } as unknown as Task;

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
	_resetTopicStore();
	request.getHarnessConversation.mockResolvedValue(conversation([]));
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe("harnessMarkdownBlocks", () => {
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

describe("reply()", () => {
	/** happy-dom marks no event as the user's own: this one is. */
	function userClick(target: Element): void {
		const event = new MouseEvent("click", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "isTrusted", { value: true });
		act(() => void target.dispatchEvent(event));
	}

	async function draw(blocked: ReplyChat["blocked"] = null, press: (block: HarnessCodeBlock) => void = (block) => void block.reply("this one")): Promise<Element> {
		await contribute("harnessMarkdownBlocks", (ctx) => {
			ctx.harnessMarkdownBlocks.register({
				id: "x:pick",
				languages: ["pick"],
				render: (block) => {
					void block.reply("while drawing");
					return <button type="button" disabled={!block.canReply} onClick={() => press(block)}>Pick</button>;
				},
			});
		});
		render(<ReplyChatContext.Provider value={{ ...ids, blocked }}>{reply("```pick\na\n```")}</ReplyChatContext.Provider>);
		return screen.findByText("Pick");
	}

	beforeEach(() => {
		request.sendHarnessButtonReply.mockClear();
		request.readHarnessImage.mockClear();
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	it("sends once for the user's own press, and never while drawing, from a script or later", async () => {
		const later: (() => void)[] = [];
		const button = await draw(null, (block) => {
			void block.reply("this one");
			void block.reply("and another");
			later.push(() => void block.reply("on a timer"));
		});
		act(() => (button as HTMLElement).click());
		expect(request.sendHarnessButtonReply).not.toHaveBeenCalled();
		userClick(button);
		later.forEach((run) => run());
		await settle();
		expect(request.sendHarnessButtonReply.mock.calls.map(([params]) => params)).toEqual([expect.objectContaining({ ...ids, itemId: "x:pick", text: "this one" })]);
	});

	it("tells the block when its chat takes nothing", async () => {
		expect(await draw("asleep")).toBeDisabled();
	});

	it("works from a Topics card in the coordinator's own chat, and not once that sleeps", async () => {
		await contribute("harnessMarkdownBlocks", (ctx) => {
			ctx.harnessMarkdownBlocks.register({
				id: "x:pick",
				languages: ["pick"],
				render: (block) => <><button type="button" disabled={!block.canReply} onClick={() => void Promise.all([block.reply("this one"), block.mediaUrl("shots/door.png")])}>Pick</button><input type="checkbox" /></>,
			});
		});
		const at = "2026-12-29T10:00:00.000Z";
		request.getHarnessConversation.mockResolvedValue({ ...conversation([]), discussions: [{ id: "t-1", startedBy: "agent", at, title: "Door", turn: "user", turnAt: at, messages: [{ id: "m1", at, from: "agent", text: "```pick\na\n```" }] }] });
		setCoordinatorQuestions("topics");
		const panel = (overrides: Partial<Task> = {}) => {
			const task = { ...dev3Task, taskType: "coordinator", ...overrides } as Task;
			return <I18nProvider><TopicsPanel ctx={{} as Context} taskId="t1" task={task} project={{ id: "p1" } as Project} tasks={[task]} presentation="docked" close={() => {}} /></I18nProvider>;
		};
		const view = render(panel());
		const button = await screen.findByText("Pick");
		userClick(button);
		await settle();
		expect(request.sendHarnessButtonReply.mock.calls.map(([params]) => params)).toEqual([expect.objectContaining({ ...ids, itemId: "x:pick", text: "this one" })]);
		expect(request.readHarnessImage).toHaveBeenCalledWith({ ...ids, src: "shots/door.png" });
		// The next keys belong to the block, not to the card's reply field.
		const checkbox = screen.getByRole("checkbox");
		checkbox.focus();
		fireEvent.click(checkbox, { detail: 1 });
		await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
		expect(checkbox).toHaveFocus();
		view.rerender(panel({ hibernated: true }));
		expect(button).toBeDisabled();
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
