/**
 * A stand-in for the part of Claude Code's mod engine the dev3 tools use (`src/shared/claude-mod-tools.ts`). It checks
 * what the tools ask for and in what order; it says nothing about how a real session decides.
 */
import { type ClaudeTool, claudeToolsSource } from "../../../shared/claude-mod-tools";

type Json = Record<string, unknown>;
export interface ToolAnswer { result?: string; deny?: string }
export interface ProcessRequest { argv: string[]; env?: Record<string, string>; stdin?: string; timeoutMs?: number; sandbox?: true }
export interface ProcessAnswer { exitCode: number | null; stdout: string; stderr: string }
type Hook = ($: Json, e: Json, next: (e: Json) => Promise<unknown>) => unknown;

export interface EngineOptions {
	tools?: readonly ClaudeTool[];
	settings?: Json;
	offered?: string[];
	check?: (command: string) => string;
	run?: (request: ProcessRequest) => ProcessAnswer | Promise<ProcessAnswer>;
	cli?: string;
	dev3Home?: string;
}

export const ALL_TOOLS: readonly ClaudeTool[] = ["read_task", "add_note", "send_message"];

export function claudeModEngine(options: EngineOptions = {}) {
	const checked: string[] = [];
	const ran: ProcessRequest[] = [];
	const registered: { name: string }[] = [];
	const hooks = new Map<string, { hook: Hook; onError?: () => unknown }>();
	const $ = {
		settings: { read: async ({ key }: { key: string }) => options.settings?.[key] },
		tool: {
			list: async () => (options.offered ?? ["Bash", "Read"]).map((name) => ({ name })),
			check: async ({ tool, input }: { tool: string; input: { command: string } }) => {
				if (tool !== "Bash") throw new Error(`unexpected check of ${tool}`);
				checked.push(input.command);
				return { decision: (options.check ?? (() => "allow"))(input.command) };
			},
			register: async (spec: { name: string }) => void registered.push(spec),
		},
		process: {
			run: async (argv: string[], init: Omit<ProcessRequest, "argv">) => {
				const request = { argv, ...init };
				ran.push(request);
				return (options.run ?? (() => ({ exitCode: 0, stdout: "ok\n", stderr: "" })))(request);
			},
		},
	};
	const on = (event: string, ...rest: unknown[]) => {
		const hook = rest[rest.length - 1] as Hook;
		const matcher = rest.length > 1 ? (rest[0] as { tool: string }).tool : "";
		const entry: { hook: Hook; onError?: () => unknown } = { hook };
		hooks.set(`${event}:${matcher}`, entry);
		return { catch: (handler: () => unknown) => void (entry.onError = handler) };
	};
	const { functions, hooks: wiring, atStart } = claudeToolsSource({ modName: "dev3-inbox", cli: options.cli ?? "/fake/dev3", dev3Home: options.dev3Home ?? "/fake/home", tools: options.tools ?? ALL_TOOLS });
	new Function("on", `${functions}\n${wiring}\non("session.start", async ($, e, next) => { const started = await next(e);${atStart} return started; });`)(on);

	return {
		checked, ran, registered, hooks,
		start: (isInteractive = true) => hooks.get("session.start:")!.hook($, { isInteractive }, async (e) => e),
		call: async (tool: ClaudeTool, input: Json, extra: Json = {}): Promise<ToolAnswer> => {
			const name = `mcp__dev3-inbox__${tool}`;
			const { hook, onError } = hooks.get(`tool.run:${name}`)!;
			try {
				return (await hook($, { tool: name, tool_use_id: "t1", ...input, ...extra }, async () => ({ deny: "nothing serves it" }))) as ToolAnswer;
			} catch (error) {
				if (!onError) throw error;
				return onError() as ToolAnswer;
			}
		},
	};
}
