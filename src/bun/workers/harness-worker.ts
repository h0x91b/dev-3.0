// S0 spike: one harness turn through the bundled pi SDK, inside a Bun Worker. The pi chunk is
// imported by path at run time, so this file stays small and the main thread never loads pi.
// Bundled to dist/workers by scripts/build-cli.ts. Not product code: H2a replaces it.
import type { HarnessWorkerReply, HarnessWorkerRequest, HarnessTurnOptions, HarnessTurnResult } from "../harness/spike-protocol";

declare const self: Worker;

// biome-ignore lint/suspicious/noExplicitAny: the chunk is loaded by path, its types are pi's
let pi: any;
let piDir = "";

async function load(chunkPath: string): Promise<{ ms: number; version: string }> {
	const t0 = performance.now();
	pi = await import(chunkPath);
	piDir = chunkPath.slice(0, chunkPath.lastIndexOf("/"));
	pi.setEmbeddedQuickJSWasmPath(`${piDir}/quickjs.wasm`);
	return { ms: Math.round(performance.now() - t0), version: pi.VERSION };
}

async function runTurn(o: HarnessTurnOptions): Promise<HarnessTurnResult> {
	const agentDir = o.agentDir;
	const modelRuntime = await pi.ModelRuntime.create({ authPath: `${agentDir}/auth.json`, modelsPath: `${agentDir}/models.json` });
	const model = modelRuntime.getModel("fake", o.modelId);
	const existing = pi.SessionManager.findById(o.cwd, o.sessionId, o.sessionDir);
	const sessionManager = existing
		? pi.SessionManager.open(existing, o.sessionDir)
		: pi.SessionManager.create(o.cwd, o.sessionDir, { id: o.sessionId });
	const settingsManager = pi.SettingsManager.inMemory({
		compaction: { enabled: false },
		retry: { enabled: false },
		enableInstallTelemetry: false,
		defaultTools: o.codemode ? ["+codemode"] : undefined,
	});
	const resourceLoader = new pi.DefaultResourceLoader({
		cwd: o.cwd,
		agentDir,
		settingsManager,
		additionalExtensionPaths: o.extPaths ?? [],
		extensionFactories: o.codemode ? [pi.createCodemodeExtension()] : [],
	});
	await resourceLoader.reload({ resolveProjectTrust: async () => false });
	const extErrors = resourceLoader.getExtensions().errors.map((e: unknown) => JSON.stringify(e).slice(0, 400));
	const bash = pi.createBashTool(o.cwd, {
		spawnHook: (c: { env: Record<string, string> }) => ({ ...c, env: { ...c.env, DEV3_TASK_ID: o.sessionId } }),
	});
	const { session } = await pi.createAgentSession({
		cwd: o.cwd,
		agentDir,
		modelRuntime,
		model,
		thinkingLevel: "off",
		resourceLoader,
		sessionManager,
		settingsManager,
		customTools: [bash],
	});
	const ui = new Proxy({}, { get: (_t, k) => (k === "confirm" ? async () => true : () => undefined) });
	await session.bindExtensions({ uiContext: ui });

	const events: Record<string, number> = {};
	const toolResults: string[] = [];
	const unsub = session.subscribe((e: { type: string; result?: { content?: { type: string; text?: string }[] }; isError?: boolean; toolName?: string }) => {
		events[e.type] = (events[e.type] ?? 0) + 1;
		if (e.type === "tool_execution_end") {
			const parts = (e.result?.content ?? []).map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join(" ");
			toolResults.push(`${e.toolName}${e.isError ? " (error)" : ""}: ${parts}`.slice(0, 300));
		}
	});
	let outcome = "settled";
	let abortMs: number | undefined;
	const t0 = performance.now();
	try {
		const run = session.prompt(o.prompt);
		if (o.abortAfterMs !== undefined) {
			await Bun.sleep(o.abortAfterMs);
			const ta = performance.now();
			const r = await Promise.race([session.abort().then(() => "aborted"), Bun.sleep(5000).then(() => "abort-hung")]);
			abortMs = Math.round(performance.now() - ta);
			outcome = r;
			await Promise.race([run.catch(() => undefined), Bun.sleep(5000)]);
		} else {
			await run;
		}
	} catch (err) {
		outcome = `error: ${String(err)}`;
	} finally {
		unsub();
		session.dispose();
	}
	const messages = session.messages ?? [];
	const last = messages.at(-1);
	const lastText = (last?.content ?? [])
		.filter((c: { type: string }) => c.type === "text")
		.map((c: { text: string }) => c.text)
		.join("");
	return {
		outcome,
		ms: Math.round(performance.now() - t0),
		abortMs,
		events,
		toolResults,
		extErrors,
		contextMessages: messages.length,
		lastStop: last?.stopReason,
		lastText: String(lastText).slice(0, 200),
		sessionFile: sessionManager.getSessionFile?.(),
		tools: session.getActiveToolNames?.() ?? [],
	};
}

self.onmessage = async (e: MessageEvent<HarnessWorkerRequest>) => {
	const req = e.data;
	try {
		let result: unknown;
		if (req.op === "load") result = await load(req.chunkPath);
		else if (req.op === "turn") result = await runTurn(req.options);
		else {
			Bun.gc(true);
			result = { heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1048576) };
		}
		self.postMessage({ id: req.id, ok: true, result } satisfies HarnessWorkerReply);
	} catch (error) {
		self.postMessage({ id: req.id, ok: false, error: String((error as Error)?.stack ?? error) } satisfies HarnessWorkerReply);
	}
};
