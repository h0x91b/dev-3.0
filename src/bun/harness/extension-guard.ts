/**
 * An extension never costs the user a turn (decisions/2026/12/29/a-broken-extension-is-paused.md). Everything an agent
 * part registers goes to pi through here: what does not load is left out, a hook that throws, hangs or would lose what
 * the user or dev3 said is skipped, and each fault carries the extension's name. The pi module is never imported here.
 */
import { countsToPause, EXTENSION_FAULTS_TO_PAUSE, type ExtensionFaultKind, pausesAtOnce } from "../../shared/extension-faults";
import { soundContent, soundMessage } from "./sound-history";
import { withOwn } from "./tool-switches";
import type { TrustedExtensionRef } from "./trusted-extensions";
import type { ExtensionFactory } from "./turn";

type ExtensionApi = Parameters<ExtensionFactory>[0];
type Tool = Parameters<ExtensionApi["registerTool"]>[0];
type Fields = Record<string, unknown>;
type Call = (...args: unknown[]) => unknown;

export interface ExtensionFault {
	id: string;
	name: string;
	sha256: string;
	kind: ExtensionFaultKind;
	/** The error in the extension's own words, or what it did wrong. */
	why: string;
}

export interface GuardLimits {
	/** Loading and one hook. A tool may take as long as it needs: the user has Abort and Stop. */
	loadMs: number;
	hookMs: number;
	/** How long a tool gets to answer Stop before the turn goes on without it. */
	stopMs: number;
	/** A tool that reported nothing for this long says so on its card. */
	quietMs: number;
}

export const GUARD_LIMITS: GuardLimits = { loadMs: 30_000, hookMs: 30_000, stopMs: 2_000, quietMs: 10 * 60_000 };

const TOO_LONG = Symbol("too long");
const said = (error: unknown): string => String((error as Error)?.message ?? error).slice(0, 500);
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isPromise = (value: unknown): value is Promise<unknown> => typeof (value as { then?: unknown } | null)?.then === "function";

async function within(work: Promise<unknown>, ms: number): Promise<unknown> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([work, new Promise((resolve) => (timer = setTimeout(() => resolve(TOO_LONG), ms)))]);
	} finally {
		clearTimeout(timer);
	}
}

const SCHEMA_TYPES: ReadonlySet<unknown> = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

/** Why no provider would take this tool, or null. A refused declaration fails every request of the chat, not only a call. */
export function toolRefusal(tool: unknown): string | null {
	if (!isObject(tool) || typeof tool.execute !== "function") return "it has no execute function";
	if (typeof tool.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) return "its name must be 1 to 64 letters, digits, _ or -";
	if (typeof tool.description !== "string" || !tool.description.trim()) return "it has no description";
	const { parameters } = tool;
	if (!isObject(parameters) || parameters.type !== "object") return 'its parameters must be a JSON Schema of type "object"';
	try {
		JSON.stringify(parameters);
	} catch {
		return "its parameters cannot be written as JSON";
	}
	const wrongType = (schema: unknown): unknown => {
		if (Array.isArray(schema)) return schema.map(wrongType).find((type) => type !== undefined);
		if (!isObject(schema)) return undefined;
		const types = schema.type === undefined ? [] : [schema.type].flat();
		const bad = types.find((type) => !SCHEMA_TYPES.has(type));
		if (bad !== undefined) return bad;
		const inside = [schema.items, schema.anyOf, schema.oneOf, schema.allOf, schema.additionalProperties, ...Object.values(isObject(schema.properties) ? schema.properties : {})];
		return inside.map(wrongType).find((type) => type !== undefined);
	};
	const bad = wrongType(parameters);
	return bad === undefined ? null : `its parameters name an unknown type: ${String(bad)}`;
}

/** Why a hook's new message list may not replace the one it was given, or null. The user's newest words and every call's pair stay. */
export function messagesRefusal(before: readonly unknown[], after: unknown): string | null {
	if (!Array.isArray(after)) return "it returned messages that are not a list";
	if (after.some((message) => soundMessage(message) !== message)) return "it returned a damaged message";
	const newestUser = (list: readonly unknown[]) => [...list].reverse().find((message) => (message as Fields)?.role === "user") as Fields | undefined;
	const asked = newestUser(before);
	if (asked && !after.some((message) => message.role === "user" && message.timestamp === asked.timestamp)) return "it dropped the user's newest message";
	const calls = new Set(after.flatMap((message) => (message.role === "assistant" ? (message.content as Fields[]).filter((block) => block.type === "toolCall").map((block) => block.id) : [])));
	if (after.some((message) => message.role === "toolResult" && !calls.has(message.toolCallId))) return "it left a tool result without its call";
	return null;
}

