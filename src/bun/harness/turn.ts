/**
 * One harness turn, run inside an account's worker (`src/bun/workers/harness-worker.ts`).
 *
 * Every service is built explicitly from the account dir and dropped at the end: nothing
 * task-specific outlives the turn (design D1, "A turn"). The pi module is passed in, so this
 * file never imports pi itself — only types, which the bundler erases.
 */
import { join } from "node:path";
import { PI_PRIVACY_SETTINGS } from "./privacy";
import type { HarnessEvent, HarnessTurnRequest, HarnessTurnResult } from "./protocol";

export type PiModule = typeof import("./pi-entry");
type AgentSession = Awaited<ReturnType<PiModule["createAgentSession"]>>["session"];
type SettingsManager = ReturnType<PiModule["SettingsManager"]["create"]>;

export interface HarnessTurnHandle {
	readonly done: Promise<HarnessTurnResult>;
	/** Aborts the run. `interrupted` when `abort()` did not return within `graceMs` (measured: it can hang forever). */
	abort(graceMs: number): Promise<"aborted" | "interrupted" | "not-running">;
}

/**
 * `SettingsManager.reload()` (run by every resource reload, an extension's `ctx.reload()` too)
 * rebuilds settings from disk and drops `applyOverrides`. Re-apply them after each reload.
 */
export function pinSettingsOverrides(settings: SettingsManager, overrides: Record<string, unknown>): void {
	const reload = settings.reload.bind(settings);
	settings.applyOverrides(overrides);
	settings.reload = async () => {
		await reload();
		settings.applyOverrides(overrides);
	};
}

/** Whether the project's own `.pi/` (settings, extensions, MCP) may load for this turn. */
export function projectTrustFor(request: Pick<HarnessTurnRequest, "foreignCode" | "projectTrusted">): boolean {
	return !request.foreignCode && request.projectTrusted === true;
}

/**
 * Session events as plain data for `postMessage`. A `message_update` carries the whole partial
 * message on every delta; only the delta crosses the thread, or a long reply costs O(n²).
 */
export function projectSessionEvent(event: { type: string } & Record<string, unknown>): HarnessEvent | null {
	try {
		if (event.type === "message_update") {
			const { partial: _partial, ...delta } = (event.assistantMessageEvent ?? {}) as Record<string, unknown>;
			return { type: event.type, assistantMessageEvent: delta };
		}
		return JSON.parse(JSON.stringify(event)) as HarnessEvent;
	} catch {
		return { type: event.type, unserializable: true };
	}
}

function lastAssistantText(session: AgentSession): { text: string; stopReason?: string } {
	const last = session.messages[session.messages.length - 1] as { content?: unknown; stopReason?: string } | undefined;
	const content = Array.isArray(last?.content) ? (last.content as { type: string; text?: string }[]) : [];
	return {
		text: content.filter((c) => c.type === "text").map((c) => c.text ?? "").join(""),
		stopReason: last?.stopReason,
	};
}

function describe(error: unknown): string {
	return String((error as Error)?.stack ?? error);
}

