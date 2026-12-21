import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { signedInModels } from "./account-dir";
import { newerFirst } from "./chatgpt-catalog";
import type { ExtensionFactory, PiModule } from "./turn";

type Runtime = Awaited<ReturnType<PiModule["ModelRuntime"]["create"]>>;
type Session = Awaited<ReturnType<PiModule["createAgentSession"]>>["session"];
type Model = Parameters<PiModule["compact"]>[1];
type Route = Pick<Model, "id" | "api" | "baseUrl" | "provider">;

export function newestLuna<M extends Route>(active: Route, models: readonly M[]): M | undefined {
	if (active.api === "pi-virtual") return undefined;
	return models.filter((model) =>
		model.provider === active.provider && model.api === active.api && model.baseUrl === active.baseUrl &&
		/^gpt-6(?:\.\d+)*-luna$/.test(model.id),
	).sort(newerFirst)[0];
}

export function fitsLuna(model: Pick<Model, "maxTokens" | "contextWindow">, input: number): boolean {
	const output = 16_384;
	return model.maxTokens >= output && input + Math.max(4096, Math.ceil(input * 0.15)) + output <= model.contextWindow;
}

// Pi skips file lists on hook-generated checkpoints. Restore our own before either route summarizes again.
function restoreFiles({ branchEntries, preparation }: SessionBeforeCompactEvent): void {
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		const entry = branchEntries[i];
		if (entry.type !== "compaction") continue;
		const details = entry.details as { dev3Luna?: unknown; readFiles?: unknown; modifiedFiles?: unknown } | undefined;
		if (!entry.fromHook || typeof details?.dev3Luna !== "string") return;
		for (const [files, target] of [[details.readFiles, preparation.fileOps.read], [details.modifiedFiles, preparation.fileOps.edited]] as const) {
			if (Array.isArray(files)) for (const file of files) if (typeof file === "string") target.add(file);
		}
		return;
	}
}

export function lunaCompaction(pi: PiModule, runtime: Runtime, session: () => Session | undefined): ExtensionFactory {
	return (ext) => {
		ext.on("session_before_compact", async (event, ctx) => {
			restoreFiles(event);
			const live = session();
			if (!live || !ctx.model) return;
			const luna = newestLuna(ctx.model, runtime.getAvailableSnapshot());
			if (!luna || luna.id === ctx.model.id || !signedInModels([luna], (id) => runtime.getProviderAuthStatus(id)).length) return;
			const { signal, preparation, customInstructions } = event;
			try {
				// Use the session's account-bound stream. Pi still owns serialization, split turns, usage and persistence.
				const result = await pi.compact(preparation, luna, undefined, undefined, customInstructions, signal, live.thinkingLevel,
					async (model, context, options) => {
						signal.throwIfAborted();
						if (!fitsLuna(model, pi.estimateSummaryInput(context).tokens)) throw new Error("Summary exceeds Luna's window");
						const stream = await live.agent.streamFunction(model, context, { ...options, maxRetries: 0 });
						const response = await stream.result();
						if (response.stopReason !== "stop" || !response.content.some((part) => part.type === "text" && part.text.trim())) {
							throw new Error("Incomplete Luna summary");
						}
						return stream;
					});
				if (signal.aborted) return { cancel: true };
				return { compaction: { ...result, details: { ...(result.details as object), dev3Luna: luna.id } } };
			} catch {
				// One Luna attempt per part. Returning nothing lets pi use the selected model and its normal recovery policy.
				if (signal.aborted) return { cancel: true };
			}
		});
	};
}