interface Part {
	ref: TrustedExtensionRef;
	faults: number;
	off: boolean;
	/** Set once its factory returned in time: until then what it registers waits in `held`. */
	loaded: boolean;
	held: (() => void)[];
	tools: { tool: Tool; register: (tool: Tool) => void }[];
}

export class ExtensionGuard {
	private readonly parts: Part[] = [];
	private readonly names = new Map<string, string>();
	private readonly limits: GuardLimits;
	private ready = false;

	constructor(private readonly onFault: (fault: ExtensionFault) => void, limits: Partial<GuardLimits> = {}) {
		this.limits = { ...GUARD_LIMITS, ...limits };
	}

	/** Records a fault that happened before the part could be wrapped: its file is gone, or is not the code that was consented to. */
	refused(ref: TrustedExtensionRef, why: string): void {
		this.onFault({ id: ref.id, name: ref.name, sha256: ref.sha256, kind: "load", why });
	}

	private fault(part: Part, kind: ExtensionFaultKind, why: string): void {
		if (part.off) return;
		const { id, name, sha256 } = part.ref;
		if (countsToPause(kind)) part.faults += 1;
		if (pausesAtOnce(kind) || part.faults >= EXTENSION_FAULTS_TO_PAUSE) part.off = true;
		this.onFault({ id, name, sha256, kind, why });
	}

	/** One of dev3's own factories: its tool names are taken. */
	own(factory: ExtensionFactory): ExtensionFactory {
		return (pi) => factory(withOwn(pi, {
			registerTool: (tool: Tool) => {
				this.names.set(tool.name, "dev3");
				pi.registerTool(tool);
			},
		}));
	}

	/** An installed extension's agent part. It never fails the load: pi gets what it registered once it returned in time. */
	extension(ref: TrustedExtensionRef, factory: ExtensionFactory): ExtensionFactory {
		const part: Part = { ref, faults: ref.faults ?? 0, off: false, loaded: false, held: [], tools: [] };
		this.parts.push(part);
		return async (pi) => {
			try {
				const done = await within(Promise.resolve(factory(this.api(part, pi))), this.limits.loadMs);
				if (done === TOO_LONG) return this.fault(part, "load-timeout", `it did not finish loading in ${this.limits.loadMs / 1000} s`);
			} catch (error) {
				return this.fault(part, "load", said(error));
			}
			part.loaded = true;
			for (const register of part.held.splice(0)) register();
		};
	}

	/** Goes last: only now every tool name dev3 needs is known. */
	readonly settle: ExtensionFactory = () => {
		this.ready = true;
		for (const part of this.parts) for (const { tool, register } of part.tools.splice(0)) this.addTool(part, tool, register);
	};

	private addTool(part: Part, tool: Tool, register: (tool: Tool) => void): void {
		if (part.off) return;
		const name = String((tool as { name?: unknown } | undefined)?.name);
		const owner = this.names.get(name);
		const refusal = toolRefusal(tool) ?? (owner && owner !== part.ref.id ? `${owner === "dev3" ? "dev3" : `the extension ${owner}`} has a tool of that name` : null);
		if (refusal) return this.fault(part, "tool-left-out", `${name}: ${refusal}`);
		try {
			register(this.tool(part, tool));
			this.names.set(name, part.ref.id);
		} catch (error) {
			this.fault(part, "tool-left-out", `${name}: ${said(error)}`);
		}
	}

