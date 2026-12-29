/**
 * The tools of extensions and MCP servers the user switched off in this chat's Context tab, for a turn and its subagents
 * (`decisions/2026/12/29/per-chat-tool-switches.md`). An extension's tool that is off never reaches pi's registry, so
 * another tool of that name stands again; an MCP tool goes in as `hidden`, as pi itself withdraws one.
 * The rest of an extension goes on running. The pi module is never imported here: only types.
 */
import { type HarnessContextChoices, extensionToolKey } from "../../shared/harness-context-choices";
import { type TrustedExtensionRef, trustedExtensionLabel } from "./trusted-extensions";
import type { ExtensionFactory } from "./turn";

type ExtensionApi = Parameters<ExtensionFactory>[0];
type Tool = Parameters<ExtensionApi["registerTool"]>[0];
type ToolInfo = ReturnType<ExtensionApi["getAllTools"]>[number];

export const TOOL_SWITCHES_EXTENSION = "dev3-tool-switches";
export const SWITCHED_OFF_REASON = "Not run: the user switched this tool off in this chat. Go on without it; only the user can switch it on again, in the chat's Context tab.";

/** The extension tools pi held for a turn, written to the session when they change. */
const EXTENSION_TOOLS_TYPE = "dev3.extension-tools";

interface SessionEntries {
	getBranch(): readonly unknown[];
	appendCustomEntry(type: string, data: unknown): unknown;
}

export interface ListedTool extends Pick<ToolInfo, "name" | "description" | "parameters" | "promptGuidelines"> {
	exposure?: ToolInfo["exposure"];
	extension?: { id: string; name: string };
	off?: true;
}

/** `pi` with some of its methods replaced. */
export function withOwn(pi: ExtensionApi, own: Record<PropertyKey, unknown>): ExtensionApi {
	return new Proxy(pi, {
		get: (target, key) => {
			if (key in own) return own[key];
			const value = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

export class ToolSwitches {
	private readonly keys: ReadonlySet<string>;
	private readonly extensions: ReadonlySet<string>;
	/** Tools of extensions that are on, and those kept out of pi, by the extension's id. */
	private readonly on = new Map<string, Tool>();
	private readonly keptOut = new Map<string, { id: string; tool: Tool }>();
	private readonly mcpOff = new Set<string>();
	private api: ExtensionApi | null = null;

	constructor(choices?: Pick<HarnessContextChoices, "toolsOff" | "extensionsOff">) {
		this.keys = new Set(choices?.toolsOff);
		this.extensions = new Set(choices?.extensionsOff);
	}

	/** An extension's agent part, with every tool it registers, at load or later, checked against the switches. */
	watchExtension(id: string, factory: ExtensionFactory): ExtensionFactory {
		return (pi) => {
			const registerTool = (tool: Tool) => {
				const key = extensionToolKey(id, tool.name);
				if (this.extensions.has(id) || this.keys.has(key)) return void this.keptOut.set(key, { id, tool });
				this.on.set(tool.name, tool);
				pi.registerTool(tool);
			};
			return factory(withOwn(pi, { registerTool }));
		};
	}

	/** An MCP tool as it goes to pi. */
	mcpTool(tool: Tool): Tool {
		this.mcpOff.delete(tool.name);
		if (!this.keys.has(tool.name) || tool.exposure === "hidden") return tool;
		this.mcpOff.add(tool.name);
		return { ...tool, exposure: "hidden" };
	}

	/** Off for the model under this name. Another tool may still answer to it: ask only about one that is not there. */
	isOff(name: string): boolean {
		return this.keys.has(name) || [...this.keptOut.values()].some(({ tool }) => tool.name === name);
	}

	/**
	 * Before a turn's first request: pi never declares a tool again once a session dropped it, so one that was away last
	 * turn (switched off here, or its extension was off) is named. One its own extension put aside stays aside.
	 */
	bringBack(session: SessionEntries): void {
		const last = [...(session.getBranch() as readonly { type?: string; customType?: string; data?: { tools?: string[] } }[])].reverse().find((entry) => entry.type === "custom" && entry.customType === EXTENSION_TOOLS_TYPE)?.data?.tools;
		const names = [...this.on.keys()].sort();
		if (last ? last.join() === names.join() : names.length === 0) return;
		session.appendCustomEntry(EXTENSION_TOOLS_TYPE, { tools: names });
		const active = this.api?.getActiveTools() ?? [];
		const back = last ? names.filter((name) => !last.includes(name) && !active.includes(name) && declaredAtOnce(this.on.get(name) as Tool)) : [];
		if (back.length) this.api?.setActiveTools([...active, ...back]);
	}

	/** Every tool for the context list, with the extension it comes from, the ones that are off included. */
	listed(tools: readonly ToolInfo[], refs: readonly Pick<TrustedExtensionRef, "id" | "name">[]): ListedTool[] {
		const byPath = new Map(refs.map(({ id, name }) => [trustedExtensionLabel(id), { id, name }]));
		const byId = new Map(refs.map(({ id, name }) => [id, { id, name }]));
		return [
			...tools.map((tool): ListedTool => {
				const extension = byPath.get(tool.sourceInfo?.path ?? "");
				return { ...tool, ...(extension ? { extension } : {}), ...(this.mcpOff.has(tool.name) ? { off: true as const } : {}) };
			}),
			...[...this.keptOut.values()].map(({ id, tool }): ListedTool => ({ name: tool.name, description: tool.description, parameters: tool.parameters, promptGuidelines: tool.promptGuidelines, extension: byId.get(id) ?? { id, name: id }, off: true })),
		];
	}

	/** pi answers a call to a tool it does not hold with a bare "not found", before any hook: say why instead. */
	readonly factory: ExtensionFactory = (pi) => {
		this.api = pi;
		pi.on("tool_execution_end", (event) => {
			const { toolName, isError, result } = event as { toolName: string; isError: boolean; result?: { content?: { type: string; text?: string }[] } };
			const said = result?.content?.[0];
			// In place: pi builds the stored message from this same result after the event.
			if (isError && said?.text === `Tool ${toolName} not found` && this.isOff(toolName)) said.text = SWITCHED_OFF_REASON;
		});
	};
}

/** Whether pi declares a tool as soon as it is registered. */
const declaredAtOnce = ({ exposure, defaultActive }: Tool): boolean => defaultActive !== false && exposure !== "deferred" && exposure !== "codemode" && exposure !== "hidden";