export function startHarnessTurn(
	pi: PiModule,
	agentDir: string,
	request: HarnessTurnRequest,
	onEvent: (event: HarnessEvent) => void,
): HarnessTurnHandle {
	const startedAt = performance.now();
	let session: AgentSession | null = null;
	let sessionFile: string | undefined;
	let sessionHeaderVersion: number | undefined;
	let extensionErrors: string[] = [];
	let unsubscribe: (() => void) | null = null;
	let finished = false;
	let aborted = false;
	let resolveDone!: (result: HarnessTurnResult) => void;
	const done = new Promise<HarnessTurnResult>((resolve) => {
		resolveDone = resolve;
	});

	const finish = (outcome: HarnessTurnResult["outcome"], error?: string, awaitDispose = true): void => {
		if (finished) return;
		finished = true;
		unsubscribe?.();
		const last = session ? lastAssistantText(session) : { text: "" };
		const result: HarnessTurnResult = {
			runId: request.runId,
			outcome,
			error,
			extensionErrors,
			piVersion: pi.VERSION,
			sessionHeaderVersion,
			sessionFile,
			contextMessages: session?.messages.length ?? 0,
			lastStopReason: last.stopReason,
			lastText: last.text,
			activeTools: session?.getActiveToolNames() ?? [],
			durationMs: Math.round(performance.now() - startedAt),
		};
		// A hung turn is dropped, not awaited: dispose() aborts too, and that abort is what hangs.
		if (session) {
			try {
				if (awaitDispose) session.dispose();
				else queueMicrotask(() => session?.dispose());
			} catch (disposeError) {
				result.error ??= `dispose failed: ${describe(disposeError)}`;
			}
		}
		resolveDone(result);
	};

	const run = async (): Promise<void> => {
		const modelRuntime = await pi.ModelRuntime.create({
			authPath: join(agentDir, "auth.json"),
			modelsPath: join(agentDir, "models.json"),
		});
		const existing = pi.SessionManager.findById(request.cwd, request.sessionId, request.sessionDir);
		const sessionManager = existing
			? pi.SessionManager.open(existing, request.sessionDir)
			: pi.SessionManager.create(request.cwd, request.sessionDir, { id: request.sessionId });
		sessionFile = sessionManager.getSessionFile();
		sessionHeaderVersion = sessionManager.getHeader()?.version;

		// projectTrusted: false at construction, so the project's .pi/settings.json is not even read
		// before trust is resolved (the SDK default is `?? true`).
		const settingsManager = pi.SettingsManager.create(request.cwd, agentDir, { projectTrusted: false });
		pinSettingsOverrides(settingsManager, {
			...PI_PRIVACY_SETTINGS,
			...(request.defaultTools ? { defaultTools: request.defaultTools } : {}),
		});
		const resourceLoader = new pi.DefaultResourceLoader({
			cwd: request.cwd,
			agentDir,
			settingsManager,
			appendSystemPrompt: request.appendSystemPrompt,
			additionalExtensionPaths: request.extensionPaths ?? [],
			// The CLI adds these itself; the SDK does not (docs/sdk.md).
			extensionFactories: [
				{ name: "codemode", factory: pi.createCodemodeExtension(), replaceable: true },
				{ name: "tool-search", factory: pi.createToolSearchExtension(), replaceable: true },
				{ name: "mcp", factory: pi.createMcpExtension(), replaceable: true },
			],
		});
		const trusted = projectTrustFor(request);
		// Every later reload, an extension's ctx.reload() included, keeps this decision: pi preserves
		// SettingsManager.projectTrusted when no resolver is passed.
		await resourceLoader.reload({ resolveProjectTrust: async () => trusted });
		extensionErrors = resourceLoader.getExtensions().errors.map((e) => `${e.path}: ${e.error}`);
		if (extensionErrors.length > 0) {
			finish("error", "extensions failed to load");
			return;
		}

		const model = request.model ? modelRuntime.getModel(request.model.provider, request.model.id) : undefined;
		if (request.model && !model) {
			finish("error", `model ${request.model.provider}/${request.model.id} is not configured for this account`);
			return;
		}
		const bash = pi.createBashTool(request.cwd, {
			spawnHook: (context) => ({ ...context, env: { ...context.env, ...request.taskEnv } }),
		});
		const created = await pi.createAgentSession({
			cwd: request.cwd,
			agentDir,
			modelRuntime,
			model,
			resourceLoader,
			sessionManager,
			settingsManager,
			customTools: [bash],
		});
		if (finished) {
			// Aborted while the services were being built.
			created.session.dispose();
			return;
		}
		session = created.session;
		unsubscribe = session.subscribe((event) => {
			const projected = projectSessionEvent(event as unknown as { type: string } & Record<string, unknown>);
			if (projected) onEvent(projected);
		});
		// Headless until H4b brings host UI: extensions see no UI, so confirm/select get pi's defaults.
		await session.bindExtensions({});
		if (finished) return;
		await session.prompt(request.prompt);
		finish(aborted ? "aborted" : "settled");
	};

	run().catch((error) => finish(aborted ? "aborted" : "error", describe(error)));

	return {
		done,
		async abort(graceMs) {
			if (finished) return "not-running";
			aborted = true;
			if (!session) {
				finish("aborted");
				return "aborted";
			}
			const live = session;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const outcome = await Promise.race([
				live.abort().then(
					() => "aborted" as const,
					() => "aborted" as const,
				),
				new Promise<"interrupted">((resolve) => {
					timer = setTimeout(() => resolve("interrupted"), graceMs);
				}),
			]);
			clearTimeout(timer);
			if (outcome === "interrupted") finish("interrupted", `abort() did not return within ${graceMs} ms`, false);
			return outcome;
		},
	};
}