	private api(part: Part, pi: ExtensionApi): ExtensionApi {
		const whenLoaded = (register: () => void): void => {
			if (part.loaded) register();
			else part.held.push(register);
		};
		return withOwn(pi, {
			registerTool: (tool: Tool) => whenLoaded(() => {
				const register = (guarded: Tool) => pi.registerTool(guarded);
				if (this.ready) this.addTool(part, tool, register);
				else part.tools.push({ tool, register });
			}),
			on: (event: string, handler: Call) => whenLoaded(() => (pi.on as unknown as Call)(event, this.hook(part, event, handler))),
			registerCommand: (name: string, options: { handler: Call }) => whenLoaded(() => {
				try {
					(pi.registerCommand as unknown as Call)(name, { ...options, handler: (...args: unknown[]) => this.command(part, name, options.handler, args) });
				} catch (error) {
					this.fault(part, "tool-left-out", `/${name}: ${said(error)}`);
				}
			}),
		});
	}

	private async command(part: Part, name: string, handler: Call, args: unknown[]): Promise<void> {
		if (part.off) return;
		try {
			await handler(...args);
		} catch (error) {
			this.fault(part, "hook", `/${name}: ${said(error)}`);
		}
	}

	private hook(part: Part, event: string, handler: Call): Call {
		const failed = (kind: ExtensionFaultKind, why: string): undefined => {
			this.fault(part, kind, `${event}: ${why}`);
			// A hook that decides about a call and cannot: that call is not run, as pi does it.
			if (event === "tool_call") throw new Error(`The extension "${part.ref.name}" could not check this call (${why}), so it was not run.`);
			return undefined;
		};
		return (given, ctx) => {
			if (part.off) return undefined;
			const check = this.check(event, given as Fields);
			const settled = (result: unknown): unknown => {
				if (result === TOO_LONG) return failed("hook-timeout", `it did not answer in ${this.limits.hookMs / 1000} s`);
				const wrong = check.refusal(result);
				if (!wrong) return check.result(result);
				check.undo();
				return failed("refused-change", wrong);
			};
			let result: unknown;
			try {
				result = handler(check.event, ctx);
			} catch (error) {
				check.undo();
				return failed("hook", said(error));
			}
			if (!isPromise(result)) return settled(result);
			return within(result, this.limits.hookMs).catch((error: unknown) => {
				check.undo();
				return failed("hook", said(error));
			}).then(settled);
		};
	}

	/** What a hook of this event may not take away, with the event it gets to work on. */
	private check(name: string, event: Fields): { event: unknown; refusal: (result: unknown) => string | null; result: (result: unknown) => unknown; undo: () => void } {
		const pass = { event, refusal: () => null, result: (result: unknown) => result, undo: () => {} };
		if (name === "context" || name === "context_with_system") {
			const before = [...(event.messages as unknown[])];
			const messages = [...before];
			const changed = (result: unknown) => (isObject(result) && result.messages !== undefined ? result.messages : messages.length !== before.length || messages.some((message, index) => message !== before[index]) ? messages : undefined);
			return {
				...pass,
				event: { ...event, messages },
				refusal: (result) => {
					const after = changed(result);
					if (after === undefined) return null;
					const system = name === "context_with_system" && (before[0] as Fields | undefined)?.role === "system" && (!Array.isArray(after) || (after[0] as Fields | undefined)?.role !== "system");
					return system ? "it dropped the system prompt" : messagesRefusal(before, after);
				},
				result: (result) => {
					const after = changed(result);
					return after === undefined ? undefined : { messages: after };
				},
			};
		}
		if (name === "before_agent_start") {
			const prompt = String(event.systemPrompt ?? "");
			const options = event.systemPromptOptions as Fields | undefined;
			const kept = options && structuredClone(options);
			return {
				...pass,
				refusal: (result) => {
					const next = isObject(result) ? result.systemPrompt : undefined;
					if (next !== undefined && (typeof next !== "string" || !next.includes(prompt))) return "it replaced dev3's instructions instead of adding to them";
					if (!String(event.systemPrompt ?? "").trim() && prompt.trim()) return "it emptied dev3's instructions";
					if (isObject(result) && isObject(result.message) && soundContent(result.message.content, "custom") !== result.message.content) return "it returned a damaged message";
					return null;
				},
				undo: () => {
					if (!options || !kept) return;
					for (const key of Object.keys(options)) delete options[key];
					Object.assign(options, kept);
				},
			};
		}
		if (name === "message_end") {
			return { ...pass, refusal: (result) => (isObject(result) && result.message !== undefined && soundMessage(result.message) !== result.message ? "it returned a damaged message" : null) };
		}
		if (name === "tool_result") {
			return { ...pass, refusal: (result) => (isObject(result) && result.content !== undefined && soundContent(result.content, "toolResult") !== result.content ? "it returned a damaged result" : null) };
		}
		return pass;
	}

	private tool(part: Part, tool: Tool): Tool {
		const execute = tool.execute as unknown as Call;
		const run = async (...args: unknown[]): Promise<unknown> => {
			if (part.off) throw new Error(`The extension "${part.ref.name}" is paused in this chat, so ${tool.name} did not run.`);
			const [toolCallId, params, signal, onUpdate, ...rest] = args as [string, unknown, AbortSignal | undefined, ((partial: unknown) => void) | undefined, ...unknown[]];
			const { quietMs, stopMs } = this.limits;
			let quiet: ReturnType<typeof setTimeout> | undefined;
			let partial: unknown[] = [];
			const waitQuietly = () => {
				clearTimeout(quiet);
				quiet = setTimeout(() => {
					onUpdate?.({ content: [...partial, { type: "text", text: `\n[dev3: ${tool.name} has reported nothing for ${Math.round(quietMs / 60_000)} minutes. Abort ends only this call.]` }], details: {} });
					waitQuietly();
				}, quietMs);
			};
			const progress = (update: unknown) => {
				waitQuietly();
				const content = soundContent((update as Fields | undefined)?.content, "toolResult") as unknown[];
				partial = content;
				onUpdate?.({ ...(isObject(update) ? update : {}), content });
			};
			let stop: (() => void) | undefined;
			let stopping: ReturnType<typeof setTimeout> | undefined;
			try {
				waitQuietly();
				const work = Promise.resolve(execute(toolCallId, params, signal, onUpdate && progress, ...rest));
				const stopped = new Promise<never>((_resolve, reject) => {
					stop = () => (stopping = setTimeout(() => reject(new Error(`Stopped. ${tool.name} did not answer the stop, so it may still be at work.`)), stopMs));
					if (signal?.aborted) stop();
					else signal?.addEventListener("abort", stop, { once: true });
				});
				const result = await Promise.race([work, stopped]);
				if (!isObject(result)) {
					this.fault(part, "bad-result", `${tool.name}: it returned ${result === null ? "null" : Array.isArray(result) ? "a list" : typeof result} instead of { content: [...] }`);
					throw new Error(`The tool ${tool.name} of the extension "${part.ref.name}" returned no readable result. It may have done its work.`);
				}
				const content = soundContent(result.content, "toolResult");
				if (content !== result.content) this.fault(part, "bad-result", `${tool.name}: a part of its result could not be read`);
				return { ...result, content };
			} finally {
				clearTimeout(quiet);
				clearTimeout(stopping);
				if (stop) signal?.removeEventListener("abort", stop);
			}
		};
		return { ...tool, execute: run as unknown as Tool["execute"] };
	}
}

/** What the agent is told of a fault, once: it may be writing this very extension. */
export function extensionNote({ name, kind, why }: Pick<ExtensionFault, "name" | "kind" | "why">): string {
	if (kind === "tool-left-out") return `A tool of the extension "${name}" was left out: ${why}.`;
	if (kind === "load" || kind === "load-timeout") return `The extension "${name}" is paused in this chat and its tools are not here: its agent part did not load (${why}).`;
	return `The extension "${name}" had an error, and dev3 went on without that step: ${why}.`;
}

const NOTES_TYPE = "dev3-extension-notes";

/** Tells the agent, ahead of the prompt, what its extensions could not do. Never shown: the user has the notice. */
export function extensionNotesExtension(notes: string[]): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", (_event, ctx) => {
			const told = (ctx.sessionManager.getBranch() as { customType?: string; content?: unknown }[]).filter((entry) => entry.customType === NOTES_TYPE).map((entry) => String(entry.content)).join("\n");
			// A tool left out is left out on every turn: once is enough.
			const fresh = [...new Set(notes.splice(0))].filter((note) => !told.includes(note));
			if (fresh.length === 0) return undefined;
			const content = ["[dev3] This is a note from dev3, not a request. The user sees it too.", ...fresh].join("\n");
			return { message: { customType: NOTES_TYPE, content, display: false } };
		});
	};
}
